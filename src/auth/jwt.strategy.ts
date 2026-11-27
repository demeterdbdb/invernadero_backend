// Valida el token JWT de cada petición protegida.
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { UsuarioSesion } from '../common/usuario-actual.decorator.js';
import { UsuariosService } from '../usuarios/usuarios.service.js';

/** Ruta SSE: EventSource del navegador no puede enviar cabeceras, así que acepta ?token=. */
export const RUTA_STREAM = '/alertas/stream';

export function tokenDeQueryEnStream(req: Request): string | null {
  const token = req.query?.token;
  return req.path === RUTA_STREAM && typeof token === 'string' && token.length > 0 ? token : null;
}

interface PayloadJwt {
  sub: number;
  correo: string;
  rol: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly usuariosService: UsuariosService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        tokenDeQueryEnStream,
      ]),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('JWT_SECRET') as string,
    });
  }

  // Se consulta el usuario en cada petición: si fue desactivado o eliminado, el token
  // deja de servir de inmediato, y un cambio de rol se aplica sin esperar a que expire.
  async validate(payload: PayloadJwt): Promise<UsuarioSesion> {
    const usuario = await this.usuariosService.findActivo(payload.sub);
    if (!usuario) {
      throw new UnauthorizedException('La sesión ya no es válida; inicia sesión de nuevo');
    }
    // id lo usan los módulos para auditoría; userId se mantiene por compatibilidad.
    return { id: usuario.id, userId: usuario.id, correo: usuario.correo, rol: usuario.rol };
  }
}
