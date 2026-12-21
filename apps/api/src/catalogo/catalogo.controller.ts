// Catálogo: listado, edición rápida, importación de archivos y conectores.
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { z } from "zod";
import {
  CAMPOS_PRODUCTO,
  aplicarMapeo,
  cifrar,
  descifrar,
  enmascarar,
  filasAProductos,
  leerArchivoCatalogo,
  sugerirMapeo,
  type Fila,
  type Mapeo,
} from "@rimaq/core";
import { conTienda, type FilaConector } from "@rimaq/db";
import { SoloAdmin, Usuario, type Sesion } from "../comun/auth.js";
import { validar } from "../comun/util.js";
import { CatalogoService } from "./catalogo.service.js";
import { ConectoresService, leerOrigen, validarConsulta } from "./conectores.service.js";

const MapeoSchema = z.record(z.string().regex(/^[a-z0-9_]+$/), z.string().max(100));

function resumenFilas(filas: Fila[]) {
  const columnas = [...new Set(filas.slice(0, 50).flatMap((f) => Object.keys(f)))];
  return { columnas, muestra: filas.slice(0, 5), total_filas: filas.length, mapeo_sugerido: sugerirMapeo(columnas) };
}

function vistaPrevia(filas: Fila[], mapeo: Mapeo | undefined) {
  const { productos, errores } = filasAProductos(filas.map((f) => aplicarMapeo(f, mapeo)));
  return { validos: productos.length, errores: errores.slice(0, 50), total_errores: errores.length, ejemplo: productos.slice(0, 3) };
}

type Archivo = { originalname: string; buffer: Buffer; size: number };
const SUBIDA = FileInterceptor("archivo", { limits: { fileSize: 15 * 1024 * 1024 } });

@Controller("api/catalogo")
export class CatalogoController {
  constructor(
    @Inject(CatalogoService) private readonly catalogo: CatalogoService,
    @Inject(ConectoresService) private readonly conectores: ConectoresService,
  ) {}

  @Get("productos")
  async listar(
    @Usuario() s: Sesion,
    @Query("q") q = "",
    @Query("inactivos") inactivos = "false",
    @Query("pagina") pagina = "1",
  ) {
    const porPagina = 50;
    const offset = (Math.max(1, Number(pagina) || 1) - 1) * porPagina;
    return conTienda(s.tiendaId, async (db) => {
      const filtro = `%${q.trim()}%`;
      const donde = `($1 = '%%' OR sku ILIKE $1 OR nombre ILIKE $1 OR marca ILIKE $1 OR categoria ILIKE $1)
                     AND ($2::boolean OR activo)`;
      const [total] = await db.q<{ n: number }>(`SELECT count(*)::int AS n FROM productos WHERE ${donde}`, [filtro, inactivos === "true"]);
      const productos = await db.q(
        `SELECT id, sku, nombre, marca, categoria, precio_efectivo, precio_tarjeta, stock, garantia_meses,
                especificaciones, descripcion, activo, origen, actualizado_en
         FROM productos WHERE ${donde} ORDER BY categoria, nombre LIMIT ${porPagina} OFFSET ${offset}`,
        [filtro, inactivos === "true"],
      );
      return { total: total.n, por_pagina: porPagina, productos };
    });
  }

  @Patch("productos/:id")
  async editar(@Usuario() s: Sesion, @Param("id") id: string, @Body() body: unknown) {
    const d = validar(
      z.object({
        precio_efectivo: z.number().positive().optional(),
        precio_tarjeta: z.number().positive().optional(),
        stock: z.record(z.string(), z.number().int().min(0)).optional(),
        activo: z.boolean().optional(),
      }),
      body,
    );
    const fila = await conTienda(s.tiendaId, (db) =>
      db.uno(
        `UPDATE productos SET precio_efectivo = COALESCE($2, precio_efectivo), precio_tarjeta = COALESCE($3, precio_tarjeta),
           stock = COALESCE($4, stock), activo = COALESCE($5, activo), actualizado_en = now()
         WHERE id = $1 RETURNING id`,
        [id, d.precio_efectivo ?? null, d.precio_tarjeta ?? null, d.stock ? JSON.stringify(d.stock) : null, d.activo ?? null],
      ),
    );
    if (!fila) throw new NotFoundException("Producto no encontrado");
    this.catalogo.invalidar(s.tiendaId);
    return { ok: true };
  }

  /** Paso 1 de la importación: lee el archivo y propone el mapeo de columnas. */
  @SoloAdmin()
  @Post("analizar")
  @UseInterceptors(SUBIDA)
  async analizar(@UploadedFile() archivo: Archivo | undefined) {
    if (!archivo) throw new BadRequestException("Sube un archivo .xlsx o .csv");
    const filas = await leerArchivoCatalogo(archivo.originalname, archivo.buffer);
    if (filas.length === 0) throw new BadRequestException("El archivo no tiene filas con datos");
    const r = resumenFilas(filas);
    return { ...r, campos: CAMPOS_PRODUCTO, vista_previa: vistaPrevia(filas, r.mapeo_sugerido) };
  }

  /** Paso 2: importa con el mapeo elegido. modo=reemplazar desactiva lo que ya no viene en el archivo. */
  @SoloAdmin()
  @Post("importar")
  @UseInterceptors(SUBIDA)
  async importar(@Usuario() s: Sesion, @UploadedFile() archivo: Archivo | undefined, @Body() body: { mapeo?: string; modo?: string }) {
    if (!archivo) throw new BadRequestException("Sube un archivo .xlsx o .csv");
    let mapeo: Mapeo | undefined;
    try {
      mapeo = body.mapeo ? (validar(MapeoSchema, JSON.parse(body.mapeo)) as Mapeo) : undefined;
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException("Mapeo inválido");
    }
    if (mapeo && (!mapeo.sku || !mapeo.nombre || !mapeo.precio_efectivo)) {
      throw new BadRequestException("Indica las columnas de SKU, nombre y precio");
    }
    const filas = await leerArchivoCatalogo(archivo.originalname, archivo.buffer);
    const { productos, errores } = filasAProductos(filas.map((f) => aplicarMapeo(f, mapeo)));
    if (productos.length === 0) throw new BadRequestException({ mensaje: "Ninguna fila válida", detalle: errores.slice(0, 10).map((e) => `Fila ${e.fila}: ${e.error}`) });
    const r = await this.catalogo.guardar(s.tiendaId, productos, "archivo", body.modo === "reemplazar");
    return { ...r, errores: errores.slice(0, 50), total_errores: errores.length };
  }

  // ---------- Conectores ----------

  @Get("conectores")
  async listarConectores(@Usuario() s: Sesion) {
    const filas = await conTienda(s.tiendaId, (db) => db.q<FilaConector>("SELECT * FROM conectores ORDER BY creado_en"));
    return filas.map(({ conexion_cifrada, ...c }) => {
      let conexion = "";
      try {
        const u = new URL(descifrar(conexion_cifrada));
        conexion = `${u.protocol}//${u.username ? `${u.username}:${enmascarar(u.password)}@` : ""}${u.host}${u.pathname}`;
      } catch {}
      return { ...c, conexion };
    });
  }

  /** Prueba la conexión y la consulta sin guardar nada; devuelve columnas y una muestra. */
  @SoloAdmin()
  @Post("conectores/probar")
  async probar(@Body() body: unknown) {
    const d = validar(ConectorSchema, body);
    const filas = await leerOrigen(d.tipo, d.conexion, d.consulta ?? null);
    const r = resumenFilas(filas);
    return { ...r, vista_previa: vistaPrevia(filas, d.mapeo && Object.keys(d.mapeo).length ? (d.mapeo as Mapeo) : r.mapeo_sugerido) };
  }

  @SoloAdmin()
  @Post("conectores")
  async crearConector(@Usuario() s: Sesion, @Body() body: unknown) {
    const d = validar(ConectorSchema, body);
    if (d.tipo !== "csv_url") validarConsulta(d.consulta ?? "");
    const fila = await conTienda(s.tiendaId, async (db) => {
      const ya = await db.uno("SELECT 1 FROM conectores");
      if (ya) throw new ConflictException("La tienda ya tiene un conector. Edítalo o elimínalo primero.");
      return db.uno<{ id: string }>(
        `INSERT INTO conectores (tienda_id, nombre, tipo, conexion_cifrada, consulta, mapeo, intervalo_min)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [s.tiendaId, d.nombre, d.tipo, cifrar(d.conexion), d.consulta ?? null, d.mapeo ?? {}, d.intervalo_min],
      );
    });
    return this.conectores.sincronizar(s.tiendaId, fila!.id).then((r) => ({ id: fila!.id, ...r }));
  }

  @SoloAdmin()
  @Put("conectores/:id")
  async editarConector(@Usuario() s: Sesion, @Param("id") id: string, @Body() body: unknown) {
    const d = validar(ConectorSchema.extend({ conexion: z.string().optional(), activo: z.boolean().default(true) }), body);
    if (d.tipo !== "csv_url") validarConsulta(d.consulta ?? "");
    await conTienda(s.tiendaId, (db) =>
      db.q(
        `UPDATE conectores SET nombre = $2, tipo = $3, conexion_cifrada = COALESCE($4, conexion_cifrada), consulta = $5,
           mapeo = $6, intervalo_min = $7, activo = $8 WHERE id = $1`,
        [id, d.nombre, d.tipo, d.conexion ? cifrar(d.conexion) : null, d.consulta ?? null, d.mapeo ?? {}, d.intervalo_min, d.activo],
      ),
    );
    return { ok: true };
  }

  @SoloAdmin()
  @Post("conectores/:id/sincronizar")
  async sincronizar(@Usuario() s: Sesion, @Param("id") id: string) {
    return this.conectores.sincronizar(s.tiendaId, id);
  }

  @SoloAdmin()
  @Delete("conectores/:id")
  async eliminarConector(@Usuario() s: Sesion, @Param("id") id: string) {
    await conTienda(s.tiendaId, (db) => db.q("DELETE FROM conectores WHERE id = $1", [id]));
    return { ok: true };
  }
}

const ConectorSchema = z.object({
  nombre: z.string().min(2).max(80).default("Base de datos de la tienda"),
  tipo: z.enum(["postgres", "mysql", "csv_url"]),
  conexion: z
    .string()
    .min(8)
    .refine((v) => {
      try {
        return ["postgres:", "postgresql:", "mysql:", "https:", "http:"].includes(new URL(v).protocol);
      } catch {
        return false;
      }
    }, "Debe ser una URL: postgres://usuario:clave@servidor:5432/base, mysql://... o https://..."),
  consulta: z.string().max(5000).optional(),
  mapeo: MapeoSchema.optional(),
  intervalo_min: z.number().int().min(5).max(1440).default(30),
});
