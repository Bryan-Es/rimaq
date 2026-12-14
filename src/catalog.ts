// Carga el catálogo de la tienda desde un CSV o un Excel (.xlsx) y ofrece búsquedas.
// En el SaaS real esto vendrá de la base de datos del cliente o de la importación.
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";

export interface Producto {
  sku: string;
  nombre: string;
  marca: string;
  categoria: string;
  precio_efectivo: number;
  precio_tarjeta: number;
  stock: Record<string, number>; // ciudad -> unidades
  garantia_meses: number;
  especificaciones: Record<string, string>;
  descripcion: string;
}

let productos: Producto[] = [];

/** Normaliza texto para buscar: minúsculas y sin tildes. */
export function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
}

function parseCsv(contenido: string): Record<string, string>[] {
  const filas: string[][] = [];
  let fila: string[] = [];
  let campo = "";
  let enComillas = false;
  for (let i = 0; i < contenido.length; i++) {
    const c = contenido[i];
    if (enComillas) {
      if (c === '"' && contenido[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') {
        enComillas = false;
      } else {
        campo += c;
      }
    } else if (c === '"') {
      enComillas = true;
    } else if (c === ",") {
      fila.push(campo);
      campo = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && contenido[i + 1] === "\n") i++;
      fila.push(campo);
      if (fila.some((v) => v.trim() !== "")) filas.push(fila);
      fila = [];
      campo = "";
    } else {
      campo += c;
    }
  }
  fila.push(campo);
  if (fila.some((v) => v.trim() !== "")) filas.push(fila);

  const [encabezados, ...datos] = filas;
  return datos.map((valores) =>
    Object.fromEntries(encabezados.map((h, i) => [normalizar(h), (valores[i] ?? "").trim()])),
  );
}

async function leerXlsx(ruta: string): Promise<Record<string, string>[]> {
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.readFile(ruta);
  const hoja = libro.worksheets[0];
  const encabezados: string[] = [];
  hoja.getRow(1).eachCell((celda, col) => {
    encabezados[col] = normalizar(String(celda.text));
  });
  const filas: Record<string, string>[] = [];
  hoja.eachRow((row, n) => {
    if (n === 1) return;
    const obj: Record<string, string> = {};
    row.eachCell((celda, col) => {
      if (encabezados[col]) obj[encabezados[col]] = String(celda.text).trim();
    });
    if (Object.keys(obj).length > 0) filas.push(obj);
  });
  return filas;
}

function aNumero(valor: string | undefined): number {
  if (!valor) return 0;
  const n = Number(valor.replace(/[$\s]/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

function aProducto(fila: Record<string, string>): Producto {
  const stock: Record<string, number> = {};
  for (const [clave, valor] of Object.entries(fila)) {
    if (clave.startsWith("stock_")) stock[clave.slice("stock_".length)] = aNumero(valor);
  }
  const especificaciones: Record<string, string> = {};
  for (const par of (fila.especificaciones ?? "").split(";")) {
    const [k, ...v] = par.split("=");
    if (k && v.length) especificaciones[k.trim()] = v.join("=").trim();
  }
  return {
    sku: fila.sku,
    nombre: fila.nombre,
    marca: fila.marca ?? "",
    categoria: normalizar(fila.categoria ?? ""),
    precio_efectivo: aNumero(fila.precio_efectivo),
    precio_tarjeta: aNumero(fila.precio_tarjeta || fila.precio_efectivo),
    stock,
    garantia_meses: aNumero(fila.garantia_meses),
    especificaciones,
    descripcion: fila.descripcion ?? "",
  };
}

export async function cargarCatalogo(ruta: string): Promise<number> {
  const absoluta = path.resolve(ruta);
  const filas = absoluta.toLowerCase().endsWith(".xlsx")
    ? await leerXlsx(absoluta)
    : parseCsv(fs.readFileSync(absoluta, "utf8"));
  productos = filas.filter((f) => f.sku && f.nombre).map(aProducto);
  return productos.length;
}

export function categorias(): string[] {
  return [...new Set(productos.map((p) => p.categoria))];
}

export function ciudades(): string[] {
  return [...new Set(productos.flatMap((p) => Object.keys(p.stock)))];
}

export function obtenerProducto(sku: string): Producto | undefined {
  const buscado = normalizar(sku);
  return productos.find((p) => normalizar(p.sku) === buscado);
}

export interface Filtros {
  texto?: string;
  categoria?: string;
  marca?: string;
  precio_max?: number;
  precio_min?: number;
  solo_con_stock?: boolean;
  ciudad?: string;
  limite?: number;
}

/** Búsqueda simple por palabras clave + filtros. Devuelve los productos más relevantes. */
export function buscarProductos(filtros: Filtros): Producto[] {
  const palabras = normalizar(filtros.texto ?? "")
    .split(/\s+/)
    .filter((p) => p.length > 1);
  const ciudad = filtros.ciudad ? normalizar(filtros.ciudad) : undefined;

  const resultados = productos
    .filter((p) => !filtros.categoria || p.categoria === normalizar(filtros.categoria))
    .filter((p) => !filtros.marca || normalizar(p.marca) === normalizar(filtros.marca))
    .filter((p) => filtros.precio_max === undefined || p.precio_efectivo <= filtros.precio_max)
    .filter((p) => filtros.precio_min === undefined || p.precio_efectivo >= filtros.precio_min)
    .filter((p) => {
      if (!filtros.solo_con_stock) return true;
      if (ciudad) return (p.stock[ciudad] ?? 0) > 0;
      return Object.values(p.stock).some((n) => n > 0);
    })
    .map((p) => {
      const texto = normalizar(
        [p.nombre, p.marca, p.categoria, p.descripcion, ...Object.entries(p.especificaciones).flat()].join(" "),
      );
      const puntaje = palabras.filter((w) => texto.includes(w)).length;
      return { p, puntaje };
    })
    .filter(({ puntaje }) => palabras.length === 0 || puntaje > 0)
    .sort((a, b) => b.puntaje - a.puntaje || a.p.precio_efectivo - b.p.precio_efectivo);

  return resultados.slice(0, filtros.limite ?? 8).map(({ p }) => p);
}
