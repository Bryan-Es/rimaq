// Cliente mínimo de la WhatsApp Cloud API (Meta Graph API), con el token de cada tienda.
import crypto from "node:crypto";

const version = () => {
  const v = process.env.GRAPH_API_VERSION ?? "v25.0";
  if (!/^v\d{1,3}\.\d{1,3}$/.test(v)) throw new Error("GRAPH_API_VERSION inválida");
  return v;
};

const GRAPH = "https://graph.facebook.com";
/** Hosts de Meta desde los que se descargan los archivos de WhatsApp (el token solo se envía a estos). */
const HOSTS_MEDIA = [".fbsbx.com", ".facebook.com", ".fbcdn.net", ".whatsapp.net"];

/** Los IDs de Graph (número, media) son solo dígitos. */
function idGraph(id: string, que: string): string {
  if (!/^\d{1,30}$/.test(id)) throw new Error(`${que} inválido`);
  return id;
}

function urlDeMedia(url: string): string {
  const u = new URL(url);
  if (u.protocol !== "https:" || !HOSTS_MEDIA.some((h) => u.hostname.endsWith(h))) {
    throw new Error("URL de archivo de WhatsApp fuera de los dominios de Meta");
  }
  return u.toString();
}

export class ErrorGraph extends Error {
  constructor(
    readonly status: number,
    readonly codigo: number | undefined,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

export class ClienteWhatsApp {
  private readonly phoneNumberId: string;

  constructor(
    phoneNumberId: string,
    private readonly token: string,
  ) {
    this.phoneNumberId = idGraph(phoneNumberId, "Phone Number ID");
  }

  private async graph(rutaOUrl: string, init: RequestInit = {}): Promise<Response> {
    const url = rutaOUrl.startsWith("http") ? urlDeMedia(rutaOUrl) : `${GRAPH}/${version()}/${rutaOUrl}`;
    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
    if (!res.ok) {
      const texto = await res.text();
      let codigo: number | undefined;
      try {
        codigo = (JSON.parse(texto) as { error?: { code?: number } }).error?.code;
      } catch {}
      throw new ErrorGraph(res.status, codigo, `Graph API ${res.status}: ${texto.slice(0, 500)}`);
    }
    return res;
  }

  /** Envía texto (WhatsApp permite hasta 4096 caracteres por mensaje). Devuelve los ids de mensaje. */
  async enviarTexto(para: string, texto: string): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < texto.length; i += 4000) {
      const res = await this.graph(`${this.phoneNumberId}/messages`, {
        method: "POST",
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: para,
          type: "text",
          text: { preview_url: false, body: texto.slice(i, i + 4000) },
        }),
      });
      const datos = (await res.json()) as { messages?: { id: string }[] };
      if (datos.messages?.[0]) ids.push(datos.messages[0].id);
    }
    return ids;
  }

  /** Envía una plantilla aprobada (necesaria fuera de la ventana de 24 horas). */
  async enviarPlantilla(para: string, nombre: string, idioma: string, parametros: string[] = []): Promise<void> {
    await this.graph(`${this.phoneNumberId}/messages`, {
      method: "POST",
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: para,
        type: "template",
        template: {
          name: nombre,
          language: { code: idioma },
          ...(parametros.length
            ? { components: [{ type: "body", parameters: parametros.map((text) => ({ type: "text", text })) }] }
            : {}),
        },
      }),
    });
  }

  async marcarLeido(messageId: string): Promise<void> {
    await this.graph(`${this.phoneNumberId}/messages`, {
      method: "POST",
      body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: messageId }),
    }).catch((e: Error) => console.warn("No se pudo marcar como leído:", e.message));
  }

  async descargarMedia(mediaId: string): Promise<{ datos: Buffer; mime: string }> {
    const info = (await (await this.graph(idGraph(mediaId, "ID de archivo"))).json()) as { url: string; mime_type: string };
    const archivo = await this.graph(urlDeMedia(info.url));
    return { datos: Buffer.from(await archivo.arrayBuffer()), mime: info.mime_type.split(";")[0] };
  }

  /** Comprueba que el token sirve para este número; devuelve el número visible. */
  async verificar(): Promise<{ numero: string; nombre: string }> {
    const res = await this.graph(`${this.phoneNumberId}?fields=display_phone_number,verified_name`);
    const d = (await res.json()) as { display_phone_number: string; verified_name: string };
    return { numero: d.display_phone_number, nombre: d.verified_name };
  }
}

/** Verifica la firma X-Hub-Signature-256 que Meta envía en cada webhook. */
export function firmaWebhookValida(cuerpo: Buffer, firma: string | undefined, secreto: string): boolean {
  if (!firma?.startsWith("sha256=")) return false;
  const esperado = crypto.createHmac("sha256", secreto).update(cuerpo).digest("hex");
  const recibido = firma.slice("sha256=".length);
  return esperado.length === recibido.length && crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(recibido));
}

// Tipos mínimos del payload del webhook.
export interface MensajeEntrante {
  from: string;
  id: string;
  timestamp?: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type: string; caption?: string };
  document?: { id: string; mime_type: string; filename?: string; caption?: string };
  interactive?: { button_reply?: { title: string }; list_reply?: { title: string } };
  button?: { text: string };
}

export interface WebhookPayload {
  object?: string;
  entry?: {
    changes?: {
      field: string;
      value: {
        metadata?: { phone_number_id: string; display_phone_number?: string };
        contacts?: { profile?: { name?: string }; wa_id: string }[];
        messages?: MensajeEntrante[];
      };
    }[];
  }[];
}
