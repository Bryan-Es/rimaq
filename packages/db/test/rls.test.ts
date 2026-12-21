// Pruebas de integración del aislamiento por tienda (Row Level Security).
// Necesitan la base levantada, migrada y con la semilla: npm run servicios, db:migrar, db:semilla.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { cerrar, conTienda, sistema } from "../src/index.js";

const admin = new pg.Pool({ connectionString: process.env.DATABASE_ADMIN_URL });
let tiendaA: string;
let tiendaB: string;

before(async () => {
  const demo = await admin.query<{ id: string }>("SELECT id FROM tiendas WHERE slug = 'tecnomundo'");
  assert.ok(demo.rows[0], "Falta la tienda demo: corre npm run db:semilla");
  tiendaA = demo.rows[0].id;
  const otra = await admin.query<{ id: string }>(
    "INSERT INTO tiendas (nombre, slug) VALUES ('Tienda de prueba RLS', $1) RETURNING id",
    [`prueba-rls-${randomUUID().slice(0, 8)}`],
  );
  tiendaB = otra.rows[0]!.id;
});

after(async () => {
  if (tiendaB) await admin.query("DELETE FROM tiendas WHERE id = $1", [tiendaB]);
  await admin.end();
  await cerrar();
});

test("sin tienda fijada no se ve ningún producto", async () => {
  const filas = await sistema.q("SELECT id FROM productos");
  assert.equal(filas.length, 0);
});

test("cada tienda solo ve sus productos", async () => {
  const propios = await conTienda(tiendaA, (db) => db.q("SELECT id FROM productos"));
  assert.ok(propios.length > 0);
  const ajenos = await conTienda(tiendaB, (db) => db.q("SELECT id FROM productos"));
  assert.equal(ajenos.length, 0);
});

test("una tienda no puede insertar datos a nombre de otra", async () => {
  await assert.rejects(
    conTienda(tiendaB, (db) =>
      db.q("INSERT INTO productos (tienda_id, sku, nombre, precio_efectivo, precio_tarjeta) VALUES ($1, 'X1', 'Intruso', 1, 1)", [tiendaA]),
    ),
    /row-level security/,
  );
});

test("una tienda no puede modificar datos de otra", async () => {
  const cambiadas = await conTienda(tiendaB, (db) => db.q("UPDATE productos SET precio_efectivo = 0 WHERE tienda_id = $1 RETURNING id", [tiendaA]));
  assert.equal(cambiadas.length, 0);
});

test("el rol de la aplicación no salta RLS", async () => {
  const rol = await sistema.uno<{ rolbypassrls: boolean; rolsuper: boolean }>(
    "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user",
  );
  assert.equal(rol?.rolbypassrls, false);
  assert.equal(rol?.rolsuper, false);
});
