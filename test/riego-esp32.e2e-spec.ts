// Contrato de riego ESP32 (firmware V3.3, sin reflashear) ↔ backend contra PostgreSQL LOCAL.
// Nunca se apunta a Supabase: la suite se omite si la URL no es local o la base no termina en _e2e.
//
//   E2E_DATABASE_URL=postgresql://postgres:<clave>@127.0.0.1:55432/invernadero_fix_e2e pnpm test:e2e
//
// La prueba crea el esquema con DB_SYNC=true y BORRA los datos de esa base.
// Con E2E_REQUIRED=1 la suite FALLA (en vez de omitirse) si E2E_DATABASE_URL falta o no es local.
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const URL_BD = process.env.E2E_DATABASE_URL;
const esLocal = !!URL_BD && /@(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+_e2e(\?.*)?$/.test(URL_BD);

// Réplica de cómo el firmware V3.3 interpreta GET /comandos/pendiente (consultarComandos):
// solo HTTP 200, hay_comando booleano, id válido, accion con strcmp (mayúsculas exactas) y
// duracion_seg entera de 1 a 5 (o texto "1".."5"). Devuelve lo que haría el ESP32.
type Interpretacion = 'sin_comando' | 'ENCENDER' | 'APAGAR' | 'invalido' | 'fallo_enlace';
function firmwareV33(status: number, body: any): Interpretacion {
  if (status !== 200 || typeof body?.hay_comando !== 'boolean') return 'fallo_enlace';
  if (!body.hay_comando) return 'sin_comando';
  const c = body.comando ?? body;
  const idOk =
    (typeof c.id === 'string' && c.id.length > 0 && c.id.length <= 64) ||
    (Number.isInteger(c.id) && c.id > 0);
  if (!idOk) return 'invalido';
  if (c.accion === 'APAGAR') return 'APAGAR';
  if (c.accion !== 'ENCENDER') return 'invalido';
  const d = c.duracion_seg;
  const seg = typeof d === 'string' && /^[1-5]$/.test(d) ? Number(d) : d;
  return Number.isInteger(seg) && seg >= 1 && seg <= 5 ? 'ENCENDER' : 'invalido';
}

// La protección se mantiene, pero una suite omitida no debe parecer una prueba superada.
if (!esLocal) {
  const motivo =
    'Suite e2e de riego OMITIDA: E2E_DATABASE_URL falta o no apunta a una base local *_e2e ' +
    '(127.0.0.1/localhost). No se verificó el contrato del ESP32.';
  if (process.env.E2E_REQUIRED === '1') throw new Error(motivo);
  // console.warn no se ve en un archivo omitido: se escribe directo a stderr.
  process.stderr.write(`[AVISO] ${motivo}\n`);
}

describe.skipIf(!esLocal)('Riego ESP32 V3.3 ↔ backend (BD local)', () => {
  let app: INestApplication;
  let bd: DataSource;
  let http: ReturnType<typeof request>;
  let token: string;
  let key2: string; // dispositivo 2: el ESP32 físico (sondea comandos)
  let key3: string; // dispositivo 3: identidad de la telemetría (intermediario)

  const comoAdmin = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  const pendiente = (id: number, key?: string) => {
    const r = http.get(`/dispositivos/${id}/comandos/pendiente`);
    return key ? r.set('x-api-key', key) : r;
  };
  const confirmar = (id: string, ejecutado: boolean, key: string) =>
    http.patch(`/riego/comandos/${id}/confirmar`).set('x-api-key', key).send({ ejecutado });
  const encender = (body: object) => comoAdmin(http.post('/riego/encender')).send(body);
  const apagar = () => comoAdmin(http.post('/riego/apagar')).send({ dispositivo_id: 2 });
  const estado = async () => (await comoAdmin(http.get('/riego/estado?dispositivo_id=2'))).body;
  const estadoBD = async (id: string) =>
    (await bd.query('SELECT estado FROM comando_actuador WHERE id = $1', [id]))[0].estado;
  const filaBD = async (id: string) =>
    (await bd.query('SELECT estado, confirmado_en FROM comando_actuador WHERE id = $1', [id]))[0];
  const estadoBomba = async () => (await bd.query('SELECT estado FROM actuador WHERE id = 1'))[0].estado;

  beforeAll(async () => {
    delete process.env.RIEGO_DURACION_MAX_SEG; // se prueba el valor por defecto (5)
    Object.assign(process.env, {
      DATABASE_URL: URL_BD,
      DB_SSL: 'false',
      DB_SYNC: 'true',
      JWT_SECRET: randomBytes(24).toString('hex'),
      KEEP_ALIVE: 'false',
    });
    const { AppModule } = await import('../src/app.module.js');
    const modulo = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = modulo.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, forbidUnknownValues: false }));
    await app.init();
    http = request(app.getHttpServer()) as never;
    bd = app.get(DataSource);

    await bd.query('TRUNCATE comando_actuador, actuador, dispositivo, usuario RESTART IDENTITY CASCADE');
    const clave = randomBytes(12).toString('hex');
    await bd.query(
      `INSERT INTO usuario (nombre, correo, password_hash, rol) VALUES ('Admin', 'admin@local.test', $1, 'admin')`,
      [await bcrypt.hash(clave, 4)],
    );
    token = (await http.post('/auth/login').send({ correo: 'admin@local.test', password: clave })).body.token;

    // Mismo escenario que producción: el 1 eliminado, el 2 es el ESP32 físico, el 3 la telemetría.
    await comoAdmin(http.post('/dispositivos')).send({ nombre: 'eliminado', mac: 'AA:BB:CC:DD:EE:01' });
    await comoAdmin(http.delete('/dispositivos/1'));
    key2 = (await comoAdmin(http.post('/dispositivos')).send({ nombre: 'ESP32', mac: '20:9B:A9:74:75:F4' })).body
      .api_key;
    key3 = (
      await comoAdmin(http.post('/dispositivos')).send({ nombre: 'ESP32-INVERNADERO-01', mac: 'A1:B2:C3:D4:E5:F6' })
    ).body.api_key;
    expect(key2).toBeTruthy();
    expect(key3).toBeTruthy();

    // Bomba 1 colgada del dispositivo 3 y el comando 1 de producción (encender 60 s, pendiente desde hace horas).
    await bd.query(`INSERT INTO actuador (dispositivo_id, tipo, nombre) VALUES (3, 'bomba', 'Bomba principal')`);
    await bd.query(
      `INSERT INTO comando_actuador (actuador_id, accion, duracion_seg, estado, origen, creado_en)
       VALUES (1, 'encender', 60, 'pendiente', 'manual', now() - interval '3 hours')`,
    );
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  describe('antes de mover la bomba (situación actual de producción)', () => {
    it('el ESP32 (dispositivo 2) sin actuador recibe 404', async () => {
      const r = await pendiente(2, key2);
      expect(r.status).toBe(404);
      expect(firmwareV33(r.status, r.body)).toBe('fallo_enlace');
    });

    it('clave incorrecta, de otro dispositivo o ausente → 401', async () => {
      expect((await pendiente(2, 'clave-incorrecta')).status).toBe(401);
      expect((await pendiente(2, key3)).status).toBe(401);
      expect((await pendiente(3, key2)).status).toBe(401);
      expect((await pendiente(2)).status).toBe(401);
      expect((await pendiente(1, key2)).status).toBe(401); // eliminado
    });
  });

  describe('alternativa A: la bomba pasa al dispositivo 2', () => {
    beforeAll(async () => {
      await bd.query('UPDATE actuador SET dispositivo_id = 2 WHERE id = 1');
    });

    it('el comando 1 de producción (encender 60 s viejo) caduca y NUNCA se entrega', async () => {
      const r = await pendiente(2, key2);
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ hay_comando: false, intervalo_seg: 60 });
      expect(firmwareV33(r.status, r.body)).toBe('sin_comando');
      expect(await estadoBD('1')).toBe('fallido');
    });

    it('sin comandos: hay_comando false', async () => {
      const r = await pendiente(2, key2);
      expect(r.body.hay_comando).toBe(false);
    });

    it('/riego/estado publica duracion_max_seg=5 y caducidad_seg=60', async () => {
      expect(await estado()).toMatchObject({ estado: 'apagado', duracion_max_seg: 5, caducidad_seg: 60 });
    });
  });

  describe('validación al crear', () => {
    beforeEach(async () => {
      await bd.query('DELETE FROM comando_actuador');
    });

    it('encender sin duración → 400 con mensaje claro', async () => {
      const r = await encender({ dispositivo_id: 2 });
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/duracion_seg/);
    });

    it('duración mayor al máximo (5 s) → 400; 0 → 400', async () => {
      const r = await encender({ dispositivo_id: 2, duracion_seg: 6 });
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/máxima del riego es de 5 s/);
      expect((await encender({ dispositivo_id: 2, duracion_seg: 60 })).status).toBe(400);
      expect((await encender({ dispositivo_id: 2, duracion_seg: 0 })).status).toBe(400);
      expect(Number((await bd.query('SELECT count(*) FROM comando_actuador'))[0].count)).toBe(0);
    });

    it('apagar con duración → 400', async () => {
      const r = await comoAdmin(http.post('/riego/apagar')).send({ dispositivo_id: 2, duracion_seg: 3 });
      expect(r.status).toBe(400);
    });
  });

  describe('ciclo de un encender', () => {
    let id: string;

    beforeAll(async () => {
      await bd.query('DELETE FROM comando_actuador');
    });

    it('la web recibe la acción en minúsculas al crear', async () => {
      const r = await encender({ dispositivo_id: 2, duracion_seg: 3 });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ accion: 'encender', duracion_seg: 3, estado: 'pendiente' });
      id = r.body.id;
    });

    it('otro encender mientras está pendiente → 409', async () => {
      const r = await encender({ dispositivo_id: 2, duracion_seg: 2 });
      expect(r.status).toBe(409);
      expect(r.body.message).toMatch(/riego en curso/);
    });

    it('el ESP32 lo recibe en MAYÚSCULAS, duración entera, una sola vez', async () => {
      const r = await pendiente(2, key2);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        hay_comando: true,
        intervalo_seg: 60,
        comando: { id, accion: 'ENCENDER', duracion_seg: 3, estado: 'enviado', dispositivo_id: 2 },
      });
      expect(firmwareV33(r.status, r.body)).toBe('ENCENDER');
      expect((await pendiente(2, key2)).body.hay_comando).toBe(false);
    });

    it('otro encender mientras está enviado → 409', async () => {
      expect((await encender({ dispositivo_id: 2, duracion_seg: 2 })).status).toBe(409);
    });

    it('la web sigue leyendo minúsculas en /riego/estado y /riego/historial', async () => {
      // Entregado y sin confirmar: el backend no afirma que la bomba esté encendida.
      expect(await estado()).toMatchObject({
        estado: 'apagado',
        ultimo_comando: { id, accion: 'encender', estado: 'enviado' },
      });
      const h = await comoAdmin(http.get('/riego/historial?dispositivo_id=2'));
      expect(h.status).toBe(200);
      expect(h.body[0]).toMatchObject({ id, accion: 'encender' });
      expect(h.body.every((c: { accion: string }) => c.accion === c.accion.toLowerCase())).toBe(true);
    });

    it('confirmar con la clave de otro dispositivo → 401', async () => {
      expect((await confirmar(id, true, key3)).status).toBe(401);
      expect(await estadoBD(id)).toBe('enviado');
    });

    it('confirmado (ejecutado:true = pulso terminado) → confirmado y la bomba queda apagada', async () => {
      await bd.query(`UPDATE actuador SET estado = 'encendido' WHERE id = 1`); // aunque la fila dijera otra cosa
      const r = await confirmar(id, true, key2);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ id, estado: 'confirmado', accion: 'encender' });
      expect(r.body.confirmado_en).toBeTruthy();
      expect((await estado()).estado).toBe('apagado');
      expect(await estadoBomba()).toBe('apagado');
    });

    it('confirmación repetida (reintento del firmware) → 200 sin cambiar nada', async () => {
      const antes = await filaBD(id);
      for (const ejecutado of [true, false]) {
        const r = await confirmar(id, ejecutado, key2);
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ id, estado: 'confirmado' });
      }
      expect(await filaBD(id)).toEqual(antes);
      expect((await estado()).estado).toBe('apagado');
    });

    it('confirmar un comando que no se entregó (pendiente) → 400; inexistente → 404', async () => {
      const c = await encender({ dispositivo_id: 2, duracion_seg: 1 });
      expect((await confirmar(c.body.id, true, key2)).status).toBe(400);
      expect((await confirmar('999999', true, key2)).status).toBe(404);
      await bd.query('DELETE FROM comando_actuador WHERE id = $1', [c.body.id]);
    });

    it('rechazado por el ESP32 (ejecutado:false) → fallido y estado apagado', async () => {
      const c = await encender({ dispositivo_id: 2, duracion_seg: 5 });
      expect(c.status).toBe(201);
      expect(firmwareV33(200, (await pendiente(2, key2)).body)).toBe('ENCENDER');
      const r = await confirmar(c.body.id, false, key2);
      expect(r.status).toBe(200);
      expect(r.body.estado).toBe('fallido');
      const antes = await filaBD(c.body.id);
      const repetida = await confirmar(c.body.id, true, key2);
      expect(repetida.status).toBe(200);
      expect(repetida.body.estado).toBe('fallido');
      expect(await filaBD(c.body.id)).toEqual(antes);
      expect((await estado()).estado).toBe('apagado');
    });
  });

  describe('apagar tiene prioridad', () => {
    beforeEach(async () => {
      await bd.query('DELETE FROM comando_actuador');
    });

    it('apagar anula el encender pendiente y se entrega como APAGAR', async () => {
      const e = await encender({ dispositivo_id: 2, duracion_seg: 4 });
      const a = await apagar();
      expect(a.status).toBe(201);
      expect(a.body).toMatchObject({ accion: 'apagar', duracion_seg: null });
      expect(await estadoBD(e.body.id)).toBe('fallido');

      const r = await pendiente(2, key2);
      expect(r.body.comando).toMatchObject({ id: a.body.id, accion: 'APAGAR', duracion_seg: null });
      expect(firmwareV33(r.status, r.body)).toBe('APAGAR');
      expect((await pendiente(2, key2)).body.hay_comando).toBe(false);
      expect((await confirmar(a.body.id, true, key2)).body.estado).toBe('confirmado');
    });

    it('apagar se entrega en la siguiente consulta aunque el encender esté enviado y sin confirmar', async () => {
      const e = await encender({ dispositivo_id: 2, duracion_seg: 5 });
      expect(firmwareV33(200, (await pendiente(2, key2)).body)).toBe('ENCENDER');
      expect(await estadoBD(e.body.id)).toBe('enviado'); // pulso en curso en el ESP32, sin ack

      const a = await apagar();
      expect(a.status).toBe(201);
      const r = await pendiente(2, key2);
      expect(r.body.comando).toMatchObject({ id: a.body.id, accion: 'APAGAR' });
      expect(firmwareV33(r.status, r.body)).toBe('APAGAR');

      // El APAGAR interrumpe el pulso: el firmware confirma el ENCENDER false y el APAGAR true.
      expect((await confirmar(e.body.id, false, key2)).body.estado).toBe('fallido');
      expect((await confirmar(a.body.id, true, key2)).body.estado).toBe('confirmado');
      expect((await estado()).estado).toBe('apagado');
    });

    it('acks desordenados: un encender true que llega después del apagar no deja la bomba encendida', async () => {
      const e = await encender({ dispositivo_id: 2, duracion_seg: 3 });
      await pendiente(2, key2);
      const a = await apagar();
      await pendiente(2, key2);
      expect((await confirmar(a.body.id, true, key2)).status).toBe(200);
      expect((await confirmar(e.body.id, true, key2)).body.estado).toBe('confirmado');
      expect((await estado()).estado).toBe('apagado');
      expect(await estadoBomba()).toBe('apagado');
    });

    it('pulsar apagar varias veces deja un solo apagar por entregar', async () => {
      const a1 = await apagar();
      const a2 = await apagar();
      const a3 = await apagar();
      expect([a1.status, a2.status, a3.status]).toEqual([201, 201, 201]);
      expect(a2.body.id).toBe(a1.body.id);
      expect(a3.body.id).toBe(a1.body.id);
      const n = await bd.query(`SELECT count(*) FROM comando_actuador WHERE accion = 'apagar' AND estado = 'pendiente'`);
      expect(Number(n[0].count)).toBe(1);

      // Un encender creado después y un nuevo apagar: el encender se anula y se reutiliza el mismo apagar.
      const e = await encender({ dispositivo_id: 2, duracion_seg: 2 });
      expect((await apagar()).body.id).toBe(a1.body.id);
      expect(await estadoBD(e.body.id)).toBe('fallido');

      // Ya entregado, un nuevo apagar sí crea otro comando.
      expect((await pendiente(2, key2)).body.comando.id).toBe(a1.body.id);
      const a4 = await apagar();
      expect(a4.body.id).not.toBe(a1.body.id);
    });
  });

  describe('caducidad', () => {
    beforeEach(async () => {
      await bd.query('DELETE FROM comando_actuador');
    });

    it('un encender pendiente de más de 60 s nunca se entrega y queda fallido', async () => {
      const c = await encender({ dispositivo_id: 2, duracion_seg: 3 });
      await bd.query(`UPDATE comando_actuador SET creado_en = now() - interval '61 seconds' WHERE id = $1`, [
        c.body.id,
      ]);
      const r = await pendiente(2, key2);
      expect(r.body.hay_comando).toBe(false);
      expect(await estadoBD(c.body.id)).toBe('fallido');
    });

    it('/riego/estado y /riego/historial muestran el encender caducado como fallido', async () => {
      const c = await encender({ dispositivo_id: 2, duracion_seg: 3 });
      await bd.query(`UPDATE comando_actuador SET creado_en = now() - interval '5 minutes' WHERE id = $1`, [
        c.body.id,
      ]);
      const h = await comoAdmin(http.get('/riego/historial'));
      expect(h.body.find((x: { id: string }) => x.id === c.body.id).estado).toBe('fallido');

      const d = await encender({ dispositivo_id: 2, duracion_seg: 3 });
      await bd.query(`UPDATE comando_actuador SET creado_en = now() - interval '5 minutes' WHERE id = $1`, [
        d.body.id,
      ]);
      const s = await estado();
      expect(s.comandos_pendientes).toBe(0);
      expect(s.ultimo_comando).toMatchObject({ id: d.body.id, estado: 'fallido' });
    });

    it('un encender de 30 s de antigüedad todavía se entrega', async () => {
      const c = await encender({ dispositivo_id: 2, duracion_seg: 2 });
      await bd.query(`UPDATE comando_actuador SET creado_en = now() - interval '30 seconds' WHERE id = $1`, [
        c.body.id,
      ]);
      const r = await pendiente(2, key2);
      expect(r.body.comando).toMatchObject({ id: c.body.id, accion: 'ENCENDER' });
    });

    it('un enviado sin confirmar por más de 120 s pasa a fallido y deja de bloquear', async () => {
      const c = await encender({ dispositivo_id: 2, duracion_seg: 2 });
      await pendiente(2, key2);
      expect((await encender({ dispositivo_id: 2, duracion_seg: 2 })).status).toBe(409);
      await bd.query(`UPDATE comando_actuador SET editado_en = now() - interval '121 seconds' WHERE id = $1`, [
        c.body.id,
      ]);
      const n = await encender({ dispositivo_id: 2, duracion_seg: 2 });
      expect(n.status).toBe(201);
      expect(await estadoBD(c.body.id)).toBe('fallido');

      // El ack tardío (p. ej. tras perder el Wi-Fi) se responde 2xx y se registra lo que reporta el ESP32.
      const tarde = await confirmar(c.body.id, true, key2);
      expect(tarde.status).toBe(200);
      expect(tarde.body.estado).toBe('confirmado');
      expect(tarde.body.confirmado_en).toBeTruthy();
      const antes = await filaBD(c.body.id);
      const otra = await confirmar(c.body.id, false, key2);
      expect(otra.status).toBe(200);
      expect(await filaBD(c.body.id)).toEqual(antes);
      expect((await estado()).estado).toBe('apagado');
    });

    it('un ack tardío ejecutado:false de un enviado caducado queda fallido con confirmado_en', async () => {
      const c = await encender({ dispositivo_id: 2, duracion_seg: 2 });
      await pendiente(2, key2);
      await bd.query(`UPDATE comando_actuador SET editado_en = now() - interval '121 seconds' WHERE id = $1`, [
        c.body.id,
      ]);
      await estado(); // dispara la caducidad
      expect(await filaBD(c.body.id)).toMatchObject({ estado: 'fallido', confirmado_en: null });
      const r = await confirmar(c.body.id, false, key2);
      expect(r.status).toBe(200);
      expect(r.body.estado).toBe('fallido');
      expect(r.body.confirmado_en).toBeTruthy();
      expect((await confirmar(c.body.id, false, key3)).status).toBe(401); // clave ajena sigue rechazada
    });
  });
});
