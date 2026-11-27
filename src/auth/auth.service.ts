import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { RegistroDto } from '../usuarios/dto/create-usuario.dto.js';
import { RolEnum } from '../usuarios/entities/usuario.entity.js';
import { UsuariosService } from '../usuarios/usuarios.service.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly usuariosService: UsuariosService,
    private readonly jwtService: JwtService,
  ) {}

  // Registro público: el rol siempre es "visor". Solo un admin asigna otros roles
  // (POST /usuarios o PATCH /usuarios/:id).
  registro(dto: RegistroDto) {
    return this.usuariosService.crear(
      { nombre: dto.nombre, correo: dto.correo, password_hash: dto.password_hash, rol: RolEnum.VISOR },
      null,
    );
  }

  async login(correo: string, password: string) {
    const usuario = await this.usuariosService.findParaLogin(correo);
    const esValida = usuario ? await bcrypt.compare(password, usuario.password_hash) : false;
    // Mismo mensaje en todos los casos para no revelar qué correos existen.
    if (!usuario || !esValida || !usuario.activo) {
      throw new UnauthorizedException('Credenciales inválidas');
    }
    const payload = { sub: usuario.id, correo: usuario.correo, rol: usuario.rol };
    return { message: 'Login exitoso', token: await this.jwtService.signAsync(payload) };
  }
}
