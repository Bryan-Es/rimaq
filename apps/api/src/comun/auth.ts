// Sesión del panel: JWT en una cookie httpOnly. El guard global exige sesión en todo /api,
// salvo en las rutas marcadas con @Publico().
import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { Rol } from "@rimaq/db";

export const COOKIE_SESION = "rimaq_sesion";
const DURACION_S = 60 * 60 * 24 * 7;

export interface Sesion {
  usuarioId: string;
  tiendaId: string;
  rol: Rol;
  nombre: string;
}

function secreto(): string {
  const s = process.env.JWT_SECRETO;
  if (!s || s.length < 32) throw new Error("JWT_SECRETO debe tener al menos 32 caracteres en .env");
  return s;
}

export function emitirSesion(res: Response, sesion: Sesion): void {
  const token = jwt.sign(sesion, secreto(), { expiresIn: DURACION_S });
  res.cookie(COOKIE_SESION, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: DURACION_S * 1000,
    path: "/",
  });
}

export function cerrarSesion(res: Response): void {
  res.clearCookie(COOKIE_SESION, { path: "/" });
}

export function leerSesion(req: Request): Sesion | undefined {
  const token = (req.cookies as Record<string, string> | undefined)?.[COOKIE_SESION];
  if (!token) return undefined;
  try {
    const d = jwt.verify(token, secreto()) as Sesion;
    return { usuarioId: d.usuarioId, tiendaId: d.tiendaId, rol: d.rol, nombre: d.nombre };
  } catch {
    return undefined;
  }
}

const PUBLICO = "rimaq:publico";
const SOLO_ADMIN = "rimaq:solo-admin";

/** La ruta no requiere sesión. */
export const Publico = () => SetMetadata(PUBLICO, true);
/** La ruta solo es para administradores de la tienda. */
export const SoloAdmin = () => SetMetadata(SOLO_ADMIN, true);

/** Inyecta la sesión del usuario en un parámetro del controlador. */
export const Usuario = createParamDecorator((_: unknown, ctx: ExecutionContext): Sesion => {
  return (ctx.switchToHttp().getRequest() as Request & { sesion: Sesion }).sesion;
});

@Injectable()
export class GuardSesion implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const objetivos = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLICO, objetivos)) return true;
    const req = ctx.switchToHttp().getRequest<Request & { sesion?: Sesion }>();
    const sesion = leerSesion(req);
    if (!sesion) throw new UnauthorizedException("Inicia sesión para continuar");
    if (this.reflector.getAllAndOverride<boolean>(SOLO_ADMIN, objetivos) && sesion.rol !== "admin") {
      throw new ForbiddenException("Solo un administrador de la tienda puede hacer esto");
    }
    req.sesion = sesion;
    return true;
  }
}
