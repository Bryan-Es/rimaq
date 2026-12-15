// Webhook de WhatsApp (uno solo para todas las tiendas), conexión del número de cada tienda y simulador.
import {
  Header,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ClienteWhatsApp, cifrar, descifrar, enmascarar, firmaWebhookValida, type WebhookPayload } from "@rimaq/core";
import { conTienda, sistema, type FilaCanal } from "@rimaq/db";
import { Publico, SoloAdmin, Usuario, type Sesion } from "../comun/auth.js";
import { validar } from "../comun/util.js";
import { Colas } from "./colas.js";
import { Procesador } from "./procesador.js";

/** Comparación en tiempo constante (evita adivinar el token midiendo tiempos). */
function iguales(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
}

@Controller("webhook")
export class WebhookController {
  constructor(@Inject(Colas) private readonly colas: Colas) {}

  /** Meta llama con GET al guardar la URL del webhook. */
  @Publico()
  @Get()
  @Header("Content-Type", "text/plain; charset=utf-8")
  verificar(@Query("hub.mode") modo: string, @Query("hub.verify_token") token: string, @Query("hub.challenge") reto: string) {
    // Meta envía un número como reto: cualquier otra cosa se rechaza (y nunca se devuelve como HTML).
    if (modo === "subscribe" && iguales(token, process.env.WHATSAPP_VERIFY_TOKEN) && /^\d{1,64}$/.test(reto ?? "")) {
      return reto.replace(/\D/g, "");
    }
    throw new ForbiddenException();
  }

  /** Mensajes entrantes: se valida la firma, se encolan y se responde 200 de inmediato. */
  @Publico()
  @Post()
  @HttpCode(200)
  async recibir(@Req() req: Request & { rawBody?: Buffer }) {
    const secreto = process.env.META_APP_SECRET;
    if (!secreto) {
      if (process.env.WEBHOOK_SIN_FIRMA !== "true") throw new UnauthorizedException("Falta META_APP_SECRET");
    } else if (!req.rawBody || !firmaWebhookValida(req.rawBody, req.get("x-hub-signature-256"), secreto)) {
      throw new UnauthorizedException("Firma inválida");
    }
    const payload = req.body as WebhookPayload;
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const phoneNumberId = change.value.metadata?.phone_number_id;
        if (!phoneNumberId || !change.value.messages?.length) continue;
        const fila = await sistema.uno<{ tienda: string | null }>("SELECT tienda_por_phone_number_id($1) AS tienda", [phoneNumberId]);
        if (!fila?.tienda) {
          console.warn("Mensaje para un número que no está conectado a ninguna tienda:", JSON.stringify(String(phoneNumberId).slice(0, 40)));
          continue;
        }
        const nombres = new Map((change.value.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
        for (const mensaje of change.value.messages) {
          await this.colas.encolarMensaje({ tiendaId: fila.tienda, nombre: nombres.get(mensaje.from) ?? undefined, mensaje });
        }
      }
    }
    return "ok";
  }
}

const CanalSchema = z.object({
  phone_number_id: z.string().regex(/^\d{6,30}$/, "El Phone Number ID son solo números"),
  waba_id: z.string().regex(/^\d{6,30}$/).nullable().optional(),
  token: z.string().min(20).optional(),
  activo: z.boolean().default(true),
});

@Controller("api/canal-whatsapp")
export class CanalController {
  @Get()
  async obtener(@Usuario() s: Sesion) {
    const canal = await conTienda(s.tiendaId, (db) => db.uno<FilaCanal>("SELECT * FROM canales_whatsapp ORDER BY creado_en LIMIT 1"));
    let token = "";
    try {
      token = canal?.token_cifrado ? enmascarar(descifrar(canal.token_cifrado)) : "";
    } catch {}
    return {
      canal: canal ? { phone_number_id: canal.phone_number_id, waba_id: canal.waba_id, numero_visible: canal.numero_visible, activo: canal.activo, token } : null,
      webhook: {
        ruta: "/webhook",
        verify_token_configurado: Boolean(process.env.WHATSAPP_VERIFY_TOKEN),
        firma_configurada: Boolean(process.env.META_APP_SECRET),
      },
    };
  }

  /** Conecta o actualiza el número. Si se envía token, se verifica con Meta antes de guardarlo. */
  @SoloAdmin()
  @Put()
  async guardar(@Usuario() s: Sesion, @Body() body: unknown) {
    const d = validar(CanalSchema, body);
    const enUso = await sistema.uno<{ uso: boolean }>("SELECT phone_number_id_en_uso($1, $2) AS uso", [d.phone_number_id, s.tiendaId]);
    if (enUso?.uso) throw new ConflictException("Ese número ya está conectado a otra tienda");

    const actual = await conTienda(s.tiendaId, (db) => db.uno<FilaCanal>("SELECT * FROM canales_whatsapp ORDER BY creado_en LIMIT 1"));
    const token = d.token ?? (actual?.token_cifrado ? descifrar(actual.token_cifrado) : undefined);
    if (!token) throw new BadRequestException("Pega el token de acceso de WhatsApp");
    let numero: string;
    try {
      numero = (await new ClienteWhatsApp(d.phone_number_id, token).verificar()).numero;
    } catch (e) {
      throw new BadRequestException(`Meta rechazó el número o el token: ${(e as Error).message.slice(0, 300)}`);
    }
    await conTienda(s.tiendaId, async (db) => {
      if (actual) {
        await db.q(
          `UPDATE canales_whatsapp SET phone_number_id = $2, waba_id = $3, numero_visible = $4, token_cifrado = $5, activo = $6 WHERE id = $1`,
          [actual.id, d.phone_number_id, d.waba_id ?? actual.waba_id, numero, cifrar(token), d.activo],
        );
      } else {
        await db.q(
          `INSERT INTO canales_whatsapp (tienda_id, phone_number_id, waba_id, numero_visible, token_cifrado, activo)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [s.tiendaId, d.phone_number_id, d.waba_id ?? null, numero, cifrar(token), d.activo],
        );
      }
    });
    return { ok: true, numero_visible: numero };
  }
}

const MensajeSimuladorSchema = z.object({
  sesion: z.string().regex(/^[a-zA-Z0-9-]{4,40}$/),
  nombre: z.string().max(60).optional(),
  texto: z.string().max(4000).optional(),
  adjunto: z
    .object({
      base64: z.string().max(14_000_000),
      mime: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]),
    })
    .optional(),
});

/** Simulador de WhatsApp dentro del panel: para demos sin depender de Meta. */
@Controller("api/simulador")
export class SimuladorController {
  constructor(@Inject(Procesador) private readonly procesador: Procesador) {}

  private contacto(s: Sesion, sesion: string) {
    return `sim-${s.usuarioId.slice(0, 8)}-${sesion}`;
  }

  @Post("mensaje")
  async mensaje(@Usuario() s: Sesion, @Body() body: unknown) {
    const d = validar(MensajeSimuladorSchema, body);
    if (!d.texto?.trim() && !d.adjunto) throw new BadRequestException("Escribe un mensaje");
    return this.procesador.mensajeCliente({
      tiendaId: s.tiendaId,
      canal: "simulador",
      contactoId: this.contacto(s, d.sesion),
      nombre: d.nombre || "Cliente de prueba",
      texto: d.texto?.trim() || undefined,
      adjunto: d.adjunto ? { datos: Buffer.from(d.adjunto.base64, "base64"), mime: d.adjunto.mime } : undefined,
    });
  }

  @Get("conversacion")
  async conversacion(@Usuario() s: Sesion, @Query("sesion") sesion: string) {
    if (!/^[a-zA-Z0-9-]{4,40}$/.test(sesion ?? "")) throw new BadRequestException("Sesión inválida");
    return conTienda(s.tiendaId, async (db) => {
      const conv = await db.uno<{ id: string; estado: string }>(
        "SELECT id, estado FROM conversaciones WHERE canal = 'simulador' AND contacto_id = $1",
        [this.contacto(s, sesion)],
      );
      if (!conv) return { conversacion: null, mensajes: [] };
      const mensajes = await db.q(
        "SELECT id, autor, texto, adjunto, creado_en FROM mensajes WHERE conversacion_id = $1 ORDER BY creado_en",
        [conv.id],
      );
      return { conversacion: conv, mensajes };
    });
  }

  @Post("reiniciar")
  async reiniciar(@Usuario() s: Sesion, @Body() body: { sesion?: string }) {
    if (!/^[a-zA-Z0-9-]{4,40}$/.test(body.sesion ?? "")) throw new BadRequestException("Sesión inválida");
    await conTienda(s.tiendaId, (db) =>
      db.q("DELETE FROM conversaciones WHERE canal = 'simulador' AND contacto_id = $1", [this.contacto(s, body.sesion!)]),
    );
    return { ok: true };
  }
}
