// Herramientas que el agente puede usar. La IA NO inventa datos: todo precio, stock
// o costo de envío sale de aquí.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buscarProductosDetalle, obtenerProducto, normalizar, type Producto } from "./catalog.js";

interface Tarifa {
  zona: string;
  costo: number;
  tiempo: string;
  lugares?: string[];
  por_defecto?: boolean;
}

export interface Tienda {
  nombre: string;
  prefijo_pedidos?: string;
  sucursales: { ciudad: string; direccion: string; horario: string }[];
  envios: {
    tarifas: Tarifa[];
    envio_gratis?: { desde: number; excepto_zonas?: string[]; descripcion?: string };
  };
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
  /** Un asesor tomó la conversación: el bot deja de responder. */
  transferidoAHumano: boolean;
  motivoTransferencia?: string;
  /** Consultas que un asesor debe revisar y responder, mientras el bot sigue atendiendo. */
  consultasPendientes: { motivo: string; fecha: string }[];
  /** Números de los pedidos creados en esta conversación (solo a esos se les puede registrar un comprobante). */
  pedidos: string[];
}

interface Pedido {
  numero: string;
  cliente: string;
  items: { sku: string; nombre: string; cantidad: number; precio_unitario: number }[];
  forma_pago: string;
  entrega: { tipo: "retiro"; sucursal: string } | { tipo: "envio"; ciudad: string; direccion: string; referencia?: string };
  envio: number;
  total: number;
  estado: "pendiente_pago" | "comprobante_recibido" | "pagado";
}

const pedidos = new Map<string, Pedido>();

/**
 * Número de pedido único y difícil de adivinar (p. ej. TM-7K3Q9P). No depende de un contador en memoria,
 * así que no se repite al reiniciar el servidor (en el MVP lo dará la base de datos).
 */
function nuevoNumeroPedido(): string {
  const prefijo = tienda.prefijo_pedidos ?? "PED";
  const alfabeto = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin 0/O ni 1/I para que no se confundan
  let numero: string;
  do {
    const bytes = crypto.randomBytes(6);
    numero = `${prefijo}-${[...bytes].map((b) => alfabeto[b % alfabeto.length]).join("")}`;
  } while (pedidos.has(numero));
  return numero;
}

const redondear = (n: number) => Math.round(n * 100) / 100;

const limpiarLugar = (t: string) => ` ${normalizar(t).replace(/[^a-z0-9]+/g, " ").trim()} `;

/** Zona de envío de un lugar: gana el nombre más largo que aparezca (así "Vía a la Costa, Guayaquil" es valles). */
export function zonaDeEnvio(lugar: string): { tarifa: Tarifa; reconocido: boolean } {
  const texto = limpiarLugar(lugar);
  let mejor: { tarifa: Tarifa; largo: number } | undefined;
  for (const tarifa of tienda.envios.tarifas) {
    for (const l of tarifa.lugares ?? []) {
      const nombre = limpiarLugar(l);
      if (texto.includes(nombre) && (!mejor || nombre.length > mejor.largo)) mejor = { tarifa, largo: nombre.length };
    }
  }
  if (mejor) return { tarifa: mejor.tarifa, reconocido: true };
  const porDefecto = tienda.envios.tarifas.find((t) => t.por_defecto) ?? tienda.envios.tarifas.at(-1)!;
  return { tarifa: porDefecto, reconocido: false };
}

/** Costo de envío a un lugar según el subtotal, aplicando la regla de envío gratis. */
export function costoDeEnvio(lugar: string, subtotal: number) {
  const { tarifa, reconocido } = zonaDeEnvio(lugar);
  const gratis = tienda.envios.envio_gratis;
  const aplicaGratis =
    !!gratis && subtotal >= gratis.desde && !(gratis.excepto_zonas ?? []).includes(tarifa.zona);
  return {
    zona: tarifa.zona,
    zona_reconocida: reconocido,
    tiempo: tarifa.tiempo,
    tarifa: tarifa.costo,
    costo: aplicaGratis ? 0 : tarifa.costo,
    envio_gratis_aplicado: aplicaGratis,
  };
}

/** Busca la sucursal por ciudad (sin tildes ni mayúsculas). */
function buscarSucursal(ciudad: string) {
  return tienda.sucursales.find((s) => limpiarLugar(ciudad).includes(limpiarLugar(s.ciudad)));
}

/**
 * Si la tienda limita una forma de pago a ciertas entregas (p. ej. efectivo solo al retirar), devuelve
 * el motivo por el que no se puede usar; si se puede, devuelve undefined.
 */
function formaPagoNoDisponible(formaPago: string, entrega: "retiro" | "envio"): string | undefined {
  const config = (tienda.formas_de_pago as Record<string, unknown>)[formaPago];
  if (config && typeof config === "object" && "solo_con_entrega" in config) {
    const permitidas = (config as { solo_con_entrega: string[]; descripcion?: string }).solo_con_entrega;
    if (!permitidas.includes(entrega)) return (config as { descripcion?: string }).descripcion ?? "No disponible.";
  }
  return undefined;
}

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
      const { productos: resultados, tiposPedidos, hayDelTipoPedido } = buscarProductosDetalle({ ...input, limite: 8 });
      if (resultados.length > 0 && !hayDelTipoPedido)
        return JSON.stringify({
          resultado: `No hay ningún producto del tipo pedido (${tiposPedidos.join(", ")}) en la tienda.`,
          que_hacer:
            "Dile al cliente con naturalidad que eso no lo tienen por ahora y ofrece que un compañero confirme. " +
            "No ofrezcas los productos de abajo: son de otro tipo y solo comparten una palabra o un conector. " +
            "Están aquí solo para que revises si alguno trae incluido lo que pide (usa ver_producto si dudas).",
          otros_productos_relacionados: resultados.map((p) => p.nombre),
        });
      if (resultados.length === 0)
        return (
          "No se encontraron productos con esos criterios. Antes de decirle al cliente que no hay, " +
          "busca otra vez con menos palabras, con otra forma de nombrarlo (p. ej. 'cargador' en vez de 'adaptador'), " +
          "solo con la categoría o sin filtros de precio y ciudad."
        );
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
    description:
      "Calcula el costo y el tiempo de envío a la ciudad o sector del cliente. Si sabes el subtotal de la compra " +
      "(precio según la forma de pago), pásalo para aplicar la regla de envío gratis. Usa siempre este resultado, no calcules el envío tú.",
    inputSchema: z.object({
      ciudad: z.string().describe("Ciudad o sector de entrega, p. ej. 'Cumbayá' o 'Puerto Ayora, Galápagos'"),
      subtotal: z.number().optional().describe("Subtotal de los productos en USD"),
    }),
    run: async ({ ciudad, subtotal }) => {
      const envio = costoDeEnvio(ciudad, subtotal ?? 0);
      return JSON.stringify({
        ciudad_solicitada: ciudad,
        ...envio,
        ...(subtotal === undefined ? { nota: "Sin subtotal no se evaluó el envío gratis." } : {}),
        ...(envio.zona_reconocida ? {} : { nota_zona: "Ciudad no reconocida: se usó la tarifa general. Si dudas, confirma la ciudad con el cliente." }),
        regla_envio_gratis: tienda.envios.envio_gratis?.descripcion,
      });
    },
  });

  const crearPedido = betaZodTool({
    name: "crear_pedido",
    description:
      "Registra un pedido. Llámala SOLO después de mostrarle al cliente el resumen (productos, total, forma de pago y entrega) " +
      "y de que él lo confirme. Si es envío, necesitas la dirección completa (calle principal, secundaria y número o referencia); " +
      "si es retiro, la sucursal. El costo de envío y el total los calcula la herramienta. Devuelve el número de pedido.",
    inputSchema: z.object({
      nombre_cliente: z.string(),
      items: z.array(z.object({ sku: z.string(), cantidad: z.number().int().min(1) })).min(1),
      forma_pago: z.enum(["efectivo", "transferencia", "tarjeta", "diferido"]),
      entrega: z.enum(["retiro", "envio"]),
      sucursal_retiro: z.string().optional().describe("Ciudad de la sucursal, si retira en tienda"),
      ciudad_envio: z.string().optional(),
      direccion_envio: z.string().optional().describe("Calle principal, secundaria y número, tal como la dio el cliente"),
      referencia_envio: z.string().optional().describe("Referencia para encontrar el lugar (opcional)"),
      cliente_confirmo_resumen: z.boolean().describe("true solo si el cliente ya confirmó el resumen del pedido"),
    }),
    run: async (input) => {
      const { nombre_cliente, items, forma_pago } = input;
      if (!input.cliente_confirmo_resumen)
        return "No se registró el pedido: primero muéstrale el resumen al cliente y espera que lo confirme.";
      const noDisponible = formaPagoNoDisponible(forma_pago, input.entrega);
      if (noDisponible)
        return (
          `No se registró el pedido: el pago "${forma_pago}" no está disponible para ${input.entrega === "envio" ? "envíos" : "retiro en tienda"}. ` +
          `Regla de la tienda: ${noDisponible} Díselo al cliente con claridad y pregúntale qué prefiere ` +
          "(cambiar la forma de pago o la entrega). No elijas tú otra opción."
        );
      let entrega: Pedido["entrega"];
      if (input.entrega === "envio") {
        if (!input.ciudad_envio || !input.direccion_envio || input.direccion_envio.trim().length < 8)
          return "No se registró el pedido: falta la ciudad o la dirección completa de entrega. Pídesela al cliente.";
        entrega = { tipo: "envio", ciudad: input.ciudad_envio, direccion: input.direccion_envio, referencia: input.referencia_envio };
      } else {
        const sucursal = input.sucursal_retiro ? buscarSucursal(input.sucursal_retiro) : undefined;
        if (!sucursal)
          return (
            "No se registró el pedido: la sucursal de retiro no es válida. Sucursales: " +
            tienda.sucursales.map((s) => `${s.ciudad} (${s.direccion})`).join("; ") +
            ". Pregúntale al cliente en cuál retira."
          );
        entrega = { tipo: "retiro", sucursal: sucursal.ciudad };
      }

      // Precios y stock salen del catálogo, no del modelo.
      const lineas = [];
      const sinStock: string[] = [];
      for (const it of items) {
        const p = obtenerProducto(it.sku);
        if (!p) return `No existe el SKU ${it.sku}.`;
        const disponible =
          entrega.tipo === "retiro"
            ? (p.stock[normalizar(entrega.sucursal)] ?? 0)
            : Object.values(p.stock).reduce((a, b) => a + b, 0);
        if (disponible < it.cantidad) {
          sinStock.push(
            `${p.nombre}: pide ${it.cantidad}, hay ${disponible}` +
              (entrega.tipo === "retiro" ? ` en ${entrega.sucursal} (stock por ciudad: ${JSON.stringify(p.stock)})` : " en total"),
          );
        }
        const precio = forma_pago === "efectivo" || forma_pago === "transferencia" ? p.precio_efectivo : p.precio_tarjeta;
        lineas.push({ sku: p.sku, nombre: p.nombre, cantidad: it.cantidad, precio_unitario: precio });
      }
      if (sinStock.length > 0)
        return (
          `No se registró el pedido: no hay stock suficiente. ${sinStock.join(". ")}. ` +
          "Explícaselo al cliente y ofrécele opciones (otra sucursal, envío, menos unidades u otro producto)."
        );

      const subtotal = redondear(lineas.reduce((s, l) => s + l.precio_unitario * l.cantidad, 0));
      const envio = entrega.tipo === "envio" ? costoDeEnvio(entrega.ciudad, subtotal) : undefined;
      const costoEnvio = envio?.costo ?? 0;
      const pedido: Pedido = {
        numero: nuevoNumeroPedido(),
        cliente: nombre_cliente,
        items: lineas,
        forma_pago,
        entrega,
        envio: costoEnvio,
        total: redondear(subtotal + costoEnvio),
        estado: "pendiente_pago",
      };
      pedidos.set(pedido.numero, pedido);
      estado.pedidos.push(pedido.numero);
      const fp = tienda.formas_de_pago as Record<string, unknown>;
      const instrucciones =
        forma_pago === "transferencia"
          ? fp.transferencia
          : forma_pago === "efectivo"
            ? `${(fp.efectivo as { descripcion?: string })?.descripcion ?? "Paga en caja al retirar."} Se paga al retirar en la sucursal de ${entrega.tipo === "retiro" ? entrega.sucursal : ""}.`
            : fp.link_de_pago;
      return JSON.stringify({
        ...pedido,
        subtotal,
        ...(envio ? { detalle_envio: { zona: envio.zona, tiempo: envio.tiempo, envio_gratis: envio.envio_gratis_aplicado } } : {}),
        instrucciones_pago: instrucciones,
      });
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
      const numero = c.numero_pedido.trim().toUpperCase();
      const pedido = estado.pedidos.includes(numero) ? pedidos.get(numero) : undefined;
      if (!pedido) {
        const propios = estado.pedidos.length ? ` Pedidos de este cliente: ${estado.pedidos.join(", ")}.` : " Este cliente no tiene pedidos registrados en esta conversación.";
        return `No se encontró el pedido ${c.numero_pedido} en esta conversación.${propios} Si es de otra conversación, ofrece pasar con un asesor.`;
      }
      if (pedido.forma_pago !== "transferencia")
        return `El pedido ${pedido.numero} es con pago "${pedido.forma_pago}", no por transferencia. Aclara con el cliente antes de registrar un comprobante.`;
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
      "Avisa a un asesor humano. Hay dos tipos:\n" +
      "- 'consulta': un compañero debe verificar un dato puntual y responder (si llega un producto, compatibilidad, " +
      "un dato que no tienes). Tú sigues atendiendo al cliente normalmente.\n" +
      "- 'tomar_conversacion': un asesor se hace cargo y tú dejas de responder. Úsala si el cliente pide hablar con " +
      "una persona, está molesto, pide descuentos o precios especiales, compras corporativas o al por mayor, o reclamos de garantía.",
    inputSchema: z.object({
      tipo: z.enum(["consulta", "tomar_conversacion"]),
      motivo: z.string().describe("Resumen breve para el asesor: qué necesita el cliente"),
    }),
    run: async ({ tipo, motivo }) => {
      if (tipo === "consulta") {
        estado.consultasPendientes.push({ motivo, fecha: new Date().toISOString() });
        return (
          "Consulta enviada a un compañero. Dile al cliente que le escribirán por aquí con la respuesta " +
          "(en horario de atención) y sigue ayudándole con lo que necesite."
        );
      }
      estado.transferidoAHumano = true;
      estado.motivoTransferencia = motivo;
      return "Transferencia registrada. Avisa al cliente que un asesor le escribirá en breve (horario de atención de la tienda). Desde ahora no responderás más en esta conversación.";
    },
  });

  return [buscar, verProducto, calcularPrecio, cotizarEnvio, crearPedido, registrarComprobante, transferir];
}
