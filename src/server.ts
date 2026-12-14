import "dotenv/config";
import express from "express";
import path from "node:path";
import { cargarCatalogo } from "./catalog.js";

const archivoCatalogo = process.env.CATALOG_FILE ?? "data/catalogo.csv";
const total = await cargarCatalogo(archivoCatalogo);
console.log(`Catálogo cargado: ${total} productos desde ${archivoCatalogo}`);

// Se importa después de cargar el catálogo porque el prompt del sistema lo usa.
const { responder, reiniciarConversacion, obtenerConversacion } = await import("./agent.js");
const wa = await import("./whatsapp.js");

const app = express();
app.use(express.json({ limit: "10mb", verify: (req, _res, buf) => ((req as unknown as { rawBody: Buffer }).rawBody = buf) }));
app.use(express.static(path.resolve("public")));

// ---------- Simulador web (para demos sin WhatsApp) ----------
app.post("/api/chat", async (req, res) => {
  const { sesion, texto, imagenBase64, mediaType } = req.body ?? {};
  if (!sesion) return res.status(400).json({ error: "Falta sesion" });
  try {
    const salida = await responder(`web:${sesion}`, {
      texto,
      imagen: imagenBase64 ? { base64: imagenBase64, mediaType } : undefined,
    });
    res.json(salida);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: (e as Error).message });
  }
});

app.post("/api/reiniciar", (req, res) => {
  reiniciarConversacion(`web:${req.body?.sesion}`);
  res.json({ ok: true });
});

// ---------- Webhook de WhatsApp ----------
// 1) Verificación: Meta llama con GET al guardar la URL del webhook.
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const tokenRecibido = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && tokenRecibido === process.env.WHATSAPP_VERIFY_TOKEN) {
    console.log("Webhook verificado por Meta");
    return res.status(200).send(String(challenge));
  }
  res.sendStatus(403);
});

const procesados = new Set<string>(); // Meta puede reenviar el mismo mensaje
const colas = new Map<string, Promise<void>>(); // un mensaje a la vez por cliente

// 2) Mensajes entrantes: responder 200 de inmediato y procesar en segundo plano.
app.post("/webhook", (req, res) => {
  if (!wa.firmaValida((req as unknown as { rawBody: Buffer }).rawBody, req.get("x-hub-signature-256"))) {
    return res.sendStatus(401);
  }
  res.sendStatus(200);

  const payload = req.body as import("./whatsapp.js").WebhookPayload;
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const phoneNumberId = change.value.metadata?.phone_number_id;
      for (const msg of change.value.messages ?? []) {
        if (!phoneNumberId || procesados.has(msg.id)) continue;
        procesados.add(msg.id);
        const anterior = colas.get(msg.from) ?? Promise.resolve();
        const siguiente = anterior.then(() => manejarMensaje(phoneNumberId, msg)).catch((e) => console.error(e));
        colas.set(msg.from, siguiente);
      }
    }
  }
});

async function manejarMensaje(phoneNumberId: string, msg: import("./whatsapp.js").MensajeEntrante) {
  const id = `wa:${msg.from}`;
  console.log(`<- ${msg.from} [${msg.type}] ${msg.text?.body ?? msg.image?.caption ?? ""}`);
  await wa.marcarLeido(phoneNumberId, msg.id);

  const texto = msg.text?.body ?? msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title;
  if (texto?.trim().toLowerCase() === "/reiniciar") {
    reiniciarConversacion(id);
    return wa.enviarTexto(phoneNumberId, msg.from, "Conversación reiniciada.");
  }

  // Si ya pasó a un asesor humano, el bot no responde (el asesor contesta desde su WhatsApp/inbox).
  if (obtenerConversacion(id).estado.transferidoAHumano) {
    console.log(`   (conversación con asesor humano, el bot no responde)`);
    return;
  }

  let imagen;
  if (msg.type === "image" && msg.image) {
    const media = await wa.descargarMedia(msg.image.id);
    imagen = { base64: media.base64, mediaType: media.mimeType as "image/jpeg" };
  } else if (msg.type !== "text" && msg.type !== "interactive") {
    return wa.enviarTexto(
      phoneNumberId,
      msg.from,
      "Por ahora solo puedo leer mensajes de texto e imágenes. ¿Me lo puede escribir, por favor?",
    );
  }

  const salida = await responder(id, { texto: texto ?? msg.image?.caption, imagen });
  console.log(`-> ${msg.from}: ${salida.respuesta.replace(/\n/g, " ")}`);
  if (salida.transferidoAHumano) console.log(`   ⚠️  Transferido a humano: ${salida.motivoTransferencia}`);
  await wa.enviarTexto(phoneNumberId, msg.from, salida.respuesta);
}

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`Simulador:  http://localhost:${port}`);
  console.log(`Webhook:    http://localhost:${port}/webhook  (expónlo con un túnel HTTPS para Meta)`);
});
