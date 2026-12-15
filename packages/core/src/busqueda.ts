// Búsqueda de productos con sinónimos, por tienda. Cada tienda tiene su propio Buscador,
// construido con sus productos y sus sinónimos.
import { limpiar, normalizar, singular } from "./texto.js";
import type { Producto, Sinonimos } from "./tipos.js";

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

export interface ResultadoBusqueda {
  productos: Producto[];
  /** Tipos de producto que pidió el cliente (p. ej. ["cable"]). */
  tiposPedidos: string[];
  /** false si ningún resultado es del tipo pedido: solo coinciden en características (p. ej. el conector). */
  hayDelTipoPedido: boolean;
}

export class Buscador {
  private readonly frases: { frase: string; canonica: string }[] = [];
  private readonly palabraCanonica = new Map<string, string>();
  private readonly terminosPorSku = new Map<string, string[]>();
  private readonly tipos: Set<string>;

  constructor(
    readonly productos: Producto[],
    sinonimos: Sinonimos = {},
  ) {
    for (const [canonica, variantes] of Object.entries(sinonimos.frases ?? {})) {
      for (const v of variantes) this.frases.push({ frase: limpiar(v), canonica: limpiar(canonica) });
    }
    // Las frases más largas primero, para que "usb tipo c" gane sobre "tipo c".
    this.frases.sort((a, b) => b.frase.length - a.frase.length);
    for (const grupo of sinonimos.palabras ?? []) {
      if (grupo.length === 0) continue;
      const canonica = singular(limpiar(grupo[0]));
      for (const p of grupo) this.palabraCanonica.set(singular(limpiar(p)), canonica);
    }
    this.tipos = new Set([
      ...this.palabraCanonica.values(),
      ...this.categorias().map((c) => singular(limpiar(c))),
    ]);
  }

  categorias(): string[] {
    return [...new Set(this.productos.map((p) => p.categoria).filter(Boolean))];
  }

  ciudades(): string[] {
    return [...new Set(this.productos.flatMap((p) => Object.keys(p.stock)))];
  }

  obtener(sku: string): Producto | undefined {
    const buscado = normalizar(sku);
    return this.productos.find((p) => normalizar(p.sku) === buscado);
  }

  /** Convierte un texto en términos canónicos (sin tildes, en singular y con sinónimos unificados). */
  terminos(texto: string): string[] {
    let t = ` ${limpiar(texto)} `;
    for (const { frase, canonica } of this.frases) {
      // Dos pasadas por si hay apariciones seguidas que comparten el espacio.
      t = t.split(` ${frase} `).join(` ${canonica} `).split(` ${frase} `).join(` ${canonica} `);
    }
    return t
      .split(" ")
      .filter((w) => w.length > 1 || /\d/.test(w))
      .map((w) => {
        const s = singular(w);
        return this.palabraCanonica.get(s) ?? this.palabraCanonica.get(w) ?? s;
      });
  }

  private terminosDe(p: Producto): string[] {
    let t = this.terminosPorSku.get(p.sku);
    if (!t) {
      t = this.terminos(
        [p.nombre, p.marca, p.categoria, p.descripcion, ...Object.entries(p.especificaciones).flat()].join(" "),
      );
      this.terminosPorSku.set(p.sku, t);
    }
    return t;
  }

  /** Búsqueda por palabras clave (con sinónimos) + filtros. Devuelve los más relevantes primero. */
  buscar(filtros: Filtros, limite = filtros.limite ?? 8): Producto[] {
    const palabras = [...new Set(this.terminos(filtros.texto ?? ""))];
    const ciudad = filtros.ciudad ? normalizar(filtros.ciudad) : undefined;

    return this.productos
      .filter((p) => !filtros.categoria || normalizar(p.categoria) === normalizar(filtros.categoria))
      .filter((p) => !filtros.marca || normalizar(p.marca) === normalizar(filtros.marca))
      .filter((p) => filtros.precio_max === undefined || p.precio_efectivo <= filtros.precio_max)
      .filter((p) => filtros.precio_min === undefined || p.precio_efectivo >= filtros.precio_min)
      .filter((p) => {
        if (!filtros.solo_con_stock) return true;
        if (ciudad) return (p.stock[ciudad] ?? 0) > 0;
        return Object.values(p.stock).some((n) => n > 0);
      })
      .map((p) => {
        const delProducto = this.terminosDe(p);
        const conjunto = new Set(delProducto);
        const unido = ` ${delProducto.join(" ")} `;
        // Coincidencia exacta del término, o parcial para palabras largas ("16gb" dentro de "ram 16gb").
        const puntaje = palabras.filter((w) => conjunto.has(w) || (w.length >= 4 && unido.includes(w))).length;
        return { p, puntaje };
      })
      .filter(({ puntaje }) => palabras.length === 0 || puntaje > 0)
      .sort((a, b) => b.puntaje - a.puntaje || a.p.precio_efectivo - b.p.precio_efectivo)
      .slice(0, limite)
      .map(({ p }) => p);
  }

  /**
   * Si el cliente nombra un tipo de producto ("cable") y hay productos de ese tipo, solo devuelve esos;
   * así un "cable USB-C" no trae un disco solo porque también es USB-C.
   */
  buscarDetalle(filtros: Filtros): ResultadoBusqueda {
    const limite = filtros.limite ?? 8;
    const encontrados = this.buscar(filtros, Number.MAX_SAFE_INTEGER);
    const tiposPedidos = [...new Set(this.terminos(filtros.texto ?? ""))].filter((t) => this.tipos.has(t));
    if (tiposPedidos.length === 0) {
      return { productos: encontrados.slice(0, limite), tiposPedidos, hayDelTipoPedido: true };
    }
    const delTipo = encontrados.filter((p) => {
      const t = new Set(this.terminosDe(p));
      return tiposPedidos.some((tipo) => t.has(tipo));
    });
    return delTipo.length > 0
      ? { productos: delTipo.slice(0, limite), tiposPedidos, hayDelTipoPedido: true }
      : { productos: encontrados.slice(0, limite), tiposPedidos, hayDelTipoPedido: false };
  }
}
