// Guardado del catálogo: inserta o actualiza por SKU. Con reemplazar=true, desactiva los productos
// del mismo origen que ya no vienen en la importación (no se borran: los pedidos viejos los citan).
import type { Producto } from "@rimaq/core";
import type { Consultor } from "./index.js";

export async function guardarProductos(
  db: Consultor,
  tiendaId: string,
  productos: Producto[],
  origen: "archivo" | "conector" | "manual",
  reemplazar: boolean,
): Promise<{ guardados: number; desactivados: number }> {
  if (productos.length > 0) {
    // Un solo INSERT con jsonb_to_recordset: rápido aunque el catálogo tenga miles de productos.
    await db.q(
      `INSERT INTO productos (tienda_id, sku, nombre, marca, categoria, precio_efectivo, precio_tarjeta, stock,
                              garantia_meses, especificaciones, descripcion, origen, activo, actualizado_en)
       SELECT $1, p.sku, p.nombre, p.marca, p.categoria, p.precio_efectivo, p.precio_tarjeta, p.stock,
              p.garantia_meses, p.especificaciones, p.descripcion, $3, true, now()
       FROM jsonb_to_recordset($2::jsonb) AS p(sku text, nombre text, marca text, categoria text,
            precio_efectivo numeric, precio_tarjeta numeric, stock jsonb, garantia_meses int,
            especificaciones jsonb, descripcion text)
       ON CONFLICT (tienda_id, sku) DO UPDATE SET
         nombre = EXCLUDED.nombre, marca = EXCLUDED.marca, categoria = EXCLUDED.categoria,
         precio_efectivo = EXCLUDED.precio_efectivo, precio_tarjeta = EXCLUDED.precio_tarjeta,
         stock = EXCLUDED.stock, garantia_meses = EXCLUDED.garantia_meses,
         especificaciones = EXCLUDED.especificaciones, descripcion = EXCLUDED.descripcion,
         origen = EXCLUDED.origen, activo = true, actualizado_en = now()`,
      [tiendaId, JSON.stringify(productos), origen],
    );
  }
  let desactivados = 0;
  if (reemplazar) {
    const filas = await db.q<{ id: string }>(
      `UPDATE productos SET activo = false, actualizado_en = now()
       WHERE tienda_id = $1 AND origen = $2 AND activo AND NOT (sku = ANY($3::text[])) RETURNING id`,
      [tiendaId, origen, productos.map((p) => p.sku)],
    );
    desactivados = filas.length;
  }
  return { guardados: productos.length, desactivados };
}

/** Productos activos de la tienda en el formato que usa el agente. */
export async function productosActivos(db: Consultor): Promise<Producto[]> {
  return db.q<Producto>(
    `SELECT sku, nombre, marca, categoria, precio_efectivo, precio_tarjeta, stock, garantia_meses,
            especificaciones, descripcion
     FROM productos WHERE activo ORDER BY categoria, nombre`,
  );
}
