// Aplica las migraciones SQL pendientes (carpeta migraciones/) con el usuario administrador,
// y crea el rol rimaq_app con el que se conecta la aplicación (sujeto a RLS).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { cargarEnv } from "./env.js";

cargarEnv();

const adminUrl = process.env.DATABASE_ADMIN_URL;
const appUrl = process.env.DATABASE_URL;
if (!adminUrl || !appUrl) {
  console.error("Faltan DATABASE_ADMIN_URL o DATABASE_URL en .env");
  process.exit(1);
}

const app = new URL(appUrl);
const rolApp = decodeURIComponent(app.username);
const claveApp = decodeURIComponent(app.password);
if (!/^[a-z_][a-z0-9_]*$/.test(rolApp)) throw new Error("Nombre de rol inválido en DATABASE_URL");

const carpeta = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migraciones");
const cliente = new pg.Client({ connectionString: adminUrl });
await cliente.connect();

try {
  await cliente.query(`CREATE TABLE IF NOT EXISTS _migraciones (nombre text PRIMARY KEY, aplicada_en timestamptz DEFAULT now())`);
  const hechas = new Set((await cliente.query("SELECT nombre FROM _migraciones")).rows.map((r) => r.nombre as string));
  const archivos = fs.readdirSync(carpeta).filter((f) => f.endsWith(".sql")).sort();

  for (const archivo of archivos) {
    if (hechas.has(archivo)) continue;
    console.log(`Aplicando ${archivo}...`);
    await cliente.query("BEGIN");
    try {
      await cliente.query(fs.readFileSync(path.join(carpeta, archivo), "utf8"));
      await cliente.query("INSERT INTO _migraciones (nombre) VALUES ($1)", [archivo]);
      await cliente.query("COMMIT");
    } catch (e) {
      await cliente.query("ROLLBACK");
      throw new Error(`Falló ${archivo}: ${(e as Error).message}`);
    }
  }

  // Rol de la aplicación: sin superusuario, sin BYPASSRLS y sin ser dueño de las tablas.
  const existe = (await cliente.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [rolApp])).rowCount;
  const clave = cliente.escapeLiteral(claveApp);
  await cliente.query(
    existe
      ? `ALTER ROLE ${rolApp} WITH LOGIN PASSWORD ${clave} NOSUPERUSER NOBYPASSRLS`
      : `CREATE ROLE ${rolApp} WITH LOGIN PASSWORD ${clave} NOSUPERUSER NOBYPASSRLS`,
  );
  await cliente.query(`GRANT USAGE ON SCHEMA public TO ${rolApp}`);
  await cliente.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${rolApp}`);
  await cliente.query(`REVOKE ALL ON _migraciones FROM ${rolApp}`);
  await cliente.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${rolApp}`);
  console.log("Base de datos al día.");
} finally {
  await cliente.end();
}
