import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { UsuarioActual, type UsuarioSesion } from '../common/usuario-actual.decorator.js';
import { RolEnum } from './entities/usuario.entity.js';
import { UsuariosService } from './usuarios.service.js';
import { CreateUsuarioDto } from './dto/create-usuario.dto.js';
import { UpdateUsuarioDto } from './dto/update-usuario.dto.js';

// Todas las rutas requieren sesión (JwtAuthGuard global).
@Controller('usuarios')
export class UsuariosController {
  constructor(private readonly usuariosService: UsuariosService) {}

  // Alta administrativa: permite elegir rol. El registro público es POST /auth/registro.
  @Roles(RolEnum.ADMIN)
  @Post()
  create(@Body() dto: CreateUsuarioDto, @UsuarioActual() usuario: UsuarioSesion) {
    return this.usuariosService.crear(dto, usuario.id);
  }

  @Roles(RolEnum.ADMIN, RolEnum.OPERADOR)
  @Get()
  findAll() {
    return this.usuariosService.findAll();
  }

  // Admin y operador ven cualquier usuario; un visor solo a sí mismo.
  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number, @UsuarioActual() usuario: UsuarioSesion) {
    if (usuario.rol === RolEnum.VISOR && usuario.id !== id) {
      throw new ForbiddenException('No tienes permisos para realizar esta acción');
    }
    return this.usuariosService.findOne(id);
  }

  @Roles(RolEnum.ADMIN)
  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateUsuarioDto,
    @UsuarioActual() usuario: UsuarioSesion,
  ) {
    return this.usuariosService.update(id, dto, usuario.id);
  }

  @Roles(RolEnum.ADMIN)
  @Delete(':id')
  @HttpCode(204)
  eliminar(@Param('id', ParseIntPipe) id: number, @UsuarioActual() usuario: UsuarioSesion) {
    return this.usuariosService.eliminar(id, usuario.id);
  }
}
