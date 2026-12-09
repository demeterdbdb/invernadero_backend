import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import type { UsuarioSesion } from '../common/usuario-actual.decorator.js';
import { DispositivosService } from '../dispositivos/dispositivos.service.js';
import { CrearComandoDto } from './dto/crear-comando.dto.js';
import { Actuador, EstadoActuador, TIPOS_RIEGO } from './entities/actuador.entity.js';
import { AccionComando, ComandoActuador, EstadoComando, OrigenComando } from './entities/comando.entity.js';

// Un "encender" que el ESP32 no recogió en este tiempo ya no se entrega (se marca fallido):
// evita que la bomba arranque minutos u horas después, p. ej. al reconectarse. El ESP32 consulta cada 3 s.
export const CADUCIDAD_ENCENDER_SEG = 60;
// 120 s = pulso máximo del firmware V3.4.4 (corte local por esp_timer): rechaza cualquier duración mayor.
// RIEGO_DURACION_MAX_SEG solo puede bajarlo (1..120).
const DURACION_MAX_POR_DEFECTO = 120;
const DURACION_MAX_TOPE = 120;
// Un comando entregado ('enviado') sin confirmación en este tiempo se marca fallido para no bloquear.
// El ESP32 confirma un "encender" al terminar el pulso: cabe el pulso más largo más un margen de red.
export const CADUCIDAD_ENVIADO_SEG = DURACION_MAX_TOPE + 60;

@Injectable()
export class RiegoService {
  private readonly logger = new Logger(RiegoService.name);
  // Se expone en GET /riego/estado para que la interfaz no ofrezca duraciones que el ESP32 rechazaría.
  private readonly duracionMaxSeg: number;

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Actuador) private readonly actuadores: Repository<Actuador>,
    @InjectRepository(ComandoActuador) private readonly comandos: Repository<ComandoActuador>,
    private readonly dispositivos: DispositivosService,
    config: ConfigService,
  ) {
    this.duracionMaxSeg = this.leerDuracionMax(config.get<string>('RIEGO_DURACION_MAX_SEG'));
  }

  async crearComando(
    accion: AccionComando,
    dto: CrearComandoDto,
    usuario: UsuarioSesion | null,
    origen: OrigenComando = OrigenComando.MANUAL,
  ) {
    if (accion === AccionComando.APAGAR && dto.duracion_seg) {
      throw new BadRequestException('duracion_seg solo aplica al encender');
    }
    if (accion === AccionComando.ENCENDER) {
      // El firmware V3.3 no tiene modo manual: solo ejecuta pulsos con duración.
      if (dto.duracion_seg === undefined || dto.duracion_seg === null) {
        throw new BadRequestException(
          `Para encender indica duracion_seg (de 1 a ${this.duracionMaxSeg} s): ` +
            'el ESP32 solo ejecuta pulsos con duración',
        );
      }
      if (dto.duracion_seg > this.duracionMaxSeg) {
        throw new BadRequestException(`La duración máxima del riego es de ${this.duracionMaxSeg} s`);
      }
    }
    await this.dispositivos.buscarEntidad(dto.dispositivo_id);
    const bomba = await this.bombaDe(dto.dispositivo_id);

    const comando = await this.dataSource.transaction(async (m) => {
      // Bloquea la fila del actuador: serializa los comandos de una misma bomba.
      await m.findOne(Actuador, { where: { id: bomba.id }, lock: { mode: 'pessimistic_write' } });
      await this.caducar(m, bomba.id);

      if (accion === AccionComando.ENCENDER) {
        const enCurso = await m.exists(ComandoActuador, {
          where: {
            actuadorId: bomba.id,
            accion: AccionComando.ENCENDER,
            estado: In([EstadoComando.PENDIENTE, EstadoComando.ENVIADO]),
            eliminado: false,
          },
        });
        if (enCurso) {
          throw new ConflictException(
            'Ya hay un riego en curso o por entregar para esta bomba; espera a que termine',
          );
        }
      }
      if (accion === AccionComando.APAGAR) {
        // Un "apagar" anula los "encender" que el ESP32 aún no recogió.
        // La BD no tiene estado 'cancelado', así que se marcan como 'fallido'.
        await m.update(
          ComandoActuador,
          { actuadorId: bomba.id, accion: AccionComando.ENCENDER, estado: EstadoComando.PENDIENTE },
          { estado: EstadoComando.FALLIDO, editadoPor: usuario?.id ?? null, editadoEn: new Date() },
        );
        // Si ya hay un "apagar" por entregar, no se encola otro: pulsar Apagar varias veces (o con el
        // ESP32 desconectado) llenaría el diario de 16 órdenes del firmware.
        const yaPendiente = await m.findOne(ComandoActuador, {
          where: {
            actuadorId: bomba.id,
            accion: AccionComando.APAGAR,
            estado: EstadoComando.PENDIENTE,
            eliminado: false,
          },
          order: { creadoEn: 'ASC', id: 'ASC' },
        });
        if (yaPendiente) return yaPendiente;
      }
      return m.save(
        m.create(ComandoActuador, {
          actuadorId: bomba.id,
          accion,
          duracionSeg: dto.duracion_seg ?? null,
          origen,
          usuarioId: usuario?.id ?? null,
          creadoPor: usuario?.id ?? null,
          estado: EstadoComando.PENDIENTE,
        }),
      );
    });

    return this.aRespuesta(comando, bomba.dispositivoId);
  }

  async obtenerEstado(dispositivoId: number) {
    const bomba = await this.bombaDe(dispositivoId);
    await this.caducar(this.dataSource.manager, bomba.id);
    const ultimo = await this.comandos.findOne({
      where: { actuadorId: bomba.id, eliminado: false },
      order: { creadoEn: 'DESC', id: 'DESC' },
    });
    const pendientes = await this.comandos.count({
      where: { actuadorId: bomba.id, estado: EstadoComando.PENDIENTE, eliminado: false },
    });
    return {
      dispositivo_id: dispositivoId,
      actuador_id: bomba.id,
      nombre: bomba.nombre,
      // Sin realimentación física. El firmware V3.4.4 confirma un "encender" al TERMINAR el pulso
      // (la bomba ya está apagada) y toda confirmación deja la fila en 'apagado'. Solo mientras el
      // último "encender" está 'enviado' (ultimo_comando) puede haber un pulso de ≤ duracion_max_seg.
      estado: bomba.estado,
      duracion_max_seg: this.duracionMaxSeg,
      caducidad_seg: CADUCIDAD_ENCENDER_SEG,
      comandos_pendientes: pendientes,
      ultimo_comando: ultimo ? this.aRespuesta(ultimo, dispositivoId) : null,
    };
  }

  async obtenerHistorial(dispositivoId?: number, limite = 50) {
    await this.caducar(this.dataSource.manager);
    const qb = this.comandos
      .createQueryBuilder('c')
      .innerJoinAndSelect('c.actuador', 'a')
      .where('a.tipo IN (:...tipos)', { tipos: TIPOS_RIEGO })
      .andWhere('c.eliminado = false')
      .orderBy('c.creadoEn', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .take(limite);
    if (dispositivoId) qb.andWhere('a.dispositivoId = :d', { d: dispositivoId });

    const filas = await qb.getMany();
    return filas.map((c) => this.aRespuesta(c, c.actuador.dispositivoId));
  }

  // El ESP32 consulta si hay un comando pendiente y lo marca como enviado.
  async obtenerPendienteParaESP32(dispositivoId: number, apiKey: string | undefined) {
    const dispositivo = await this.dispositivos.autenticarDispositivo(dispositivoId, apiKey);
    await this.dispositivos.registrarConexion(dispositivo.id);
    const bomba = await this.bombaDe(dispositivo.id);
    // Antes de elegir qué entregar: un "encender" viejo nunca debe llegar al ESP32.
    await this.caducar(this.dataSource.manager, bomba.id);

    const comando = await this.comandos.findOne({
      where: { actuadorId: bomba.id, estado: EstadoComando.PENDIENTE, eliminado: false },
      order: { creadoEn: 'ASC', id: 'ASC' },
    });
    if (!comando) return { hay_comando: false, intervalo_seg: dispositivo.intervaloSeg };

    // Update condicional: evita entregar el mismo comando dos veces.
    const r = await this.comandos.update(
      { id: comando.id, estado: EstadoComando.PENDIENTE },
      { estado: EstadoComando.ENVIADO, editadoEn: new Date() },
    );
    if (!r.affected) return { hay_comando: false, intervalo_seg: dispositivo.intervaloSeg };

    comando.estado = EstadoComando.ENVIADO;
    return {
      hay_comando: true,
      intervalo_seg: dispositivo.intervaloSeg,
      // El firmware V3.3 compara la acción con strcmp: solo acepta "ENCENDER"/"APAGAR" en mayúsculas.
      // Solo esta respuesta (la del ESP32) va en mayúsculas; la web sigue recibiendo minúsculas.
      comando: { ...this.aRespuesta(comando, dispositivo.id), accion: comando.accion.toUpperCase() },
    };
  }

  async confirmarComando(id: string, ejecutado: boolean, apiKey: string | undefined) {
    const comando = await this.comandos.findOne({
      where: { id, eliminado: false },
      relations: { actuador: true },
    });
    if (!comando) throw new NotFoundException('Comando no encontrado');

    const dispositivoId = comando.actuador.dispositivoId;
    await this.dispositivos.autenticarDispositivo(dispositivoId, apiKey);

    if (comando.estado === EstadoComando.PENDIENTE) {
      throw new BadRequestException('El comando aún no se entregó al ESP32, no se puede confirmar');
    }

    // Idempotente: el firmware reintenta el PATCH hasta recibir 2xx y no libera ese hueco de su diario
    // (16, en NVS) hasta entonces. Un comando ya final se responde 200 sin cambios. Solo se registra
    // el resultado si está 'enviado'. shortcut: un ack que llega después de que el comando caducó
    // (fallido) no se registra, porque 'fallido' no distingue "caducó tras entregarse" de "se anuló
    // sin entregarse"; si hace falta, añadir una columna enviado_en.
    const ahora = new Date();
    await this.dataSource.transaction(async (m) => {
      const r = await m
        .createQueryBuilder()
        .update(ComandoActuador)
        .set({
          estado: ejecutado ? EstadoComando.CONFIRMADO : EstadoComando.FALLIDO,
          confirmadoEn: ahora,
          editadoEn: ahora,
        })
        .where('id = :id AND confirmado_en IS NULL AND estado = :enviado', {
          id: comando.id,
          enviado: EstadoComando.ENVIADO,
        })
        .execute();
      // Tras cualquier confirmación la bomba está apagada: un "encender" se confirma (true o false)
      // cuando el pulso ya terminó, se interrumpió o se rechazó.
      if (r.affected) {
        await m.update(Actuador, { id: comando.actuadorId }, { estado: EstadoActuador.APAGADO, editadoEn: ahora });
      }
    });

    await this.dispositivos.registrarConexion(dispositivoId);
    const actual = await this.comandos.findOneByOrFail({ id: comando.id });
    return this.aRespuesta(actual, dispositivoId);
  }

  // La BD no tiene estado 'caducado' ni 'cancelado': se marcan como 'fallido'.
  // - "encender" pendiente con más de CADUCIDAD_ENCENDER_SEG desde que se creó.
  // - cualquier comando 'enviado' sin confirmar tras CADUCIDAD_ENVIADO_SEG desde que se entregó.
  private async caducar(m: EntityManager, actuadorId?: number): Promise<void> {
    const qb = m
      .createQueryBuilder()
      .update(ComandoActuador)
      .set({ estado: EstadoComando.FALLIDO, editadoEn: () => 'now()' })
      .where(
        `eliminado = false AND (
          (estado = :pendiente AND accion = :encender AND creado_en < now() - make_interval(secs => :cadEncender))
          OR (estado = :enviado AND COALESCE(editado_en, creado_en) < now() - make_interval(secs => :cadEnviado)))`,
        {
          pendiente: EstadoComando.PENDIENTE,
          enviado: EstadoComando.ENVIADO,
          encender: AccionComando.ENCENDER,
          cadEncender: CADUCIDAD_ENCENDER_SEG,
          cadEnviado: CADUCIDAD_ENVIADO_SEG,
        },
      );
    if (actuadorId !== undefined) qb.andWhere('actuador_id = :actuadorId', { actuadorId });
    await qb.execute();
  }

  private leerDuracionMax(valor: string | undefined): number {
    if (valor === undefined || valor.trim() === '') return DURACION_MAX_POR_DEFECTO;
    const n = Number(valor);
    if (!Number.isFinite(n)) {
      this.logger.warn(`RIEGO_DURACION_MAX_SEG='${valor}' no es un número; se usa ${DURACION_MAX_POR_DEFECTO} s`);
      return DURACION_MAX_POR_DEFECTO;
    }
    const ajustado = Math.min(DURACION_MAX_TOPE, Math.max(1, Math.trunc(n)));
    if (ajustado !== n) {
      this.logger.warn(
        `RIEGO_DURACION_MAX_SEG=${valor} fuera de 1..${DURACION_MAX_TOPE} o no entero; se usa ${ajustado} s`,
      );
    }
    return ajustado;
  }

  private async bombaDe(dispositivoId: number): Promise<Actuador> {
    const bomba = await this.actuadores.findOne({
      where: { dispositivoId, tipo: In(TIPOS_RIEGO), eliminado: false },
      order: { id: 'ASC' },
    });
    if (!bomba) throw new NotFoundException('Ese dispositivo no tiene actuador de riego (bomba o válvula)');
    return bomba;
  }

  private aRespuesta(c: ComandoActuador, dispositivoId: number) {
    return {
      id: c.id,
      dispositivo_id: dispositivoId,
      actuador_id: c.actuadorId,
      accion: c.accion,
      duracion_seg: c.duracionSeg,
      origen: c.origen,
      estado: c.estado,
      usuario_id: c.usuarioId,
      creado_en: c.creadoEn,
      confirmado_en: c.confirmadoEn,
    };
  }
}
