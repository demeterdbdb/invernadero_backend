import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RolEnum } from '../usuarios/entities/usuario.entity.js';
import { UsuariosService } from '../usuarios/usuarios.service.js';
import { AuthService } from './auth.service.js';

describe('AuthService', () => {
  let service: AuthService;
  const usuarios = { crear: vi.fn(), findParaLogin: vi.fn() };
  const jwt = { signAsync: vi.fn().mockResolvedValue('token-firmado') };

  beforeEach(async () => {
    vi.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UsuariosService, useValue: usuarios },
        { provide: JwtService, useValue: jwt },
      ],
    }).compile();
    service = module.get(AuthService);
  });

  it('registro ignora el rol enviado y crea siempre un visor', async () => {
    const dto = { nombre: 'Eve', correo: 'eve@x.mx', password_hash: 'Segura#2026', rol: RolEnum.ADMIN };
    await service.registro(dto as never);
    expect(usuarios.crear).toHaveBeenCalledWith(
      { nombre: 'Eve', correo: 'eve@x.mx', password_hash: 'Segura#2026', rol: RolEnum.VISOR },
      null,
    );
  });

  it('login devuelve token con credenciales válidas', async () => {
    const hash = await bcrypt.hash('Segura#2026', 4);
    usuarios.findParaLogin.mockResolvedValue({ id: 1, correo: 'a@x.mx', rol: RolEnum.ADMIN, activo: true, password_hash: hash });
    await expect(service.login('a@x.mx', 'Segura#2026')).resolves.toEqual({ message: 'Login exitoso', token: 'token-firmado' });
    expect(jwt.signAsync).toHaveBeenCalledWith({ sub: 1, correo: 'a@x.mx', rol: RolEnum.ADMIN });
  });

  it('login rechaza usuarios inactivos aunque la contraseña sea correcta', async () => {
    const hash = await bcrypt.hash('Segura#2026', 4);
    usuarios.findParaLogin.mockResolvedValue({ id: 1, correo: 'a@x.mx', rol: RolEnum.VISOR, activo: false, password_hash: hash });
    await expect(service.login('a@x.mx', 'Segura#2026')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('login rechaza correo inexistente y contraseña incorrecta', async () => {
    usuarios.findParaLogin.mockResolvedValue(null);
    await expect(service.login('no@x.mx', 'x')).rejects.toBeInstanceOf(UnauthorizedException);

    const hash = await bcrypt.hash('Segura#2026', 4);
    usuarios.findParaLogin.mockResolvedValue({ id: 1, activo: true, password_hash: hash });
    await expect(service.login('a@x.mx', 'otra')).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
