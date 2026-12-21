// Alta de tiendas, sesión, configuración de la tienda y equipo (administradores y vendedores).
import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { ConfigTiendaSchema } from "@rimaq/core";
import { conTienda, sistema, type FilaTienda, type FilaUsuario } from "@rimaq/db";
import { cerrarSesion, emitirSesion, Publico, SoloAdmin, Usuario, type Sesion } from "../comun/auth.js";
import { limitar, slugDe, validar } from "../comun/util.js";

const Clave = z.string().min(8, "La contraseña debe tener al menos 8 caracteres").max(100);
const Telefono = z
  .string()
  .regex(/^\d{10,15}$/, "Número con código de país y sin +, p. ej. 593991234567")
  .nullable()
  .optional();

const RegistroSchema = z.object({
  nombre_tienda: z.string().min(2).max(80),
  rubro: z.string().min(2).max(80).default("tienda"),
  nombre: z.string().min(2).max(80),
  email: z.email(),
  password: Clave,
});

const HASH_FALSO = bcrypt.hashSync("sin-usuario", 10);

const LoginSchema = z.object({ email: z.string(), password: z.string() });

@Controller("api/auth")
export class AuthController {
  @Publico()
  @Post("registro")
  async registro(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    limitar(`registro:${req.ip}`, 5, 60 * 60 * 1000);
    const d = validar(RegistroSchema, body);
    const yaExiste = await sistema.uno<{ existe: boolean }>("SELECT email_registrado($1) AS existe", [d.email]);
    if (yaExiste?.existe) throw new ConflictException("Ese correo ya tiene una cuenta. Inicia sesión.");

    let slug = slugDe(d.nombre_tienda) || "tienda";
    const libre = await sistema.uno<{ ok: boolean }>("SELECT slug_disponible($1) AS ok", [slug]);
    if (!libre?.ok) slug = `${slug}-${crypto.randomUUID().slice(0, 6)}`;

    const tiendaId = crypto.randomUUID();
    const prefijo = (slugDe(d.nombre_tienda).replace(/-/g, "").slice(0, 3) || "PED").toUpperCase();
    const config = ConfigTiendaSchema.parse({ rubro: d.rubro, prefijo_pedidos: prefijo });
    const hash = await bcrypt.hash(d.password, 10);
    const usuario = await conTienda(tiendaId, async (db) => {
      await db.q("INSERT INTO tiendas (id, nombre, slug, config) VALUES ($1, $2, $3, $4)", [tiendaId, d.nombre_tienda, slug, config]);
      return db.uno<{ id: string }>(
        `INSERT INTO usuarios (tienda_id, nombre, email, password_hash, rol) VALUES ($1, $2, $3, $4, 'admin') RETURNING id`,
        [tiendaId, d.nombre, d.email, hash],
      );
    });
    const sesion: Sesion = { usuarioId: usuario!.id, tiendaId, rol: "admin", nombre: d.nombre };
    emitirSesion(res, sesion);
    return sesion;
  }

  @Publico()
  @Post("login")
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    limitar(`login:${req.ip}`, 10, 10 * 60 * 1000);
    const d = validar(LoginSchema, body);
    const u = await sistema.uno<{ id: string; tienda_id: string; nombre: string; password_hash: string; rol: "admin" | "vendedor"; activo: boolean }>(
      "SELECT * FROM buscar_usuario_para_login($1)",
      [d.email.trim()],
    );
    // Se compara igual aunque no exista, para no revelar qué correos están registrados.
    const ok = await bcrypt.compare(d.password, u?.password_hash ?? HASH_FALSO);
    if (!u || !ok || !u.activo) throw new UnauthorizedException("Correo o contraseña incorrectos");
    const sesion: Sesion = { usuarioId: u.id, tiendaId: u.tienda_id, rol: u.rol, nombre: u.nombre };
    emitirSesion(res, sesion);
    return sesion;
  }

  @Publico()
  @Post("salir")
  salir(@Res({ passthrough: true }) res: Response) {
    cerrarSesion(res);
    return { ok: true };
  }

  @Get("yo")
  async yo(@Usuario() s: Sesion) {
    return conTienda(s.tiendaId, async (db) => {
      const tienda = await db.uno<FilaTienda>("SELECT id, nombre, slug FROM tiendas");
      const usuario = await db.uno<FilaUsuario>(
        "SELECT id, nombre, email, rol, telefono_whatsapp, recibe_avisos FROM usuarios WHERE id = $1",
        [s.usuarioId],
      );
      if (!usuario) throw new UnauthorizedException();
      return { tienda, usuario };
    });
  }
}

const TiendaSchema = z.object({
  nombre: z.string().min(2).max(80),
  config: ConfigTiendaSchema,
});

const SinonimosSchema = z.object({
  frases: z.record(z.string(), z.array(z.string())).default({}),
  palabras: z.array(z.array(z.string()).min(1)).default([]),
});

@Controller("api/tienda")
export class TiendaController {
  @Get()
  async obtener(@Usuario() s: Sesion) {
    return conTienda(s.tiendaId, (db) => db.uno<FilaTienda>("SELECT id, nombre, slug, config, sinonimos FROM tiendas"));
  }

  @SoloAdmin()
  @Put()
  async guardar(@Usuario() s: Sesion, @Body() body: unknown) {
    const d = validar(TiendaSchema, body);
    await conTienda(s.tiendaId, (db) => db.q("UPDATE tiendas SET nombre = $1, config = $2", [d.nombre, d.config]));
    return { ok: true };
  }

  @SoloAdmin()
  @Put("sinonimos")
  async sinonimos(@Usuario() s: Sesion, @Body() body: unknown) {
    const d = validar(SinonimosSchema, body);
    await conTienda(s.tiendaId, (db) => db.q("UPDATE tiendas SET sinonimos = $1", [d]));
    return { ok: true };
  }
}

const NuevoUsuarioSchema = z.object({
  nombre: z.string().min(2).max(80),
  email: z.email(),
  password: Clave,
  rol: z.enum(["admin", "vendedor"]),
  telefono_whatsapp: Telefono,
  recibe_avisos: z.boolean().default(true),
});

const EditarUsuarioSchema = z.object({
  nombre: z.string().min(2).max(80).optional(),
  rol: z.enum(["admin", "vendedor"]).optional(),
  telefono_whatsapp: Telefono,
  recibe_avisos: z.boolean().optional(),
  activo: z.boolean().optional(),
  password: Clave.optional(),
});

@Controller("api/equipo")
export class EquipoController {
  @Get()
  async listar(@Usuario() s: Sesion) {
    return conTienda(s.tiendaId, (db) =>
      db.q<FilaUsuario>(
        "SELECT id, nombre, email, rol, telefono_whatsapp, recibe_avisos, activo, creado_en FROM usuarios ORDER BY rol, nombre",
      ),
    );
  }

  @SoloAdmin()
  @Post()
  async crear(@Usuario() s: Sesion, @Body() body: unknown) {
    const d = validar(NuevoUsuarioSchema, body);
    const existe = await sistema.uno<{ existe: boolean }>("SELECT email_registrado($1) AS existe", [d.email]);
    if (existe?.existe) throw new ConflictException("Ese correo ya está en uso");
    const hash = await bcrypt.hash(d.password, 10);
    return conTienda(s.tiendaId, (db) =>
      db.uno(
        `INSERT INTO usuarios (tienda_id, nombre, email, password_hash, rol, telefono_whatsapp, recibe_avisos)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, nombre, email, rol, telefono_whatsapp, recibe_avisos, activo`,
        [s.tiendaId, d.nombre, d.email, hash, d.rol, d.telefono_whatsapp ?? null, d.recibe_avisos],
      ),
    );
  }

  /** Cada usuario puede editar sus avisos y teléfono; el resto de cambios son solo para administradores. */
  @Patch(":id")
  async editar(@Usuario() s: Sesion, @Param("id") id: string, @Body() body: unknown) {
    const d = validar(EditarUsuarioSchema, body);
    const esPropio = id === s.usuarioId;
    if (s.rol !== "admin" && (!esPropio || d.rol || d.activo !== undefined || d.nombre)) {
      throw new UnauthorizedException("Solo un administrador puede cambiar eso");
    }
    if (esPropio && (d.rol === "vendedor" || d.activo === false)) {
      throw new ConflictException("No puedes quitarte el rol de administrador ni desactivarte a ti mismo");
    }
    const hash = d.password ? await bcrypt.hash(d.password, 10) : null;
    const fila = await conTienda(s.tiendaId, (db) =>
      db.uno(
        `UPDATE usuarios SET
           nombre = COALESCE($2, nombre), rol = COALESCE($3, rol),
           telefono_whatsapp = CASE WHEN $4::boolean THEN $5 ELSE telefono_whatsapp END,
           recibe_avisos = COALESCE($6, recibe_avisos), activo = COALESCE($7, activo),
           password_hash = COALESCE($8, password_hash)
         WHERE id = $1 RETURNING id, nombre, email, rol, telefono_whatsapp, recibe_avisos, activo`,
        [id, d.nombre ?? null, d.rol ?? null, d.telefono_whatsapp !== undefined, d.telefono_whatsapp ?? null,
         d.recibe_avisos ?? null, d.activo ?? null, hash],
      ),
    );
    if (!fila) throw new NotFoundException("Usuario no encontrado");
    return fila;
  }

  @SoloAdmin()
  @Delete(":id")
  async eliminar(@Usuario() s: Sesion, @Param("id") id: string) {
    if (id === s.usuarioId) throw new ConflictException("No puedes eliminar tu propia cuenta");
    // Se desactiva en vez de borrar: sus mensajes y aprobaciones quedan en el historial.
    await conTienda(s.tiendaId, (db) => db.q("UPDATE usuarios SET activo = false WHERE id = $1", [id]));
    return { ok: true };
  }
}
