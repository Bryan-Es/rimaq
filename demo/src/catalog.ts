// Carga el catálogo de la tienda desde un CSV o un Excel (.xlsx) y ofrece búsquedas.
// En el SaaS real esto vendrá de la base de datos del cliente o de la importación.
import fs from "node:fs";
import path from "node:path";
import { readSheet } from "read-excel-file/node";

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
  const datos = await readSheet(ruta);
  const texto = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? "" : String(v)).trim();
  const [cabecera = [], ...resto] = datos;
  const encabezados = cabecera.map((h) => normalizar(texto(h)));
  const filas: Record<string, string>[] = [];
  for (const valores of resto) {
    const obj: Record<string, string> = {};
    encabezados.forEach((h, i) => {
      const v = texto(valores[i]);
      if (h && v !== "") obj[h] = v;
    });
    if (Object.keys(obj).length > 0) filas.push(obj);
  }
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

// ---------- Sinónimos ----------
// Cada tienda puede tener su propio archivo (SYNONYMS_FILE). Así "tipo c", "usb-c" y "type c"
// se buscan como la misma cosa, igual que "celular" y "teléfono" o "cables" y "cable".

interface ArchivoSinonimos {
  frases?: Record<string, string[]>;
  palabras?: string[][];
}

let frases: { frase: string; canonica: string }[] = [];
const palabraCanonica = new Map<string, string>();
let sinonimosCargados = false;

/** Quita tildes, pasa a minúsculas y deja solo letras, números y puntos decimales. */
function limpiar(texto: string): string {
  return normalizar(texto)
    .replace(/[^a-z0-9.]+/g, " ")
    .replace(/(^|\s)\.|\.(\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Plural a singular, simple: "cables" -> "cable", "cargadores" -> "cargador". */
function singular(palabra: string): string {
  if (palabra.length <= 3 || /\d/.test(palabra)) return palabra;
  if (/[rlndz]es$/.test(palabra)) return palabra.slice(0, -2);
  if (palabra.endsWith("s") && !palabra.endsWith("ss")) return palabra.slice(0, -1);
  return palabra;
}

export function cargarSinonimos(ruta = process.env.SYNONYMS_FILE ?? "data/sinonimos.json"): number {
  sinonimosCargados = true;
  frases = [];
  palabraCanonica.clear();
  const absoluta = path.resolve(ruta);
  if (!fs.existsSync(absoluta)) return 0;
  const datos = JSON.parse(fs.readFileSync(absoluta, "utf8")) as ArchivoSinonimos;
  for (const [canonica, variantes] of Object.entries(datos.frases ?? {})) {
    for (const v of variantes) frases.push({ frase: limpiar(v), canonica: limpiar(canonica) });
  }
  // Las frases más largas primero, para que "usb tipo c" gane sobre "tipo c".
  frases.sort((a, b) => b.frase.length - a.frase.length);
  for (const grupo of datos.palabras ?? []) {
    const canonica = singular(limpiar(grupo[0]));
    for (const p of grupo) palabraCanonica.set(singular(limpiar(p)), canonica);
  }
  return frases.length + palabraCanonica.size;
}

/** Convierte un texto en términos de búsqueda canónicos (sin tildes, en singular y con sinónimos unificados). */
export function terminos(texto: string): string[] {
  if (!sinonimosCargados) cargarSinonimos();
  let t = ` ${limpiar(texto)} `;
  for (const { frase, canonica } of frases) {
    // Dos pasadas por si hay apariciones seguidas que comparten el espacio.
    t = t.split(` ${frase} `).join(` ${canonica} `).split(` ${frase} `).join(` ${canonica} `);
  }
  return t
    .split(" ")
    .filter((w) => w.length > 1 || /\d/.test(w))
    .map((w) => {
      const s = singular(w);
      return palabraCanonica.get(s) ?? palabraCanonica.get(w) ?? s;
    });
}

function terminosDeProducto(p: Producto): string[] {
  return terminos(
    [p.nombre, p.marca, p.categoria, p.descripcion, ...Object.entries(p.especificaciones).flat()].join(" "),
  );
}

/** Términos que nombran un tipo de producto (cable, cargador, celular...), no una característica. */
function esTipoDeProducto(termino: string): boolean {
  return [...palabraCanonica.values()].includes(termino) || categorias().some((c) => singular(limpiar(c)) === termino);
}

export interface ResultadoBusqueda {
  productos: Producto[];
  /** Tipos de producto que pidió el cliente (p. ej. ["cable"]). */
  tiposPedidos: string[];
  /** false si ningún resultado es del tipo pedido: solo coinciden en características (p. ej. el conector). */
  hayDelTipoPedido: boolean;
}

/**
 * Búsqueda con sinónimos + filtros. Si el cliente nombra un tipo de producto ("cable") y hay productos
 * de ese tipo, solo devuelve esos; así un "cable USB-C" no trae un disco solo porque también es USB-C.
 */
export function buscarProductosDetalle(filtros: Filtros): ResultadoBusqueda {
  const encontrados = buscarProductos(filtros, Number.MAX_SAFE_INTEGER);
  const tiposPedidos = [...new Set(terminos(filtros.texto ?? ""))].filter(esTipoDeProducto);
  if (tiposPedidos.length === 0) {
    return { productos: encontrados.slice(0, filtros.limite ?? 8), tiposPedidos, hayDelTipoPedido: true };
  }
  const delTipo = encontrados.filter((p) => {
    const t = new Set(terminosDeProducto(p));
    return tiposPedidos.some((tipo) => t.has(tipo));
  });
  return delTipo.length > 0
    ? { productos: delTipo.slice(0, filtros.limite ?? 8), tiposPedidos, hayDelTipoPedido: true }
    : { productos: encontrados.slice(0, filtros.limite ?? 8), tiposPedidos, hayDelTipoPedido: false };
}

/** Búsqueda por palabras clave (con sinónimos) + filtros. Devuelve los productos más relevantes. */
export function buscarProductos(filtros: Filtros, limite = filtros.limite ?? 8): Producto[] {
  const palabras = [...new Set(terminos(filtros.texto ?? ""))];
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
      const delProducto = terminosDeProducto(p);
      const conjunto = new Set(delProducto);
      const unido = ` ${delProducto.join(" ")} `;
      // Coincidencia exacta del término, o parcial para palabras largas (p. ej. "16gb" dentro de "ram 16gb").
      const puntaje = palabras.filter((w) => conjunto.has(w) || (w.length >= 4 && unido.includes(w))).length;
      return { p, puntaje };
    })
    .filter(({ puntaje }) => palabras.length === 0 || puntaje > 0)
    .sort((a, b) => b.puntaje - a.puntaje || a.p.precio_efectivo - b.p.precio_efectivo);

  return resultados.slice(0, limite).map(({ p }) => p);
}
