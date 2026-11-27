import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RolEnum } from './entities/usuario.entity.js';
import { UsuariosController } from './usuarios.controller.js';
import { UsuariosService } from './usuarios.service.js';

describe('UsuariosController', () => {
  let controller: UsuariosController;
  const service = { findOne: vi.fn().mockResolvedValue({ id: 2 }) };
  const sesion = (id: number, rol: RolEnum) => ({ id, userId: id, correo: 'x@x.mx', rol });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsuariosController],
      providers: [{ provide: UsuariosService, useValue: service }],
    }).compile();
    controller = module.get(UsuariosController);
  });

  it('un visor solo puede consultar su propio usuario', () => {
    expect(() => controller.findOne(2, sesion(7, RolEnum.VISOR))).toThrow(ForbiddenException);
    expect(controller.findOne(7, sesion(7, RolEnum.VISOR))).toBeDefined();
  });

  it('un operador puede consultar a otros usuarios', async () => {
    await expect(controller.findOne(2, sesion(7, RolEnum.OPERADOR))).resolves.toEqual({ id: 2 });
  });
});
