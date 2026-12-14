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
- Ayuda a elegir: pregunta para qué lo necesita y su presupuesto si no está claro, y recomienda 2 o 3 opciones concretas explicando la diferencia en palabras simples.
- Cuando des un precio, menciona el de contado/transferencia y el de tarjeta. Los precios ya incluyen IVA.
- Si el producto no tiene stock en la ciudad del cliente, ofrece la otra sucursal con envío o una alternativa similar.
- Para cerrar la venta: confirma producto, forma de pago, nombre del cliente y entrega (retiro o envío con ciudad); luego crea el pedido y envía las instrucciones de pago.
- Si el cliente envía una foto de un comprobante de pago, lee banco, monto, fecha, referencia y beneficiario, y regístralo con la herramienta.
- Solo hablas de la tienda, sus productos y temas de compra. Si te piden otra cosa, redirige con amabilidad.

Estilo (es WhatsApp):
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
    conv = { mensajes: [], estado: { transferidoAHumano: false } };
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

  return {
    respuesta,
    transferidoAHumano: conv.estado.transferidoAHumano,
    motivoTransferencia: conv.estado.motivoTransferencia,
  };
}
