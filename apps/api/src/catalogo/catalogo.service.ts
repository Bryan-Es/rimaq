// Catálogo por tienda: caché del buscador (productos + sinónimos) e importaciones.
import { Inject, Injectable } from "@nestjs/common";
import { Buscador, ConfigTiendaSchema, type ConfigTienda, type Producto, type Sinonimos } from "@rimaq/core";
import { conTienda, guardarProductos, productosActivos } from "@rimaq/db";
import { Eventos } from "../comun/eventos.js";

interface Entrada {
  nombre: string;
  config: ConfigTienda;
  buscador: Buscador;
  expira: number;
}

const DURACION_CACHE_MS = 60_000;

@Injectable()
export class CatalogoService {
  private readonly cache = new Map<string, Entrada>();

  constructor(@Inject(Eventos) private readonly eventos: Eventos) {}

  /** Datos que necesita el agente para atender en una tienda (con caché de 1 minuto). */
  async contexto(tiendaId: string): Promise<Entrada> {
    const actual = this.cache.get(tiendaId);
    if (actual && actual.expira > Date.now()) return actual;
    const entrada = await conTienda(tiendaId, async (db) => {
      const t = await db.uno<{ nombre: string; config: unknown; sinonimos: Sinonimos }>(
        "SELECT nombre, config, sinonimos FROM tiendas",
      );
      if (!t) throw new Error("Tienda no encontrada");
      const productos = await productosActivos(db);
      return {
        nombre: t.nombre,
        // Se vuelve a validar: completa con valores por defecto los campos nuevos.
        config: ConfigTiendaSchema.parse(t.config),
        buscador: new Buscador(productos, t.sinonimos),
        expira: Date.now() + DURACION_CACHE_MS,
      };
    });
    this.cache.set(tiendaId, entrada);
    return entrada;
  }

  /** Olvida la caché: se llama al cambiar productos, configuración o sinónimos. */
  invalidar(tiendaId: string): void {
    this.cache.delete(tiendaId);
  }

  async guardar(
    tiendaId: string,
    productos: Producto[],
    origen: "archivo" | "conector",
    reemplazar: boolean,
  ) {
    const r = await conTienda(tiendaId, (db) => guardarProductos(db, tiendaId, productos, origen, reemplazar));
    this.invalidar(tiendaId);
    this.eventos.emitir(tiendaId, "catalogo", { ...r, origen });
    return r;
  }
}
