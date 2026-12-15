// Conector a la base de datos del cliente (PostgreSQL o MySQL) o a una URL de CSV (Google Sheets
// publicado, exportación de su ERP). Solo lee: la consulta corre en una transacción de solo lectura,
// con tiempo límite y un tope de filas.
import dns from "node:dns/promises";
import net from "node:net";
import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import pg from "pg";
import mysql from "mysql2/promise";
import {
  aplicarMapeo,
  descifrar,
  filasAProductos,
  normalizarFila,
  parseCsv,
  type Fila,
  type Mapeo,
} from "@rimaq/core";
import { conTienda, type FilaConector } from "@rimaq/db";
import { CatalogoService } from "./catalogo.service.js";
import { Eventos } from "../comun/eventos.js";

const MAX_FILAS = 20_000;
const TIEMPO_LIMITE_MS = 20_000;
const MAX_BYTES_CSV = 20 * 1024 * 1024;

export type TipoConector = FilaConector["tipo"];

/** Solo una sentencia SELECT (o WITH ... SELECT), sin punto y coma intermedio. */
export function validarConsulta(consulta: string): string {
  const limpia = consulta.trim().replace(/;\s*$/, "");
  if (!/^(select|with)\s/i.test(limpia)) throw new BadRequestException("La consulta debe empezar con SELECT");
  if (limpia.includes(";")) throw new BadRequestException("Solo se permite una consulta, sin punto y coma");
  return limpia;
}

function esIpPrivada(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  const v6 = ip.toLowerCase();
  return v6 === "::1" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80") || v6.startsWith("::ffff:127.");
}

/**
 * Evita que un conector apunte a la red interna de Rimaq (nuestra base, Redis, etc.).
 * Para probar en local con una base propia: CONECTORES_PERMITIR_RED_LOCAL=true.
 */
async function verificarHost(host: string): Promise<void> {
  if (process.env.CONECTORES_PERMITIR_RED_LOCAL === "true") return;
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((r) => r.address);
  if (ips.length === 0) throw new BadRequestException(`No se encontró el servidor ${host}`);
  if (ips.some(esIpPrivada)) throw new BadRequestException("No se permite conectar a direcciones de red privada o locales");
}

// Nota de seguridad (CodeQL "consulta construida con datos del usuario"): es a propósito. El administrador
// de la tienda escribe la consulta para SU propia base de datos, con SUS credenciales; nunca corre contra la
// base de Rimaq. Defensas: solo una sentencia SELECT/WITH, transacción de solo lectura, tiempo límite, tope de
// filas y bloqueo de hosts privados o locales (verificarHost).
async function leerPostgres(url: string, consulta: string): Promise<Fila[]> {
  await verificarHost(new URL(url).hostname);
  const cliente = new pg.Client({ connectionString: url, statement_timeout: TIEMPO_LIMITE_MS, connectionTimeoutMillis: 10_000 });
  await cliente.connect();
  try {
    await cliente.query("BEGIN READ ONLY");
    const r = await cliente.query(`SELECT * FROM (${consulta}) AS rimaq_origen LIMIT ${MAX_FILAS + 1}`);
    await cliente.query("ROLLBACK");
    if (r.rows.length > MAX_FILAS) throw new BadRequestException(`La consulta devuelve más de ${MAX_FILAS} filas`);
    return r.rows.map((f) => normalizarFila(f));
  } finally {
    await cliente.end().catch(() => {});
  }
}

async function leerMysql(url: string, consulta: string): Promise<Fila[]> {
  await verificarHost(new URL(url).hostname);
  const conexion = await mysql.createConnection({ uri: url, connectTimeout: 10_000 });
  try {
    await conexion.query("SET SESSION TRANSACTION READ ONLY");
    await conexion.query("START TRANSACTION");
    const [filas] = await conexion.query({
      sql: `SELECT * FROM (${consulta}) AS rimaq_origen LIMIT ${MAX_FILAS + 1}`,
      timeout: TIEMPO_LIMITE_MS,
    });
    await conexion.query("ROLLBACK");
    const lista = filas as Record<string, unknown>[];
    if (lista.length > MAX_FILAS) throw new BadRequestException(`La consulta devuelve más de ${MAX_FILAS} filas`);
    return lista.map((f) => normalizarFila(f));
  } finally {
    await conexion.end().catch(() => {});
  }
}

const MAX_REDIRECCIONES = 5;

async function verificarUrlPublica(u: URL): Promise<void> {
  if (u.protocol !== "https:" && process.env.CONECTORES_PERMITIR_RED_LOCAL !== "true") {
    throw new BadRequestException("La URL debe empezar con https://");
  }
  if (u.username || u.password) throw new BadRequestException("La URL no debe llevar usuario ni contraseña");
  await verificarHost(u.hostname);
}

/**
 * Descarga siguiendo redirecciones a mano: cada salto (Google Sheets redirige a googleusercontent.com)
 * se vuelve a verificar, para que una redirección no lleve a la red interna.
 */
async function descargar(inicial: URL): Promise<Response> {
  const limite = AbortSignal.timeout(TIEMPO_LIMITE_MS);
  let actual = inicial;
  for (let salto = 0; salto <= MAX_REDIRECCIONES; salto++) {
    await verificarUrlPublica(actual);
    const res = await fetch(actual, { signal: limite, redirect: "manual" });
    const destino = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !destino) return res;
    await res.body?.cancel();
    actual = new URL(destino, actual);
  }
  throw new BadRequestException("La URL redirige demasiadas veces");
}

async function leerCsvUrl(url: string): Promise<Fila[]> {
  const res = await descargar(new URL(url));
  if (!res.ok) throw new BadRequestException(`La URL respondió ${res.status}`);
  const largo = Number(res.headers.get("content-length") ?? 0);
  if (largo > MAX_BYTES_CSV) throw new BadRequestException("El archivo es demasiado grande (máximo 20 MB)");
  const texto = await res.text();
  if (texto.length > MAX_BYTES_CSV) throw new BadRequestException("El archivo es demasiado grande (máximo 20 MB)");
  if (/^\s*<!doctype html|^\s*<html/i.test(texto)) {
    throw new BadRequestException("La URL devuelve una página web, no un CSV. En Google Sheets usa Archivo > Compartir > Publicar en la Web > CSV.");
  }
  return parseCsv(texto);
}

export async function leerOrigen(tipo: TipoConector, conexion: string, consulta: string | null): Promise<Fila[]> {
  try {
    if (tipo === "csv_url") return await leerCsvUrl(conexion);
    const q = validarConsulta(consulta ?? "");
    return tipo === "postgres" ? await leerPostgres(conexion, q) : await leerMysql(conexion, q);
  } catch (e) {
    if (e instanceof BadRequestException) throw e;
    throw new BadRequestException(`No se pudo leer el origen: ${(e as Error).message}`);
  }
}

@Injectable()
export class ConectoresService {
  constructor(
    @Inject(CatalogoService) private readonly catalogo: CatalogoService,
    @Inject(Eventos) private readonly eventos: Eventos,
  ) {}

  /** Lee el origen, convierte con el mapeo y guarda. Registra el resultado en el conector. */
  async sincronizar(tiendaId: string, conectorId: string) {
    const c = await conTienda(tiendaId, (db) => db.uno<FilaConector>("SELECT * FROM conectores WHERE id = $1", [conectorId]));
    if (!c) throw new BadRequestException("Conector no encontrado");
    try {
      const filas = await leerOrigen(c.tipo, descifrar(c.conexion_cifrada), c.consulta);
      const { productos, errores } = filasAProductos(filas.map((f) => aplicarMapeo(f, c.mapeo as Mapeo)));
      if (productos.length === 0) throw new Error(`Ninguna fila válida. ${errores.slice(0, 3).map((e) => e.error).join("; ")}`);
      const r = await this.catalogo.guardar(tiendaId, productos, "conector", true);
      const estado = `${r.guardados} productos actualizados${r.desactivados ? `, ${r.desactivados} desactivados` : ""}${errores.length ? `, ${errores.length} filas con errores` : ""}`;
      await conTienda(tiendaId, (db) =>
        db.q("UPDATE conectores SET ultimo_sync = now(), ultimo_estado = $2, ultimo_error = NULL WHERE id = $1", [conectorId, estado]),
      );
      return { ok: true, estado, errores: errores.slice(0, 20) };
    } catch (e) {
      const mensaje = e instanceof BadRequestException ? String((e.getResponse() as { message?: string }).message ?? e.message) : (e as Error).message;
      await conTienda(tiendaId, (db) =>
        db.q("UPDATE conectores SET ultimo_sync = now(), ultimo_estado = 'error', ultimo_error = $2 WHERE id = $1", [conectorId, mensaje]),
      );
      this.eventos.emitir(tiendaId, "catalogo", { error: mensaje });
      return { ok: false, estado: "error", error: mensaje };
    }
  }
}
