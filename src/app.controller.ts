import { Controller, Get } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppService } from './app.service.js';
import { Public } from './auth/decorators/public.decorator.js';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly dataSource: DataSource,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  // Health check para Render y para el keep-alive: público y sin datos sensibles.
  // Lee una tabla real (no solo SELECT 1) para que Supabase registre actividad
  // en la base de datos y no pause el proyecto.
  @Public()
  @Get('health')
  async health() {
    await this.dataSource.query('SELECT 1 FROM usuario LIMIT 1');
    return { status: 'ok', hora: new Date().toISOString() };
  }
}
