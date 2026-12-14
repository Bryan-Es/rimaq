// Herramientas que el agente puede usar. La IA NO inventa datos: todo precio, stock
// o costo de envío sale de aquí.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import fs from "node:fs";
import path from "node:path";
import { buscarProductos, obtenerProducto, normalizar, type Producto } from "./catalog.js";

export interface Tienda {
  nombre: string;
  envios: { tarifas: { zona: string; costo: number; tiempo: string }[]; envio_gratis?: string };
  formas_de_pago: {
    diferido: { sin_intereses_meses: number[]; con_intereses: { meses: number[]; tasa_anual_aprox_pct: number } };
    [k: string]: unknown;
  };
  [k: string]: unknown;
}

export const tienda: Tienda = JSON.parse(
  fs.readFileSync(path.resolve(process.env.STORE_FILE ?? "data/tienda.json"), "utf8"),
);

/** Estado de cada conversación que las herramientas pueden modificar. */
export interface EstadoConversacion {
  transferidoAHumano: boolean;
  motivoTransferencia?: string;
}

interface Pedido {
  numero: string;
  cliente: string;
  items: { sku: string; nombre: string; cantidad: number; precio_unitario: number }[];
  forma_pago: string;
  envio: number;
  total: number;
  estado: "pendiente_pago" | "comprobante_recibido" | "pagado";
}

const pedidos = new Map<string, Pedido>();
let secuencia = 1000;

const redondear = (n: number) => Math.round(n * 100) / 100;

function resumen(p: Producto) {
  return {
    sku: p.sku,
    nombre: p.nombre,
    precio_efectivo: p.precio_efectivo,
    precio_tarjeta: p.precio_tarjeta,
    stock: p.stock,
    especificaciones: p.especificaciones,
  };
}

/** Cuota mensual con intereses (sistema francés). */
function cuota(monto: number, meses: number, tasaAnualPct: number): number {
  const i = tasaAnualPct / 100 / 12;
  return (monto * i) / (1 - Math.pow(1 + i, -meses));
}

export function crearHerramientas(estado: EstadoConversacion) {
  const buscar = betaZodTool({
    name: "buscar_productos",
    description:
      "Busca productos en el catálogo de la tienda. Úsala SIEMPRE antes de hablar de productos, precios o disponibilidad. " +
      "Puedes combinar texto libre (p. ej. 'laptop 16GB ssd', 'iphone', 'gamer rtx') con filtros. " +
      "Devuelve precio de contado, precio con tarjeta, stock por ciudad y especificaciones.",
    inputSchema: z.object({
      texto: z.string().optional().describe("Palabras clave: tipo de producto, marca, especificación o uso"),
      categoria: z
        .enum(["laptop", "celular", "tablet", "monitor", "impresora", "accesorio"])
        .optional(),
      marca: z.string().optional(),
      precio_max: z.number().optional().describe("Presupuesto máximo en USD (precio de contado)"),
      precio_min: z.number().optional(),
      solo_con_stock: z.boolean().optional().describe("true para mostrar solo productos disponibles"),
      ciudad: z.string().optional().describe("Ciudad para filtrar stock: quito o guayaquil"),
    }),
    run: async (input) => {
      const resultados = buscarProductos({ ...input, limite: 8 });
      if (resultados.length === 0) return "No se encontraron productos con esos criterios.";
      return JSON.stringify(resultados.map(resumen));
    },
  });

  const verProducto = betaZodTool({
    name: "ver_producto",
    description: "Obtiene la ficha completa de un producto por su SKU (especificaciones, garantía, descripción, stock).",
    inputSchema: z.object({ sku: z.string() }),
    run: async ({ sku }) => {
      const p = obtenerProducto(sku);
      return p ? JSON.stringify(p) : `No existe el SKU ${sku}.`;
    },
  });

  const calcularPrecio = betaZodTool({
    name: "calcular_precio",
    description:
      "Calcula cuánto paga el cliente según la forma de pago: 'efectivo' (contado o transferencia), 'tarjeta' (un solo pago) " +
      "o 'diferido' con un número de meses. Úsala siempre que pregunten por cuotas, diferido o meses.",
    inputSchema: z.object({
      sku: z.string(),
      cantidad: z.number().int().min(1).default(1),
      forma_pago: z.enum(["efectivo", "tarjeta", "diferido"]),
      meses: z.number().int().optional().describe("Solo para diferido"),
    }),
    run: async ({ sku, cantidad, forma_pago, meses }) => {
      const p = obtenerProducto(sku);
      if (!p) return `No existe el SKU ${sku}.`;
      const qty = cantidad ?? 1;
      if (forma_pago === "efectivo") {
        return JSON.stringify({ total: redondear(p.precio_efectivo * qty), nota: "Precio de contado, IVA incluido" });
      }
      const totalTarjeta = p.precio_tarjeta * qty;
      if (forma_pago === "tarjeta" || !meses) {
        return JSON.stringify({ total: redondear(totalTarjeta), nota: "Un solo pago con tarjeta, IVA incluido" });
      }
      const dif = tienda.formas_de_pago.diferido;
      if (dif.sin_intereses_meses.includes(meses)) {
        return JSON.stringify({
          meses,
          cuota_mensual: redondear(totalTarjeta / meses),
          total: redondear(totalTarjeta),
          intereses: "sin intereses",
        });
      }
      if (dif.con_intereses.meses.includes(meses)) {
        const c = cuota(totalTarjeta, meses, dif.con_intereses.tasa_anual_aprox_pct);
        return JSON.stringify({
          meses,
          cuota_mensual_aprox: redondear(c),
          total_aprox: redondear(c * meses),
          intereses: `con intereses (tasa anual aprox. ${dif.con_intereses.tasa_anual_aprox_pct}%, puede variar según el banco emisor)`,
        });
      }
      return `No se ofrece diferido a ${meses} meses. Opciones: sin intereses ${dif.sin_intereses_meses.join(", ")} meses; con intereses ${dif.con_intereses.meses.join(", ")} meses.`;
    },
  });

  const cotizarEnvio = betaZodTool({
    name: "cotizar_envio",
    description: "Devuelve las tarifas y tiempos de envío por zona y la política de envío gratis, para cotizar a la ciudad del cliente.",
    inputSchema: z.object({ ciudad: z.string().describe("Ciudad o sector de entrega") }),
    run: async ({ ciudad }) =>
      JSON.stringify({ ciudad_solicitada: ciudad, tarifas: tienda.envios.tarifas, envio_gratis: tienda.envios.envio_gratis }),
  });

  const crearPedido = betaZodTool({
    name: "crear_pedido",
    description:
      "Registra un pedido cuando el cliente ya confirmó qué quiere comprar, la forma de pago y la entrega. " +
      "Devuelve el número de pedido y el total a pagar. Confirma los datos con el cliente antes de llamarla.",
    inputSchema: z.object({
      nombre_cliente: z.string(),
      items: z.array(z.object({ sku: z.string(), cantidad: z.number().int().min(1) })).min(1),
      forma_pago: z.enum(["efectivo", "transferencia", "tarjeta", "diferido"]),
      costo_envio: z.number().min(0).describe("0 si retira en tienda o aplica envío gratis"),
    }),
    run: async ({ nombre_cliente, items, forma_pago, costo_envio }) => {
      const lineas = [];
      for (const it of items) {
        const p = obtenerProducto(it.sku);
        if (!p) return `No existe el SKU ${it.sku}.`;
        const precio = forma_pago === "efectivo" || forma_pago === "transferencia" ? p.precio_efectivo : p.precio_tarjeta;
        lineas.push({ sku: p.sku, nombre: p.nombre, cantidad: it.cantidad, precio_unitario: precio });
      }
      const subtotal = lineas.reduce((s, l) => s + l.precio_unitario * l.cantidad, 0);
      const pedido: Pedido = {
        numero: `TM-${++secuencia}`,
        cliente: nombre_cliente,
        items: lineas,
        forma_pago,
        envio: costo_envio,
        total: redondear(subtotal + costo_envio),
        estado: "pendiente_pago",
      };
      pedidos.set(pedido.numero, pedido);
      const instrucciones =
        forma_pago === "transferencia" || forma_pago === "efectivo"
          ? (tienda.formas_de_pago as Record<string, unknown>).efectivo_o_transferencia
          : (tienda.formas_de_pago as Record<string, unknown>).link_de_pago;
      return JSON.stringify({ ...pedido, instrucciones_pago: instrucciones });
    },
  });

  const registrarComprobante = betaZodTool({
    name: "registrar_comprobante",
    description:
      "Cuando el cliente envía la foto de un comprobante de transferencia o depósito, extrae sus datos de la imagen y " +
      "regístralos aquí para compararlos con el pedido. Si no sabes el número de pedido, pregúntalo.",
    inputSchema: z.object({
      numero_pedido: z.string(),
      banco: z.string(),
      monto: z.number(),
      fecha: z.string().optional(),
      numero_referencia: z.string().optional(),
      beneficiario: z.string().optional(),
    }),
    run: async (c) => {
      const pedido = pedidos.get(c.numero_pedido.toUpperCase());
      if (!pedido) return `No existe el pedido ${c.numero_pedido}.`;
      const diferencia = redondear(c.monto - pedido.total);
      const beneficiarioOk =
        !c.beneficiario || normalizar(c.beneficiario).includes(normalizar(tienda.nombre).split(" ")[0]);
      pedido.estado = "comprobante_recibido";
      return JSON.stringify({
        pedido: pedido.numero,
        total_pedido: pedido.total,
        monto_comprobante: c.monto,
        coincide_monto: Math.abs(diferencia) < 0.01,
        diferencia,
        beneficiario_parece_correcto: beneficiarioOk,
        siguiente_paso:
          "Un asesor verificará la acreditación en el banco y confirmará el despacho. Informa esto al cliente; si el monto no coincide, dile cuánto falta o sobra.",
      });
    },
  });

  const transferir = betaZodTool({
    name: "transferir_a_humano",
    description:
      "Pasa la conversación a un asesor humano. Úsala si el cliente lo pide, está molesto, pide descuentos o precios " +
      "especiales, compras corporativas o al por mayor, reclamos de garantía, o cuando no tengas la información necesaria.",
    inputSchema: z.object({ motivo: z.string() }),
    run: async ({ motivo }) => {
      estado.transferidoAHumano = true;
      estado.motivoTransferencia = motivo;
      return "Transferencia registrada. Avisa al cliente que un asesor le escribirá en breve (horario de atención de la tienda).";
    },
  });

  return [buscar, verProducto, calcularPrecio, cotizarEnvio, crearPedido, registrarComprobante, transferir];
}
