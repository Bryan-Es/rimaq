import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  Buscador,
  ConfigTiendaSchema,
  aNumero,
  calcularDiferido,
  cifrar,
  costoDeEnvio,
  descifrar,
  filasAProductos,
  formaPagoNoDisponible,
  aplicarMapeo,
  generarNumeroPedido,
  parseCsv,
  parseXlsx,
  sugerirMapeo,
  type Producto,
} from "../src/index.js";

const prod = (sku: string, nombre: string, categoria: string, precio: number, extra: Partial<Producto> = {}): Producto => ({
  sku,
  nombre,
  marca: "",
  categoria,
  precio_efectivo: precio,
  precio_tarjeta: precio * 1.08,
  stock: { quito: 2, guayaquil: 0 },
  garantia_meses: 12,
  especificaciones: {},
  descripcion: "",
  ...extra,
});

const buscador = new Buscador(
  [
    prod("ACC-007", "Cargador Samsung 25W USB-C", "accesorio", 19),
    prod("ACC-005", "Disco SSD externo 1TB", "accesorio", 95, { especificaciones: { conexion: "USB-C 3.2" } }),
    prod("CEL-001", "Samsung Galaxy A55", "celular", 429),
  ],
  {
    frases: { usbc: ["tipo c", "type c", "usb c"] },
    palabras: [["celular", "telefono", "movil"], ["cargador", "adaptador"], ["cable"], ["disco", "ssd"]],
  },
);

test("los sinónimos encuentran el cargador tipo c", () => {
  assert.equal(buscador.buscar({ texto: "adaptador tipo c" })[0]?.sku, "ACC-007");
  assert.equal(buscador.buscar({ texto: "telefonos samsung" })[0]?.sku, "CEL-001");
});

test("un cable que no existe no trae un disco", () => {
  const r = buscador.buscarDetalle({ texto: "cable tipo c" });
  assert.equal(r.hayDelTipoPedido, false);
  assert.deepEqual(r.tiposPedidos, ["cable"]);
});

const config = ConfigTiendaSchema.parse({
  sucursales: [{ ciudad: "Quito", direccion: "Av. Amazonas" }],
  envios: {
    tarifas: [
      { zona: "Urbano", costo: 3.5, lugares: ["quito"] },
      { zona: "Periferia", costo: 5, lugares: ["cumbaya", "via a la costa"] },
      { zona: "Galápagos", costo: 25, lugares: ["galapagos", "puerto ayora"] },
      { zona: "Resto", costo: 9, por_defecto: true },
    ],
    envio_gratis_desde: 300,
    envio_gratis_excepto_zonas: ["Galápagos"],
  },
  formas_de_pago: { diferido: { activo: true, sin_intereses_meses: [3, 6], con_intereses_meses: [12] } },
});

test("el envío lo calcula el código", () => {
  assert.equal(costoDeEnvio(config, "Cumbayá", 100)?.costo, 5);
  assert.equal(costoDeEnvio(config, "Quito", 400)?.costo, 0);
  assert.equal(costoDeEnvio(config, "Puerto Ayora, Galápagos", 1299)?.costo, 25);
  const otavalo = costoDeEnvio(config, "Otavalo", 50);
  assert.equal(otavalo?.costo, 9);
  assert.equal(otavalo?.zona_reconocida, false);
});

test("efectivo solo al retirar", () => {
  assert.ok(formaPagoNoDisponible(config, "efectivo", "envio"));
  assert.equal(formaPagoNoDisponible(config, "efectivo", "retiro"), undefined);
});

test("diferido", () => {
  assert.deepEqual(calcularDiferido(config, 600, 6), { meses: 6, cuota_mensual: 100, total: 600, intereses: "sin intereses" });
  assert.ok("error" in calcularDiferido(config, 600, 9));
});

test("importación de CSV con punto y coma y precios en formato local", () => {
  const filas = parseCsv("SKU;Nombre;Precio Efectivo;Stock Quito\nA1;Mouse;$1.299,50;4\n;Sin sku;3;1\n");
  const { productos, errores } = filasAProductos(filas);
  assert.equal(productos[0]?.precio_efectivo, 1299.5);
  assert.deepEqual(productos[0]?.stock, { quito: 4 });
  assert.equal(errores.length, 1);
  assert.equal(aNumero("1,299.50"), 1299.5);
});

test("cifrado ida y vuelta", () => {
  process.env.RIMAQ_CLAVE_CIFRADO = "a".repeat(64);
  const c = cifrar("postgres://u:p@host/db");
  assert.notEqual(c, "postgres://u:p@host/db");
  assert.equal(descifrar(c), "postgres://u:p@host/db");
});

test("importación de Excel (.xlsx)", async () => {
  const filas = await parseXlsx(readFileSync(new URL("./fixtures/catalogo.xlsx", import.meta.url)));
  assert.equal(filas.length, 3);
  const { productos, errores } = filasAProductos(filas);
  assert.equal(productos.length, 2);
  assert.equal(errores.length, 1);
  assert.equal(productos[0]?.precio_efectivo, 14.5);
  assert.deepEqual(productos[0]?.stock, { quito: 4 });
  assert.equal(productos[1]?.stock.quito, 0);
});

test("el mapeo ignora campos desconocidos y no toca el prototipo", () => {
  const fila = { codigo: "A1", nombre_largo: "Cable", existencia: "3" };
  const mapeo = JSON.parse('{"sku":"codigo","nombre":"nombre_largo","stock_quito":"existencia","__proto__":"codigo","otro":"codigo"}');
  const r = aplicarMapeo(fila, mapeo);
  assert.equal(r.sku, "A1");
  assert.equal(r.nombre, "Cable");
  assert.equal(r.stock_quito, "3");
  assert.equal(Object.hasOwn(r, "otro"), false);
  assert.equal(({} as Record<string, unknown>).sku, undefined);
});

test("número de pedido con prefijo y 6 caracteres sin ambigüedad", () => {
  assert.match(generarNumeroPedido("TM"), /^TM-[A-HJ-NP-Z2-9]{6}$/);
});

test("sugerir mapeo usa la descripción como nombre si no hay otra columna", () => {
  const m = sugerirMapeo(["codigo", "descripcion", "precio_contado", "precio_credito", "existencias", "familia"]);
  assert.equal(m.sku, "codigo");
  assert.equal(m.nombre, "descripcion");
  assert.equal(m.descripcion, undefined);
  assert.equal(m.precio_efectivo, "precio_contado");
  assert.equal(m.precio_tarjeta, "precio_credito");
  assert.equal(m.categoria, "familia");
  assert.equal(m.stock_general, "existencias");
});
