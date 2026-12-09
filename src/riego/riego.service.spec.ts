import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AccionComando } from './entities/comando.entity.js';
import { RiegoService } from './riego.service.js';

// RIEGO_DURACION_MAX_SEG nunca puede superar los 120 s del firmware V3.4.4.
function servicio(valor: string | undefined) {
  const dispositivos = { buscarEntidad: vi.fn().mockRejectedValue(new Error('llegó a la BD')) };
  const config = { get: () => valor };
  return new RiegoService({} as never, {} as never, {} as never, dispositivos as never, config as never);
}
const encender = (s: RiegoService, duracion_seg: number) =>
  s.crearComando(AccionComando.ENCENDER, { dispositivo_id: 2, duracion_seg }, null);

describe('RiegoService: duración máxima', () => {
  it.each(['121', '300', '3600'])('RIEGO_DURACION_MAX_SEG=%s se limita a 120 s', async (valor) => {
    const s = servicio(valor);
    await expect(encender(s, 121)).rejects.toThrow(new BadRequestException('La duración máxima del riego es de 120 s'));
    await expect(encender(s, 120)).rejects.toThrow('llegó a la BD'); // 120 s pasa la validación
  });

  it('se puede bajar (3 s, 5 s) y por defecto es 120 s', async () => {
    await expect(encender(servicio('3'), 4)).rejects.toThrow('La duración máxima del riego es de 3 s');
    await expect(encender(servicio('5'), 6)).rejects.toThrow('La duración máxima del riego es de 5 s');
    await expect(encender(servicio(undefined), 121)).rejects.toThrow('La duración máxima del riego es de 120 s');
    await expect(encender(servicio(undefined), 30)).rejects.toThrow('llegó a la BD'); // 30 s pasa por defecto
  });
});
