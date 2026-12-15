// Acceso a PostgreSQL con aislamiento por tienda (Row Level Security).
//
// - conTienda(tiendaId, fn): abre una transacción, fija app.tienda_id y ejecuta fn. Toda consulta
//   de datos de una tienda debe pasar por aquí; sin esa variable, RLS no devuelve filas.
// - sistema: consultas que no pertenecen a una tienda (funciones SECURITY DEFINER de login,
//   webhook y planificador). También corre con el rol rimaq_app, sin permisos extra.
import pg from "pg";
import { cargarEnv } from "./env.js";

cargarEnv();

// numeric -> number (los montos del MVP caben de sobra en un double)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));

let pool: pg.Pool | undefined;

function obtenerPool(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("Falta DATABASE_URL en .env");
    pool = new pg.Pool({ connectionString: url, max: 10 });
    pool.on("error", (e) => console.error("Error en el pool de PostgreSQL:", e.message));
  }
  return pool;
}

export type Cliente = pg.PoolClient;

export interface Consultor {
  /** Ejecuta una consulta y devuelve las filas. */
  q<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Ejecuta una consulta y devuelve la primera fila (o undefined). */
  uno<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
}

function consultor(c: pg.PoolClient | pg.Pool): Consultor {
  return {
    async q<T>(sql: string, params?: unknown[]) {
      const r = await c.query(sql, params as unknown[]);
      return r.rows as T[];
    },
    async uno<T>(sql: string, params?: unknown[]) {
      const r = await c.query(sql, params as unknown[]);
      return r.rows[0] as T | undefined;
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ejecuta fn dentro de una transacción limitada a una tienda. */
export async function conTienda<T>(tiendaId: string, fn: (db: Consultor) => Promise<T>): Promise<T> {
  if (!UUID.test(tiendaId)) throw new Error("tiendaId inválido");
  const cliente = await obtenerPool().connect();
  try {
    await cliente.query("BEGIN");
    await cliente.query("SELECT set_config('app.tienda_id', $1, true)", [tiendaId]);
    const resultado = await fn(consultor(cliente));
    await cliente.query("COMMIT");
    return resultado;
  } catch (e) {
    await cliente.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    cliente.release();
  }
}

/** Consultas sin tienda activa: solo pueden usar las funciones SECURITY DEFINER. */
export const sistema: Consultor = {
  q: (sql, params) => consultor(obtenerPool()).q(sql, params),
  uno: (sql, params) => consultor(obtenerPool()).uno(sql, params),
};

export async function cerrar(): Promise<void> {
  await pool?.end();
  pool = undefined;
}

export { cargarEnv, raizDelRepo } from "./env.js";
export * from "./tipos.js";
export * from "./productos.js";
