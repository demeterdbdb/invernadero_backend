import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { Not, Repository } from 'typeorm';
import { esViolacionUnique } from '../common/pg-errores.js';
import { RolEnum, Usuario } from './entities/usuario.entity.js';
import { CreateUsuarioDto } from './dto/create-usuario.dto.js';
import { UpdateUsuarioDto } from './dto/update-usuario.dto.js';

const SALT_ROUNDS = 10;

/** Usuario tal como se devuelve al cliente: sin el hash de la contraseña. */
export type UsuarioPublico = Omit<Usuario, 'password_hash'>;

function sinPassword(u: Usuario): UsuarioPublico {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { password_hash, ...resto } = u;
  return resto;
}

@Injectable()
export class UsuariosService {
  constructor(
    @InjectRepository(Usuario)
    private readonly usuarioRepository: Repository<Usuario>,
  ) {}

  /** Crea un usuario con la contraseña cifrada. creadoPor es null en el registro público. */
  async crear(dto: CreateUsuarioDto, creadoPor: number | null): Promise<UsuarioPublico> {
    const correo = dto.correo.trim();
    await this.validarCorreoLibre(correo);

    const usuario = this.usuarioRepository.create({
      nombre: dto.nombre,
      correo,
      password_hash: await bcrypt.hash(dto.password_hash, SALT_ROUNDS),
      rol: dto.rol ?? RolEnum.VISOR,
      creado_por: creadoPor as number,
    });
    try {
      return sinPassword(await this.usuarioRepository.save(usuario));
    } catch (e) {
      if (esViolacionUnique(e)) throw new ConflictException('El correo ya está registrado en el sistema');
      throw e;
    }
  }

  findAll() {
    return this.usuarioRepository.find({ where: { eliminado: false }, order: { id: 'ASC' } });
  }

  async findOne(id: number) {
    const usuario = await this.usuarioRepository.findOneBy({ id, eliminado: false });
    if (!usuario) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return usuario;
  }

  /** Usuario que puede usar el sistema (ni eliminado ni inactivo), o null. Lo usa JwtStrategy. */
  findActivo(id: number) {
    return this.usuarioRepository.findOneBy({ id, eliminado: false, activo: true });
  }

  /** Solo para el login: incluye password_hash y excluye usuarios eliminados. */
  findParaLogin(correo: string) {
    return this.usuarioRepository
      .createQueryBuilder('u')
      .addSelect('u.password_hash')
      .where('u.correo = :correo AND u.eliminado = false', { correo: correo.trim() })
      .getOne();
  }

  async update(id: number, dto: UpdateUsuarioDto, editadoPor: number) {
    await this.findOne(id);

    const cambios: Partial<Usuario> = {};
    if (dto.nombre !== undefined) cambios.nombre = dto.nombre;
    if (dto.correo !== undefined) {
      cambios.correo = dto.correo.trim();
      await this.validarCorreoLibre(cambios.correo, id);
    }
    if (dto.rol !== undefined) cambios.rol = dto.rol;
    if (dto.activo !== undefined) cambios.activo = dto.activo;
    if (dto.password_hash !== undefined) {
      cambios.password_hash = await bcrypt.hash(dto.password_hash, SALT_ROUNDS);
    }
    if (Object.keys(cambios).length === 0) {
      throw new BadRequestException('No se envió ningún campo para actualizar');
    }

    try {
      await this.usuarioRepository.update(id, { ...cambios, editado_por: editadoPor, editado_en: new Date() });
    } catch (e) {
      if (esViolacionUnique(e)) throw new ConflictException('El correo ya está registrado en el sistema');
      throw e;
    }
    return this.findOne(id);
  }

  /** Borrado lógico. Un administrador no puede eliminarse a sí mismo. */
  async eliminar(id: number, eliminadoPor: number): Promise<void> {
    if (id === eliminadoPor) {
      throw new BadRequestException('No puedes eliminar tu propio usuario');
    }
    await this.findOne(id);
    await this.usuarioRepository.update(id, {
      eliminado: true,
      activo: false,
      editado_por: eliminadoPor,
      editado_en: new Date(),
    });
  }

  private async validarCorreoLibre(correo: string, ignorarId?: number) {
    // Incluye eliminados: el correo sigue ocupado en la tabla.
    const existe = await this.usuarioRepository.exists({
      where: ignorarId === undefined ? { correo } : { correo, id: Not(ignorarId) },
    });
    if (existe) throw new ConflictException('El correo ya está registrado en el sistema');
  }
}
