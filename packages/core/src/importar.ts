// Importación del catálogo: CSV o Excel subido, una URL de CSV (p. ej. Google Sheets publicado)
// o filas que vienen de la base de datos del cliente. Todo termina en filas -> Producto.
import { readSheet } from "read-excel-file/node";
import { normalizar } from "./texto.js";
import type { Producto } from "./tipos.js";

export type Fila = Record<string, string>;

/** Campos de Rimaq que se pueden mapear desde las columnas del cliente. */
export const CAMPOS_PRODUCTO = [
  "sku",
  "nombre",
  "marca",
  "categoria",
  "precio_efectivo",
  "precio_tarjeta",
  "garantia_meses",
  "especificaciones",
  "descripcion",
] as const;
export type CampoProducto = (typeof CAMPOS_PRODUCTO)[number];

/**
 * Mapeo de columnas del cliente a campos de Rimaq. Las columnas de stock por ciudad se indican con
 * claves "stock_<ciudad>" (p. ej. { "stock_quito": "existencia_uio" }).
 */
export type Mapeo = Partial<Record<CampoProducto, string>> & Record<`stock_${string}`, string>;

const clave = (texto: string) => normalizar(texto).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Límite de un catálogo en texto (el panel acepta archivos de hasta 20 MB). */
const MAX_CARACTERES_CSV = 25_000_000;

export function parseCsv(contenido: string): Fila[] {
  if (typeof contenido !== "string") throw new TypeError("El contenido del CSV debe ser texto");
  if (contenido.length > MAX_CARACTERES_CSV) throw new RangeError("El archivo es demasiado grande");
  const texto = contenido.replace(/^﻿/, "");
  // Separador: coma o punto y coma (Excel en español suele exportar con ;)
  const primeraLinea = texto.split(/\r?\n/, 1)[0] ?? "";
  const sep = (primeraLinea.match(/;/g)?.length ?? 0) > (primeraLinea.match(/,/g)?.length ?? 0) ? ";" : ",";

  const filas: string[][] = [];
  let fila: string[] = [];
  let campo = "";
  let enComillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (enComillas) {
      if (c === '"' && texto[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') enComillas = false;
      else campo += c;
    } else if (c === '"') enComillas = true;
    else if (c === sep) {
      fila.push(campo);
      campo = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && texto[i + 1] === "\n") i++;
      fila.push(campo);
      if (fila.some((v) => v.trim() !== "")) filas.push(fila);
      fila = [];
      campo = "";
    } else campo += c;
  }
  fila.push(campo);
  if (fila.some((v) => v.trim() !== "")) filas.push(fila);

  const [encabezados = [], ...datos] = filas;
  return datos.map((valores) => Object.fromEntries(encabezados.map((h, i) => [clave(h), (valores[i] ?? "").trim()])));
}

export async function parseXlsx(buffer: Buffer | ArrayBuffer): Promise<Fila[]> {
  const datos = await readSheet(Buffer.from(buffer as ArrayBuffer));
  const texto = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? "" : String(v)).trim();
  const [cabecera = [], ...resto] = datos;
  const encabezados = cabecera.map((h) => clave(texto(h)));
  const filas: Fila[] = [];
  for (const valores of resto) {
    const obj: Fila = {};
    encabezados.forEach((h, i) => {
      const v = texto(valores[i]);
      if (h && v !== "") obj[h] = v;
    });
    if (Object.keys(obj).length > 0) filas.push(obj);
  }
  return filas;
}

/** Lee un archivo subido según su nombre (.xlsx o .csv). */
export async function leerArchivoCatalogo(nombre: string, contenido: Buffer): Promise<Fila[]> {
  return nombre.toLowerCase().endsWith(".xlsx") ? parseXlsx(contenido) : parseCsv(contenido.toString("utf8"));
}

/** Convierte un valor a número: acepta "$1.299,50", "1299.5", "1,299.50". */
export function aNumero(valor: unknown): number {
  if (typeof valor === "number") return Number.isFinite(valor) ? valor : 0;
  if (valor === null || valor === undefined) return 0;
  let s = String(valor).replace(/[$\s]/g, "");
  if (!s) return 0;
  const coma = s.lastIndexOf(",");
  const punto = s.lastIndexOf(".");
  if (coma > punto) s = s.replace(/\./g, "").replace(",", "."); // 1.299,50
  else s = s.replace(/,/g, ""); // 1,299.50
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

/** Normaliza las claves de una fila (sin tildes, minúsculas, con guion bajo). */
export function normalizarFila(fila: Record<string, unknown>): Fila {
  return Object.fromEntries(
    Object.entries(fila).map(([k, v]) => [clave(k), v === null || v === undefined ? "" : String(v).trim()]),
  );
}

const CAMPO_VALIDO = /^(sku|nombre|marca|categoria|precio_efectivo|precio_tarjeta|descripcion|especificaciones|garantia_meses|stock_[a-z0-9_]{1,40})$/;

/** Aplica un mapeo de columnas. Sin mapeo, se asume que las columnas ya tienen los nombres de Rimaq. */
export function aplicarMapeo(fila: Fila, mapeo: Mapeo | undefined): Fila {
  if (!mapeo || Object.keys(mapeo).length === 0) return fila;
  const resultado = new Map<string, string>();
  for (const [campo, columna] of Object.entries(mapeo)) {
    // Solo campos conocidos de Rimaq o stock_<ciudad>: nunca __proto__ ni otras claves especiales.
    if (columna && CAMPO_VALIDO.test(campo)) resultado.set(campo, fila[clave(columna)] ?? "");
  }
  return Object.fromEntries(resultado);
}

export interface ResultadoConversion {
  productos: Producto[];
  errores: { fila: number; error: string }[];
}

/** Convierte filas (ya mapeadas) en productos válidos y reporta las que no sirven. */
export function filasAProductos(filas: Fila[]): ResultadoConversion {
  const productos: Producto[] = [];
  const errores: ResultadoConversion["errores"] = [];
  const vistos = new Set<string>();
  filas.forEach((fila, i) => {
    const n = i + 2; // fila 1 = encabezados
    const sku = fila.sku?.trim();
    const nombre = fila.nombre?.trim();
    if (!sku) return errores.push({ fila: n, error: "Falta el SKU (código del producto)" });
    if (!nombre) return errores.push({ fila: n, error: `El producto ${sku} no tiene nombre` });
    if (vistos.has(sku.toUpperCase())) return errores.push({ fila: n, error: `SKU repetido: ${sku}` });
    const precioEfectivo = aNumero(fila.precio_efectivo);
    if (precioEfectivo <= 0) return errores.push({ fila: n, error: `El producto ${sku} no tiene precio` });
    vistos.add(sku.toUpperCase());

    const stock: Record<string, number> = {};
    for (const [k, v] of Object.entries(fila)) {
      if (k.startsWith("stock_") && k.length > 6) stock[normalizar(k.slice(6)).replace(/_/g, " ")] = Math.max(0, Math.trunc(aNumero(v)));
    }
    if (Object.keys(stock).length === 0 && fila.stock !== undefined) stock["general"] = Math.max(0, Math.trunc(aNumero(fila.stock)));

    const especificaciones: Record<string, string> = {};
    for (const par of (fila.especificaciones ?? "").split(";")) {
      const [k, ...v] = par.split("=");
      if (k?.trim() && v.length) especificaciones[k.trim()] = v.join("=").trim();
    }
    const precioTarjeta = aNumero(fila.precio_tarjeta);
    productos.push({
      sku,
      nombre,
      marca: fila.marca ?? "",
      categoria: normalizar(fila.categoria ?? ""),
      precio_efectivo: precioEfectivo,
      precio_tarjeta: precioTarjeta > 0 ? precioTarjeta : precioEfectivo,
      stock,
      garantia_meses: Math.trunc(aNumero(fila.garantia_meses)),
      especificaciones,
      descripcion: fila.descripcion ?? "",
    });
  });
  return { productos, errores };
}

const SUGERENCIAS: Record<CampoProducto, string[]> = {
  sku: ["sku", "codigo", "cod", "codigo_producto", "referencia", "ref", "id_producto", "item_code"],
  nombre: ["nombre", "producto", "nombre_producto", "articulo", "item", "titulo"],
  marca: ["marca", "fabricante", "brand"],
  categoria: ["categoria", "linea", "familia", "tipo", "grupo", "seccion"],
  precio_efectivo: ["precio_efectivo", "precio_contado", "precio", "pvp", "precio_venta", "precio_publico", "valor"],
  precio_tarjeta: ["precio_tarjeta", "precio_credito", "pvp_tarjeta", "precio_tc"],
  garantia_meses: ["garantia_meses", "garantia"],
  especificaciones: ["especificaciones", "caracteristicas", "specs", "ficha"],
  descripcion: ["descripcion", "detalle", "descripcion_larga", "observaciones"],
};

/** Propone qué columna del cliente corresponde a cada campo de Rimaq. */
export function sugerirMapeo(columnas: string[]): Mapeo {
  const cols = columnas.map(clave);
  const mapeo: Record<string, string> = {};
  const usadas = new Set<string>();
  for (const campo of CAMPOS_PRODUCTO) {
    const c = SUGERENCIAS[campo].find((s) => cols.includes(s) && !usadas.has(s));
    if (c) {
      mapeo[campo] = c;
      usadas.add(c);
    }
  }
  // Muchos sistemas solo tienen "descripcion" como nombre del producto.
  if (!mapeo.nombre && mapeo.descripcion) {
    mapeo.nombre = mapeo.descripcion;
    delete mapeo.descripcion;
  }
  for (const c of cols) {
    const m = c.match(/^(?:stock|existencia|existencias|inventario|cantidad)_(.+)$/);
    if (m) mapeo[`stock_${m[1]}`] = c;
  }
  if (!Object.keys(mapeo).some((k) => k.startsWith("stock_"))) {
    const general = ["stock", "existencia", "existencias", "inventario", "cantidad", "disponible"].find((s) => cols.includes(s));
    if (general) mapeo.stock_general = general;
  }
  return mapeo as Mapeo;
}
