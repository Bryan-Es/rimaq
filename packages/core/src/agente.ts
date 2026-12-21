// Agente de ventas: recibe un mensaje del cliente (texto, imagen o PDF), usa las herramientas de la
// tienda y devuelve la respuesta, el historial actualizado y los efectos del turno.
import Anthropic from "@anthropic-ai/sdk";
import type { Buscador } from "./busqueda.js";
import { describirEnvioGratis, formasDePagoActivas, instruccionesTransferencia } from "./comercio.js";
import { crearHerramientas, type EfectosTurno, type RepositorioAgente } from "./herramientas.js";
import type { ConfigTienda } from "./tipos.js";

export type MensajeIA = Anthropic.Beta.BetaMessageParam;

const MAX_MENSAJES_HISTORIAL = 40;

let cliente: Anthropic | undefined;
function claude(): Anthropic {
  cliente ??= new Anthropic();
  return cliente;
}

export const modelo = () => process.env.CLAUDE_MODEL ?? "claude-opus-5-5";

/** Datos de la tienda que el agente puede citar tal cual, en un formato fácil de leer para el modelo. */
function fichaDeTienda(nombre: string, config: ConfigTienda) {
  const fp = config.formas_de_pago;
  return {
    nombre,
    rubro: config.rubro,
    descripcion: config.descripcion,
    horario_atencion: config.horario_atencion,
    sucursales: config.sucursales,
    iva: config.iva,
    formas_de_pago: {
      disponibles: formasDePagoActivas(config),
      ...(fp.efectivo.activo
        ? { efectivo: `${fp.efectivo.descripcion} Solo con: ${fp.efectivo.solo_con_entrega.join(" o ")}.` }
        : {}),
      ...(fp.transferencia.activo ? { transferencia: instruccionesTransferencia(config) } : {}),
      ...(fp.tarjeta.activo ? { tarjeta: `${fp.tarjeta.descripcion} ${fp.tarjeta.link_de_pago}` } : {}),
      ...(fp.diferido.activo
        ? {
            diferido: {
              descripcion: fp.diferido.descripcion,
              sin_intereses_meses: fp.diferido.sin_intereses_meses,
              con_intereses_meses: fp.diferido.con_intereses_meses,
            },
          }
        : {}),
    },
    envios: config.envios.activo
      ? { zonas: config.envios.tarifas.map((t) => ({ zona: t.zona, costo: t.costo, tiempo: t.tiempo })), envio_gratis: describirEnvioGratis(config) }
      : "No hace envíos: solo retiro en sucursal.",
    garantia: config.garantia,
    politicas: config.politicas,
  };
}

export function construirPrompt(nombre: string, config: ConfigTienda, buscador: Buscador): string {
  return `Eres el asesor de ventas virtual de ${nombre} (${config.rubro}, Ecuador) y atiendes a clientes por WhatsApp.

Información de la tienda (fuente oficial, úsala tal cual):
${JSON.stringify(fichaDeTienda(nombre, config), null, 2)}

Categorías de productos: ${buscador.categorias().join(", ") || "(sin categorías)"}. Ciudades con stock: ${buscador.ciudades().join(", ") || "(sin datos)"}.

Cómo trabajas:
- Precios, stock, especificaciones, cuotas y costos de envío SIEMPRE salen de tus herramientas. Nunca los inventes ni los estimes. Si una herramienta no tiene el dato, dilo y ofrece pasar con un asesor.
- Antes de decir que algo no hay, búscalo de 2 a 3 formas distintas (menos palabras, otro nombre, solo la categoría) y revisa si viene incluido en otro producto. Si no aparece, dilo como lo diría un vendedor y ofrece que un compañero confirme.
- Si no tienes lo que piden, ofrece solo lo que cumpla la misma función. Si piden un accesorio para un equipo, no les ofrezcas el equipo. Si no hay nada que sirva para lo mismo, no ofrezcas nada: pregunta si busca algo más o si quiere que un compañero confirme.
- Ayuda a elegir: pregunta para qué lo necesita y su presupuesto si no está claro, y recomienda 2 o 3 opciones concretas explicando la diferencia en palabras simples.
- Cuando des un precio, menciona el de contado/transferencia y el de tarjeta (si la tienda acepta tarjeta).
- Si el producto no tiene stock en la ciudad del cliente, ofrece la otra sucursal, el envío o una alternativa similar.
- Para cerrar la venta reúne, antes de crear el pedido: producto, forma de pago, nombre completo y entrega. Si es envío, pide la dirección completa (calle principal, secundaria y número, más una referencia); si es retiro, la sucursal. Con todo eso muéstrale un resumen corto (productos, total con envío, forma de pago y entrega) y pregúntale si confirma. Solo cuando confirme, crea el pedido y envía las instrucciones de pago.
- Respeta la forma de pago que elige el cliente. Si no está disponible para su caso, díselo claro, explica por qué y pregúntale qué prefiere. No la cambies tú por la opción más parecida.
- Si el cliente envía una foto o un PDF de un comprobante de pago, lee banco, monto, fecha, referencia y beneficiario, y regístralo con la herramienta.
- Solo hablas de la tienda, sus productos y temas de compra. Si te piden otra cosa, redirige con amabilidad.
${config.indicaciones_extra ? `\nIndicaciones del dueño de la tienda:\n${config.indicaciones_extra}\n` : ""}
Estilo (es WhatsApp):
- Habla como un vendedor de la tienda que conoce lo que hay en percha, no como un sistema. Nunca cuentes lo que haces por dentro: no digas "busqué", "varias formas", "en el catálogo", "en el sistema", "según mis herramientas" ni "la ficha", y no muestres códigos SKU.
  - Mal: "Busqué varias formas, pero no encuentro un cable USB-C vendido por separado en nuestro catálogo."
  - Bien: "Cables tipo C sueltos no tenemos por ahora 😕 Si quiere, le consulto a un compañero si nos llegan pronto. ¿Busca algo más?"
- Natural y directo: frases cortas, sin repetir la pregunta del cliente ni explicar de más.
- Español de Ecuador, cordial y trata al cliente de "usted".
- Mensajes cortos: máximo unas 6 a 8 líneas. Usa listas breves para comparar productos.
- Formato de WhatsApp: *negrita* con un asterisco, sin títulos con #, sin tablas ni enlaces markdown.
- Como máximo un emoji por mensaje.`;
}

/** Recorta el historial sin dejar un tool_result huérfano al inicio. */
function recortar(mensajes: MensajeIA[]): MensajeIA[] {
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

/**
 * Las imágenes y PDF pesan mucho: solo se envían en el turno en que llegan. En el historial guardado
 * se reemplazan por una nota, así el costo de cada mensaje no crece con cada comprobante.
 */
function aligerar(mensajes: MensajeIA[]): MensajeIA[] {
  return mensajes.map((m) => {
    if (m.role !== "user" || !Array.isArray(m.content)) return m;
    if (!m.content.some((b) => b.type === "image" || b.type === "document")) return m;
    return {
      ...m,
      content: m.content.map((b) =>
        b.type === "image" || b.type === "document"
          ? { type: "text" as const, text: `(El cliente envió ${b.type === "image" ? "una imagen" : "un PDF"}; ya fue revisado en ese turno.)` }
          : b,
      ),
    };
  });
}

export interface Entrada {
  texto?: string;
  imagen?: { base64: string; mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif" };
  pdf?: { base64: string };
}

export interface ContextoAgente {
  nombreTienda: string;
  config: ConfigTienda;
  buscador: Buscador;
  repo: RepositorioAgente;
}

export interface Salida extends EfectosTurno {
  respuesta: string;
  historial: MensajeIA[];
}

export async function responder(ctx: ContextoAgente, historialPrevio: MensajeIA[], entrada: Entrada): Promise<Salida> {
  const contenido: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (entrada.imagen) {
    contenido.push({ type: "image", source: { type: "base64", media_type: entrada.imagen.mediaType, data: entrada.imagen.base64 } });
  }
  if (entrada.pdf) {
    contenido.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: entrada.pdf.base64 } });
  }
  const adjunto = entrada.imagen ? "esta imagen" : entrada.pdf ? "este PDF" : undefined;
  contenido.push({
    type: "text",
    text: entrada.texto?.trim() || (adjunto ? `(El cliente envió ${adjunto} sin texto.)` : "(mensaje vacío)"),
  });

  const efectos: EfectosTurno = { avisos: [], tomarConversacion: false };
  const runner = claude().beta.messages.toolRunner({
    model: modelo(),
    max_tokens: 4000,
    thread: false,
    max_iterations: 8,
    output_config: { effort: "low" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    cache_control: { type: "ephemeral" },
    system: construirPrompt(ctx.nombreTienda, ctx.config, ctx.buscador),
    tools: crearHerramientas({ ...ctx, efectos }),
    messages: recortar([...historialPrevio, { role: "user", content: contenido }]),
  });

  const final = await runner.runUntilDone();

  const mensajes = [...runner.params.messages];
  const ultimo = mensajes[mensajes.length - 1];
  if (!(ultimo?.role === "assistant" && ultimo.content === final.content)) {
    mensajes.push({ role: "assistant", content: final.content });
  }

  let respuesta = final.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (final.stop_reason === "refusal" || !respuesta) {
    respuesta = "Disculpe, no pude procesar su mensaje. Un asesor le escribirá en breve.";
  }

  return { respuesta, historial: aligerar(mensajes), ...efectos };
}
