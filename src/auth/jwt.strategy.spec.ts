import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { RolEnum } from '../usuarios/entities/usuario.entity.js';
import type { UsuariosService } from '../usuarios/usuarios.service.js';
import { JwtStrategy, tokenDeQueryEnStream } from './jwt.strategy.js';

const config = { get: () => 'secreto-de-prueba' } as unknown as ConfigService;

describe('JwtStrategy', () => {
  it('usa el usuario actual de la BD (rol vigente)', async () => {
    const usuarios = { findActivo: vi.fn().mockResolvedValue({ id: 4, correo: 'a@x.mx', rol: RolEnum.OPERADOR }) };
    const estrategia = new JwtStrategy(config, usuarios as unknown as UsuariosService);
    await expect(estrategia.validate({ sub: 4, correo: 'a@x.mx', rol: 'visor' })).resolves.toEqual({
      id: 4, userId: 4, correo: 'a@x.mx', rol: RolEnum.OPERADOR,
    });
  });

  it('rechaza el token si el usuario fue desactivado o eliminado', async () => {
    const usuarios = { findActivo: vi.fn().mockResolvedValue(null) };
    const estrategia = new JwtStrategy(config, usuarios as unknown as UsuariosService);
    await expect(estrategia.validate({ sub: 4, correo: 'a@x.mx', rol: 'admin' })).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('tokenDeQueryEnStream', () => {
  const req = (path: string, query: Record<string, unknown>) => ({ path, query }) as unknown as Request;

  it('acepta ?token= solo en /alertas/stream', () => {
    expect(tokenDeQueryEnStream(req('/alertas/stream', { token: 'abc' }))).toBe('abc');
    expect(tokenDeQueryEnStream(req('/alertas', { token: 'abc' }))).toBeNull();
    expect(tokenDeQueryEnStream(req('/usuarios', { token: 'abc' }))).toBeNull();
    expect(tokenDeQueryEnStream(req('/alertas/stream', {}))).toBeNull();
  });
});
