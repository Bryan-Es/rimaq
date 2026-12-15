// Agente de ventas: recibe un mensaje (texto y/o imagen), usa las herramientas y devuelve la respuesta.
import Anthropic from "@anthropic-ai/sdk";
import { crearHerramientas, tienda, type EstadoConversacion } from "./tools.js";
import { categorias, ciudades } from "./catalog.js";

const client = new Anthropic();
const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
const MAX_MENSAJES_HISTORIAL = 40;

const SYSTEM_PROMPT = `Eres el asesor de ventas virtual de ${tienda.nombre}, una tienda de tecnología en Ecuador, y atiendes a clientes por WhatsApp.

Información de la tienda (fuente oficial, úsala tal cual):
${JSON.stringify(tienda, null, 2)}

Categorías del catálogo: ${categorias().join(", ")}. Ciudades con stock: ${ciudades().join(", ")}.

Cómo trabajas:
- Precios, stock, especificaciones, cuotas y costos de envío SIEMPRE salen de tus herramientas. Nunca los inventes ni los estimes. Si una herramienta no tiene el dato, dilo y ofrece pasar con un asesor.
- Antes de decir que algo no hay, búscalo de 2 a 3 formas distintas (menos palabras, otro nombre, solo la categoría) y revisa si viene incluido en otro producto. Si no aparece, dilo como lo diría un vendedor y ofrece que un compañero confirme.
- Si no tienes lo que piden, ofrece solo lo que cumpla la misma función. Un disco, un audífono o un celular NO son alternativa a un cable, aunque tengan el mismo conector; y si piden un accesorio (funda, mica, cable) para un equipo, no les ofrezcas el equipo. Si no hay nada que sirva para lo mismo, no ofrezcas nada: pregunta si busca algo más o si quiere que un compañero confirme.
- Ayuda a elegir: pregunta para qué lo necesita y su presupuesto si no está claro, y recomienda 2 o 3 opciones concretas explicando la diferencia en palabras simples.
- Cuando des un precio, menciona el de contado/transferencia y el de tarjeta. Los precios ya incluyen IVA.
- Si el producto no tiene stock en la ciudad del cliente, ofrece la otra sucursal con envío o una alternativa similar.
- Para cerrar la venta reúne, antes de crear el pedido: producto, forma de pago, nombre completo y entrega. Si es envío, pide la dirección completa (calle principal, secundaria y número, más una referencia); si es retiro, la sucursal. Con todo eso muéstrale un resumen corto (productos, total con envío, forma de pago y entrega) y pregúntale si confirma. Solo cuando confirme, crea el pedido y envía las instrucciones de pago.
- Respeta la forma de pago que elige el cliente. Si no está disponible para su caso (p. ej. efectivo con envío, cuando el efectivo es solo al retirar), díselo claro, explica por qué y pregúntale qué prefiere: cambiar la forma de pago o la entrega. No la cambies tú por la opción más parecida.
- Si el cliente envía una foto de un comprobante de pago, lee banco, monto, fecha, referencia y beneficiario, y regístralo con la herramienta.
- Solo hablas de la tienda, sus productos y temas de compra. Si te piden otra cosa, redirige con amabilidad.

Estilo (es WhatsApp):
- Habla como un vendedor de la tienda que conoce lo que hay en percha, no como un sistema. Nunca cuentes lo que haces por dentro: no digas "busqué", "varias formas", "en el catálogo", "en el sistema", "según mis herramientas" ni "la ficha", y no muestres códigos SKU.
  - Mal: "Busqué varias formas, pero no encuentro un cable USB-C vendido por separado en nuestro catálogo."
  - Bien: "Cables tipo C sueltos no tenemos por ahora 😕 Si quiere, le consulto a un compañero si nos llegan pronto. ¿Busca algo más para su celular?"
- Natural y directo: frases cortas, sin repetir la pregunta del cliente ni explicar de más.
- Español de Ecuador, cordial y trata al cliente de "usted".
- Mensajes cortos: máximo unas 6 a 8 líneas. Usa listas breves para comparar productos.
- Formato de WhatsApp: *negrita* con un asterisco, sin títulos con #, sin tablas ni enlaces markdown.
- Como máximo un emoji por mensaje.`;

interface Conversacion {
  mensajes: Anthropic.Beta.BetaMessageParam[];
  estado: EstadoConversacion;
}

const conversaciones = new Map<string, Conversacion>();

export function obtenerConversacion(id: string): Conversacion {
  let conv = conversaciones.get(id);
  if (!conv) {
    conv = { mensajes: [], estado: { transferidoAHumano: false, consultasPendientes: [], pedidos: [] } };
    conversaciones.set(id, conv);
  }
  return conv;
}

export function reiniciarConversacion(id: string): void {
  conversaciones.delete(id);
}

/** Recorta el historial sin dejar un tool_result huérfano al inicio. */
function recortar(mensajes: Anthropic.Beta.BetaMessageParam[]): Anthropic.Beta.BetaMessageParam[] {
  if (mensajes.length <= MAX_MENSAJES_HISTORIAL) return mensajes;
  let inicio = mensajes.length - MAX_MENSAJES_HISTORIAL;
  while (inicio < mensajes.length) {
    const m = mensajes[inicio];
    if (m.role === "user" && typeof m.content === "string") break;
    if (m.role === "user" && Array.isArray(m.content) && !m.content.some((b) => b.type === "tool_result")) break;
    inicio++;
  }
  return mensajes.slice(inicio);
}

export interface Entrada {
  texto?: string;
  imagen?: { base64: string; mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif" };
}

export interface Salida {
  respuesta: string;
  transferidoAHumano: boolean;
  motivoTransferencia?: string;
  /** Lo que pasó en ESTE turno y el equipo de la tienda debe saber (consulta nueva o transferencia). */
  avisoParaAsesor?: { tipo: "consulta" | "transferencia"; motivo: string };
}

export async function responder(idConversacion: string, entrada: Entrada): Promise<Salida> {
  const conv = obtenerConversacion(idConversacion);

  const contenido: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (entrada.imagen) {
    contenido.push({
      type: "image",
      source: { type: "base64", media_type: entrada.imagen.mediaType, data: entrada.imagen.base64 },
    });
  }
  contenido.push({
    type: "text",
    text: entrada.texto?.trim() || (entrada.imagen ? "(El cliente envió esta imagen sin texto.)" : "(mensaje vacío)"),
  });

  const historial = recortar([...conv.mensajes, { role: "user", content: contenido }]);
  const estabaTransferido = conv.estado.transferidoAHumano;
  const consultasAntes = conv.estado.consultasPendientes.length;

  const runner = client.beta.messages.toolRunner({
    model: MODEL,
    max_tokens: 4000,
    thread: false,
    max_iterations: 8,
    output_config: { effort: "low" }, // chat: respuestas rápidas y baratas
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // si el modelo rechaza la petición, el servidor reintenta con otro modelo
    cache_control: { type: "ephemeral" }, // cachea el prompt del sistema + herramientas
    system: SYSTEM_PROMPT,
    tools: crearHerramientas(conv.estado),
    messages: historial,
  });

  const final = await runner.runUntilDone();

  // Guardar el historial completo (incluye llamadas a herramientas) para el siguiente turno.
  const mensajes = [...runner.params.messages];
  const ultimo = mensajes[mensajes.length - 1];
  if (!(ultimo?.role === "assistant" && ultimo.content === final.content)) {
    mensajes.push({ role: "assistant", content: final.content });
  }
  conv.mensajes = mensajes;

  let respuesta = final.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();

  if (final.stop_reason === "refusal" || !respuesta) {
    respuesta = "Disculpe, no pude procesar su mensaje. Un asesor le escribirá en breve.";
  }

  let avisoParaAsesor: Salida["avisoParaAsesor"];
  if (!estabaTransferido && conv.estado.transferidoAHumano) {
    avisoParaAsesor = { tipo: "transferencia", motivo: conv.estado.motivoTransferencia ?? "" };
  } else if (conv.estado.consultasPendientes.length > consultasAntes) {
    avisoParaAsesor = { tipo: "consulta", motivo: conv.estado.consultasPendientes.at(-1)!.motivo };
  }

  return {
    respuesta,
    transferidoAHumano: conv.estado.transferidoAHumano,
    motivoTransferencia: conv.estado.motivoTransferencia,
    avisoParaAsesor,
  };
}
