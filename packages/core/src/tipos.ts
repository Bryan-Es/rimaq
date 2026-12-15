// Tipos y esquemas compartidos: configuración de la tienda, productos y pedidos.
import { z } from "zod";

export interface Producto {
  sku: string;
  nombre: string;
  marca: string;
  categoria: string;
  precio_efectivo: number;
  precio_tarjeta: number;
  stock: Record<string, number>; // ciudad (normalizada) -> unidades
  garantia_meses: number;
  especificaciones: Record<string, string>;
  descripcion: string;
}

export interface Sinonimos {
  /** Frases que se reemplazan por un término: { "usbc": ["tipo c", "type c"] } */
  frases?: Record<string, string[]>;
  /** Grupos de palabras equivalentes; la primera es la canónica: [["celular", "telefono"]] */
  palabras?: string[][];
}

const Sucursal = z.object({
  ciudad: z.string().min(2),
  direccion: z.string().min(3),
  horario: z.string().default(""),
});

const Tarifa = z.object({
  zona: z.string().min(2),
  costo: z.number().min(0),
  tiempo: z.string().default(""),
  /** Ciudades o sectores de la zona, sin importar tildes ni mayúsculas. */
  lugares: z.array(z.string()).default([]),
  /** La zona que se usa cuando la ciudad no aparece en ninguna lista. */
  por_defecto: z.boolean().default(false),
});

const Cuenta = z.object({
  banco: z.string().min(2),
  tipo: z.string().default("ahorros"),
  numero: z.string().min(3),
});

export const ConfigTiendaSchema = z.object({
  rubro: z.string().default("tienda"),
  descripcion: z.string().default(""),
  horario_atencion: z.string().default("Lunes a sábado de 09:00 a 18:00"),
  sucursales: z.array(Sucursal).default([]),
  iva: z.string().default("Todos los precios incluyen IVA 15%."),
  formas_de_pago: z
    .object({
      efectivo: z
        .object({
          activo: z.boolean().default(true),
          descripcion: z.string().default("Precio de contado, pagando en caja."),
          /** Entregas con las que se acepta: p. ej. solo "retiro" si no hay pago contra entrega. */
          solo_con_entrega: z.array(z.enum(["retiro", "envio"])).default(["retiro"]),
        })
        .prefault({}),
      transferencia: z
        .object({
          activo: z.boolean().default(true),
          titular: z.string().default(""),
          ruc: z.string().default(""),
          cuentas: z.array(Cuenta).default([]),
          otros: z.string().default(""), // p. ej. "También DeUna"
        })
        .prefault({}),
      tarjeta: z
        .object({
          activo: z.boolean().default(true),
          descripcion: z.string().default("Precio con tarjeta, en un solo pago."),
          /** Cómo se cobra: se envía un link de pago (Payphone, Kushki, etc.). */
          link_de_pago: z.string().default("Le enviamos un link de pago con tarjeta por WhatsApp."),
        })
        .prefault({}),
      diferido: z
        .object({
          activo: z.boolean().default(false),
          descripcion: z.string().default("Con tarjeta de crédito, sobre el precio con tarjeta."),
          sin_intereses_meses: z.array(z.number().int().positive()).default([]),
          con_intereses_meses: z.array(z.number().int().positive()).default([]),
          tasa_anual_aprox_pct: z.number().min(0).default(15.6),
        })
        .prefault({}),
    })
    .prefault({}),
  envios: z
    .object({
      activo: z.boolean().default(true),
      tarifas: z.array(Tarifa).default([]),
      envio_gratis_desde: z.number().min(0).nullable().default(null),
      envio_gratis_excepto_zonas: z.array(z.string()).default([]),
    })
    .prefault({}),
  garantia: z.string().default(""),
  politicas: z.string().default(""),
  prefijo_pedidos: z
    .string()
    .regex(/^[A-Z0-9]{1,6}$/, "Solo letras mayúsculas y números, hasta 6")
    .default("PED"),
  /** Indicaciones extra del dueño para el agente (tono, temas a evitar, promociones). */
  indicaciones_extra: z.string().max(2000).default(""),
});

export type ConfigTienda = z.infer<typeof ConfigTiendaSchema>;
export type ConfigTiendaEntrada = z.input<typeof ConfigTiendaSchema>;

export type FormaPago = "efectivo" | "transferencia" | "tarjeta" | "diferido";

export type Entrega =
  | { tipo: "retiro"; sucursal: string }
  | { tipo: "envio"; ciudad: string; direccion: string; referencia?: string };

export interface ItemPedido {
  sku: string;
  nombre: string;
  cantidad: number;
  precio_unitario: number;
}
