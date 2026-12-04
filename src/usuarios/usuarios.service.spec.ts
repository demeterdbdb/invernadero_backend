import { BadRequestException, ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RolEnum, Usuario } from './entities/usuario.entity.js';
import { UsuariosService } from './usuarios.service.js';

describe('UsuariosService', () => {
  let service: UsuariosService;
  const repo = {
    exists: vi.fn(),
    create: vi.fn((x) => x),
    save: vi.fn(async (x) => ({ id: 9, activo: true, eliminado: false, ...x })),
    findOneBy: vi.fn(),
    update: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [UsuariosService, { provide: getRepositoryToken(Usuario), useValue: repo }],
    }).compile();
    service = module.get(UsuariosService);
  });

  it('crear cifra la contraseña y no la devuelve', async () => {
    repo.exists.mockResolvedValue(false);
    const r = await service.crear({ nombre: 'Ana', correo: ' ana@x.mx ', password_hash: 'Segura#2026' }, 1);

    const guardado = repo.save.mock.calls[0][0];
    expect(guardado.password_hash).not.toBe('Segura#2026');
    expect(await bcrypt.compare('Segura#2026', guardado.password_hash)).toBe(true);
    expect(guardado).toMatchObject({ correo: 'ana@x.mx', rol: RolEnum.VISOR, creado_por: 1 });
    expect(r).not.toHaveProperty('password_hash');
  });

  it('crear rechaza un correo ya registrado', async () => {
    repo.exists.mockResolvedValue(true);
    await expect(
      service.crear({ nombre: 'Ana', correo: 'ana@x.mx', password_hash: 'Segura#2026' }, null),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('update cifra la nueva contraseña y registra quién editó', async () => {
    repo.findOneBy.mockResolvedValue({ id: 5 });
    await service.update(5, { password_hash: 'NuevaClave#1' }, 1);
    const cambios = repo.update.mock.calls[0][1];
    expect(await bcrypt.compare('NuevaClave#1', cambios.password_hash)).toBe(true);
    expect(cambios.editado_por).toBe(1);
  });

  it('eliminar hace borrado lógico y no permite eliminarse a sí mismo', async () => {
    await expect(service.eliminar(3, 3)).rejects.toBeInstanceOf(BadRequestException);

    repo.findOneBy.mockResolvedValue({ id: 5 });
    await service.eliminar(5, 1);
    expect(repo.update).toHaveBeenCalledWith(5, expect.objectContaining({ eliminado: true, activo: false, editado_por: 1 }));
  });
});
