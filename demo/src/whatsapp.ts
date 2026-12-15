// Cliente mínimo de la WhatsApp Cloud API (Meta Graph API).
import crypto from "node:crypto";

const GRAPH = `https://graph.facebook.com/${process.env.GRAPH_API_VERSION ?? "v25.0"}`;

function token(): string {
  const t = process.env.WHATSAPP_TOKEN;
  if (!t) throw new Error("Falta WHATSAPP_TOKEN en .env");
  return t;
}

async function graph(pathOrUrl: string, init: RequestInit = {}): Promise<Response> {
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${GRAPH}/${pathOrUrl}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token()}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  if (!res.ok) {
    throw new Error(`Graph API ${res.status}: ${await res.text()}`);
  }
  return res;
}

/** Envía un mensaje de texto. WhatsApp permite hasta 4096 caracteres por mensaje. */
export async function enviarTexto(phoneNumberId: string, para: string, texto: string): Promise<void> {
  for (let i = 0; i < texto.length; i += 4000) {
    await graph(`${phoneNumberId}/messages`, {
      method: "POST",
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: para,
        type: "text",
        text: { preview_url: false, body: texto.slice(i, i + 4000) },
      }),
    });
  }
}

/** Marca el mensaje como leído (palomitas azules). */
export async function marcarLeido(phoneNumberId: string, messageId: string): Promise<void> {
  await graph(`${phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: messageId }),
  }).catch((e) => console.warn("No se pudo marcar como leído:", e.message));
}

/** Descarga una imagen o archivo enviado por el cliente. */
export async function descargarMedia(mediaId: string): Promise<{ base64: string; mimeType: string }> {
  const info = (await (await graph(mediaId)).json()) as { url: string; mime_type: string };
  const archivo = await graph(info.url);
  const buffer = Buffer.from(await archivo.arrayBuffer());
  return { base64: buffer.toString("base64"), mimeType: info.mime_type.split(";")[0] };
}

/** Verifica la firma X-Hub-Signature-256 que Meta envía en cada webhook. */
export function firmaValida(cuerpoCrudo: Buffer, firma: string | undefined): boolean {
  const secreto = process.env.META_APP_SECRET;
  // Sin la clave secreta no hay forma de saber si el mensaje viene de Meta: se rechaza.
  // Solo para pruebas locales se puede desactivar con WEBHOOK_SIN_FIRMA=true.
  if (!secreto) return process.env.WEBHOOK_SIN_FIRMA === "true";
  if (!firma?.startsWith("sha256=")) return false;
  const esperado = crypto.createHmac("sha256", secreto).update(cuerpoCrudo).digest("hex");
  const recibido = firma.slice("sha256=".length);
  return esperado.length === recibido.length && crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(recibido));
}

// Tipos mínimos del payload del webhook de WhatsApp.
export interface MensajeEntrante {
  from: string;
  id: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type: string; caption?: string };
  interactive?: { button_reply?: { title: string }; list_reply?: { title: string } };
}

export interface WebhookPayload {
  object?: string;
  entry?: {
    changes?: {
      field: string;
      value: {
        metadata?: { phone_number_id: string };
        contacts?: { profile?: { name?: string }; wa_id: string }[];
        messages?: MensajeEntrante[];
      };
    }[];
  }[];
}
