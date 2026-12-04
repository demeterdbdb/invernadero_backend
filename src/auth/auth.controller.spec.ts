import { Test, TestingModule } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';

describe('AuthController', () => {
  it('se crea con el servicio inyectado', async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: {} }],
    }).compile();
    expect(module.get(AuthController)).toBeDefined();
  });
});
