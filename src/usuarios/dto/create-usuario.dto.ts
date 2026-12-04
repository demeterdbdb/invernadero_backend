import { OmitType } from '@nestjs/mapped-types';
import { IsEmail, IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { RolEnum } from '../entities/usuario.entity.js';

export class CreateUsuarioDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(80)
    nombre: string;

    @IsEmail({}, { message: 'correo debe ser un correo electrónico válido' })
    @MaxLength(120)
    correo: string;

    // Contraseña en claro: el servidor la cifra con bcrypt antes de guardarla.
    // El nombre del campo se conserva por compatibilidad con el frontend.
    // bcrypt solo usa los primeros 72 bytes, por eso el máximo.
    @IsString()
    @MinLength(8, { message: 'la contraseña debe tener al menos 8 caracteres' })
    @MaxLength(72)
    password_hash: string;

    @IsOptional()
    @IsEnum(RolEnum)
    rol?: RolEnum;
}

// Registro público: el rol no se acepta del cliente, siempre es "visor".
export class RegistroDto extends OmitType(CreateUsuarioDto, ['rol'] as const) {}

export class LoginDto{
    @IsString()
    @IsNotEmpty()
    correo: string;

    @IsString()
    @IsNotEmpty()
    password: string;
}
