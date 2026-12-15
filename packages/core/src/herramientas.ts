// Herramientas del agente. La IA no inventa datos: precios, stock, envíos y totales salen de aquí,
// y los pedidos y comprobantes se guardan a través del repositorio de la tienda.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { Buscador } from "./busqueda.js";
import {
  buscarSucursal,
  calcularDiferido,
  costoDeEnvio,
  describirEnvioGratis,
  formaPagoNoDisponible,
  instruccionesTransferencia,
} from "./comercio.js";
import { normalizar, redondear } from "./texto.js";
import type { ConfigTienda, Entrega, FormaPago, ItemPedido, Producto } from "./tipos.js";

export interface NuevoPedido {
  cliente_nombre: string;
  items: ItemPedido[];
  forma_pago: FormaPago;
  entrega: Entrega;
  subtotal: number;
  envio: number;
  total: number;
}

export interface ResumenPedido {
  numero: string;
  total: number;
  forma_pago: FormaPago;
  estado: string;
}

export interface DatosComprobante {
  banco: string;
  monto: number;
  fecha?: string;
  referencia?: string;
  beneficiario?: string;
  coincide_monto: boolean;
  beneficiario_ok: boolean;
}

/** Lo que el agente necesita guardar o consultar fuera de la conversación. */
export interface RepositorioAgente {
  crearPedido(pedido: NuevoPedido): Promise<{ numero: string }>;
  /** Solo los pedidos de ESTA conversación: un cliente no puede tocar pedidos de otro. */
  pedidosDeLaConversacion(): Promise<ResumenPedido[]>;
  registrarComprobante(numero: string, datos: DatosComprobante): Promise<void>;
}

export interface Aviso {
  tipo: "consulta" | "transferencia";
  motivo: string;
}

/** Efectos de un turno que el sistema debe aplicar después (avisar al equipo, pausar el bot). */
export interface EfectosTurno {
  avisos: Aviso[];
  tomarConversacion: boolean;
}

export interface ContextoHerramientas {
  nombreTienda: string;
  config: ConfigTienda;
  buscador: Buscador;
  repo: RepositorioAgente;
  efectos: EfectosTurno;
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

const precioSegun = (p: Producto, forma: FormaPago) =>
  forma === "efectivo" || forma === "transferencia" ? p.precio_efectivo : p.precio_tarjeta;

export function crearHerramientas(ctx: ContextoHerramientas) {
  const { config, buscador, repo, efectos } = ctx;
  const categorias = buscador.categorias();
  const ciudades = buscador.ciudades();

  const buscar = betaZodTool({
    name: "buscar_productos",
    description:
      "Busca productos de la tienda. Úsala SIEMPRE antes de hablar de productos, precios o disponibilidad. " +
      "Combina texto libre (tipo de producto, marca, característica o uso) con filtros. " +
      "Devuelve precio de contado, precio con tarjeta, stock por ciudad y especificaciones.",
    inputSchema: z.object({
      texto: z.string().optional().describe("Palabras clave: tipo de producto, marca, especificación o uso"),
      categoria: z.string().optional().describe(`Una de: ${categorias.join(", ") || "(sin categorías)"}`),
      marca: z.string().optional(),
      precio_max: z.number().optional().describe("Presupuesto máximo en USD (precio de contado)"),
      precio_min: z.number().optional(),
      solo_con_stock: z.boolean().optional().describe("true para mostrar solo productos disponibles"),
      ciudad: z.string().optional().describe(`Ciudad para filtrar stock: ${ciudades.join(", ") || "(ninguna)"}`),
    }),
    run: async (input) => {
      const { productos, tiposPedidos, hayDelTipoPedido } = buscador.buscarDetalle({ ...input, limite: 8 });
      if (productos.length > 0 && !hayDelTipoPedido)
        return JSON.stringify({
          resultado: `No hay ningún producto del tipo pedido (${tiposPedidos.join(", ")}) en la tienda.`,
          que_hacer:
            "Dile al cliente con naturalidad que eso no lo tienen por ahora y ofrece que un compañero confirme. " +
            "No ofrezcas los productos de abajo: son de otro tipo y solo comparten una palabra o un conector. " +
            "Están aquí solo para que revises si alguno trae incluido lo que pide (usa ver_producto si dudas).",
          otros_productos_relacionados: productos.map((p) => p.nombre),
        });
      if (productos.length === 0)
        return (
          "No se encontraron productos con esos criterios. Antes de decirle al cliente que no hay, " +
          "busca otra vez con menos palabras, con otra forma de nombrarlo, solo con la categoría o sin filtros de precio y ciudad."
        );
      return JSON.stringify(productos.map(resumen));
    },
  });

  const verProducto = betaZodTool({
    name: "ver_producto",
    description: "Ficha completa de un producto por su SKU (especificaciones, garantía, descripción, stock).",
    inputSchema: z.object({ sku: z.string() }),
    run: async ({ sku }) => {
      const p = buscador.obtener(sku);
      return p ? JSON.stringify(p) : `No existe el SKU ${sku}.`;
    },
  });

  const calcularPrecio = betaZodTool({
    name: "calcular_precio",
    description:
      "Calcula cuánto paga el cliente: 'efectivo' o 'transferencia' (precio de contado), 'tarjeta' (un solo pago) " +
      "o 'diferido' con un número de meses. Úsala siempre que pregunten por cuotas, diferido o meses.",
    inputSchema: z.object({
      sku: z.string(),
      cantidad: z.number().int().min(1).default(1),
      forma_pago: z.enum(["efectivo", "transferencia", "tarjeta", "diferido"]),
      meses: z.number().int().optional().describe("Obligatorio para diferido"),
    }),
    run: async ({ sku, cantidad, forma_pago, meses }) => {
      const p = buscador.obtener(sku);
      if (!p) return `No existe el SKU ${sku}.`;
      const qty = cantidad ?? 1;
      if (forma_pago === "efectivo" || forma_pago === "transferencia")
        return JSON.stringify({ total: redondear(p.precio_efectivo * qty), nota: `Precio de contado. ${config.iva}` });
      const totalTarjeta = p.precio_tarjeta * qty;
      if (forma_pago === "tarjeta")
        return JSON.stringify({ total: redondear(totalTarjeta), nota: `Un solo pago con tarjeta. ${config.iva}` });
      if (!meses) {
        const d = config.formas_de_pago.diferido;
        return `Falta el número de meses. Diferido disponible: sin intereses ${d.sin_intereses_meses.join(", ") || "-"}; con intereses ${d.con_intereses_meses.join(", ") || "-"}. Pregúntale al cliente.`;
      }
      return JSON.stringify(calcularDiferido(config, totalTarjeta, meses));
    },
  });

  const cotizarEnvio = betaZodTool({
    name: "cotizar_envio",
    description:
      "Calcula el costo y el tiempo de envío a la ciudad o sector del cliente. Pasa el subtotal de la compra " +
      "(según la forma de pago) para aplicar el envío gratis. Usa siempre este resultado, no calcules el envío tú.",
    inputSchema: z.object({
      ciudad: z.string().describe("Ciudad o sector de entrega"),
      subtotal: z.number().optional().describe("Subtotal de los productos en USD"),
    }),
    run: async ({ ciudad, subtotal }) => {
      if (!config.envios.activo) return "La tienda no hace envíos: solo retiro en sucursal.";
      const envio = costoDeEnvio(config, ciudad, subtotal ?? 0);
      if (!envio) return "La tienda no tiene tarifas de envío configuradas. Ofrece que un asesor confirme el costo.";
      return JSON.stringify({
        ciudad_solicitada: ciudad,
        ...envio,
        ...(subtotal === undefined ? { nota: "Sin subtotal no se evaluó el envío gratis." } : {}),
        ...(envio.zona_reconocida
          ? {}
          : { nota_zona: "Ciudad no reconocida: se usó la tarifa general. Si dudas, confirma la ciudad con el cliente." }),
        regla_envio_gratis: describirEnvioGratis(config),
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
      nombre_cliente: z.string().min(2),
      items: z.array(z.object({ sku: z.string(), cantidad: z.number().int().min(1) })).min(1),
      forma_pago: z.enum(["efectivo", "transferencia", "tarjeta", "diferido"]),
      entrega: z.enum(["retiro", "envio"]),
      sucursal_retiro: z.string().optional().describe("Ciudad de la sucursal, si retira en tienda"),
      ciudad_envio: z.string().optional(),
      direccion_envio: z.string().optional().describe("Calle principal, secundaria y número, tal como la dio el cliente"),
      referencia_envio: z.string().optional(),
      cliente_confirmo_resumen: z.boolean().describe("true solo si el cliente ya confirmó el resumen del pedido"),
    }),
    run: async (input) => {
      if (!input.cliente_confirmo_resumen)
        return "No se registró el pedido: primero muéstrale el resumen al cliente y espera que lo confirme.";
      const noDisponible = formaPagoNoDisponible(config, input.forma_pago, input.entrega);
      if (noDisponible)
        return (
          `No se registró el pedido: el pago "${input.forma_pago}" no está disponible para ${input.entrega === "envio" ? "envíos" : "retiro en tienda"}. ` +
          `Regla de la tienda: ${noDisponible} Díselo al cliente con claridad y pregúntale qué prefiere ` +
          "(cambiar la forma de pago o la entrega). No elijas tú otra opción."
        );

      let entrega: Entrega;
      if (input.entrega === "envio") {
        if (!config.envios.activo) return "No se registró el pedido: la tienda no hace envíos, solo retiro en sucursal.";
        if (!input.ciudad_envio || !input.direccion_envio || input.direccion_envio.trim().length < 8)
          return "No se registró el pedido: falta la ciudad o la dirección completa de entrega. Pídesela al cliente.";
        entrega = { tipo: "envio", ciudad: input.ciudad_envio, direccion: input.direccion_envio, referencia: input.referencia_envio };
      } else {
        const sucursal = input.sucursal_retiro ? buscarSucursal(config, input.sucursal_retiro) : undefined;
        if (!sucursal)
          return config.sucursales.length === 0
            ? "No se registró el pedido: la tienda no tiene sucursales para retiro. Ofrece envío."
            : "No se registró el pedido: la sucursal de retiro no es válida. Sucursales: " +
                config.sucursales.map((s) => `${s.ciudad} (${s.direccion})`).join("; ") +
                ". Pregúntale al cliente en cuál retira.";
        entrega = { tipo: "retiro", sucursal: sucursal.ciudad };
      }

      // Precios y stock salen del catálogo, no del modelo.
      const lineas: ItemPedido[] = [];
      const sinStock: string[] = [];
      for (const it of input.items) {
        const p = buscador.obtener(it.sku);
        if (!p) return `No existe el SKU ${it.sku}.`;
        const total = Object.values(p.stock).reduce((a, b) => a + b, 0);
        const disponible = entrega.tipo === "retiro" ? (p.stock[normalizar(entrega.sucursal)] ?? 0) : total;
        if (disponible < it.cantidad) {
          sinStock.push(
            `${p.nombre}: pide ${it.cantidad}, hay ${disponible}` +
              (entrega.tipo === "retiro" ? ` en ${entrega.sucursal} (stock por ciudad: ${JSON.stringify(p.stock)})` : " en total"),
          );
        }
        lineas.push({ sku: p.sku, nombre: p.nombre, cantidad: it.cantidad, precio_unitario: precioSegun(p, input.forma_pago) });
      }
      if (sinStock.length > 0)
        return (
          `No se registró el pedido: no hay stock suficiente. ${sinStock.join(". ")}. ` +
          "Explícaselo al cliente y ofrécele opciones (otra sucursal, envío, menos unidades u otro producto)."
        );

      const subtotal = redondear(lineas.reduce((s, l) => s + l.precio_unitario * l.cantidad, 0));
      const envio = entrega.tipo === "envio" ? costoDeEnvio(config, entrega.ciudad, subtotal) : undefined;
      const costoEnvio = envio?.costo ?? 0;
      const total = redondear(subtotal + costoEnvio);
      const { numero } = await repo.crearPedido({
        cliente_nombre: input.nombre_cliente,
        items: lineas,
        forma_pago: input.forma_pago,
        entrega,
        subtotal,
        envio: costoEnvio,
        total,
      });

      const fp = config.formas_de_pago;
      const instrucciones =
        input.forma_pago === "transferencia"
          ? `${instruccionesTransferencia(config)} Cuando pague, que envíe por aquí la foto del comprobante.`
          : input.forma_pago === "efectivo"
            ? `${fp.efectivo.descripcion} Paga al retirar en la sucursal de ${entrega.tipo === "retiro" ? entrega.sucursal : ""}.`
            : fp.tarjeta.link_de_pago;
      return JSON.stringify({
        numero,
        cliente: input.nombre_cliente,
        items: lineas,
        forma_pago: input.forma_pago,
        entrega,
        subtotal,
        envio: costoEnvio,
        total,
        ...(envio ? { detalle_envio: { zona: envio.zona, tiempo: envio.tiempo, envio_gratis: envio.envio_gratis_aplicado } } : {}),
        instrucciones_pago: instrucciones,
      });
    },
  });

  const registrarComprobante = betaZodTool({
    name: "registrar_comprobante",
    description:
      "Cuando el cliente envía la foto o el PDF de un comprobante de transferencia o depósito, extrae sus datos y " +
      "regístralos aquí para compararlos con el pedido. Si no sabes el número de pedido y el cliente tiene uno solo, usa ese.",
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
      const propios = await repo.pedidosDeLaConversacion();
      const pedido = propios.find((p) => p.numero.toUpperCase() === numero);
      if (!pedido) {
        const lista = propios.length
          ? ` Pedidos de este cliente: ${propios.map((p) => `${p.numero} ($${p.total})`).join(", ")}.`
          : " Este cliente no tiene pedidos registrados en esta conversación.";
        return `No se encontró el pedido ${c.numero_pedido} en esta conversación.${lista} Si es de otra conversación, ofrece pasar con un asesor.`;
      }
      if (pedido.forma_pago !== "transferencia")
        return `El pedido ${pedido.numero} es con pago "${pedido.forma_pago}", no por transferencia. Aclara con el cliente antes de registrar un comprobante.`;
      const diferencia = redondear(c.monto - pedido.total);
      const t = config.formas_de_pago.transferencia;
      const titular = normalizar(t.titular || ctx.nombreTienda).split(/\s+/)[0] ?? "";
      const beneficiarioOk = !c.beneficiario || !titular || normalizar(c.beneficiario).includes(titular);
      const coincide = Math.abs(diferencia) < 0.01;
      await repo.registrarComprobante(pedido.numero, {
        banco: c.banco,
        monto: c.monto,
        fecha: c.fecha,
        referencia: c.numero_referencia,
        beneficiario: c.beneficiario,
        coincide_monto: coincide,
        beneficiario_ok: beneficiarioOk,
      });
      return JSON.stringify({
        pedido: pedido.numero,
        total_pedido: pedido.total,
        monto_comprobante: c.monto,
        coincide_monto: coincide,
        diferencia,
        beneficiario_parece_correcto: beneficiarioOk,
        siguiente_paso:
          "Un asesor verificará la acreditación en el banco y confirmará el pago. Informa esto al cliente; si el monto no coincide, dile cuánto falta o sobra.",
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
        efectos.avisos.push({ tipo: "consulta", motivo });
        return (
          "Consulta enviada a un compañero. Dile al cliente que le escribirán por aquí con la respuesta " +
          "(en horario de atención) y sigue ayudándole con lo que necesite."
        );
      }
      efectos.avisos.push({ tipo: "transferencia", motivo });
      efectos.tomarConversacion = true;
      return "Transferencia registrada. Avisa al cliente que un asesor le escribirá en breve (horario de atención de la tienda). Desde ahora no responderás más en esta conversación.";
    },
  });

  return [buscar, verProducto, calcularPrecio, cotizarEnvio, crearPedido, registrarComprobante, transferir];
}
