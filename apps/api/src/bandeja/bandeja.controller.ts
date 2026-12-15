// Bandeja de conversaciones, avisos, pedidos y comprobantes del panel, más los eventos en vivo.
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  Sse,
} from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import { ErrorGraph } from "@rimaq/core";
import { conTienda, type FilaConversacion, type FilaPedido } from "@rimaq/db";
import { Usuario, type Sesion } from "../comun/auth.js";
import { Eventos } from "../comun/eventos.js";
import { validar } from "../comun/util.js";
import { Procesador } from "../mensajeria/procesador.js";

const UUID = /^[0-9a-f-]{36}$/i;
function id(valor: string): string {
  if (!UUID.test(valor)) throw new NotFoundException();
  return valor;
}

const VENTANA_MS = 24 * 60 * 60 * 1000;

@Controller("api")
export class BandejaController {
  constructor(
    @Inject(Procesador) private readonly procesador: Procesador,
    @Inject(Eventos) private readonly eventos: Eventos,
  ) {}

  @Sse("eventos")
  eventosEnVivo(@Usuario() s: Sesion) {
    return this.eventos.deTienda(s.tiendaId);
  }

  @Get("resumen")
  async resumen(@Usuario() s: Sesion) {
    return conTienda(s.tiendaId, (db) =>
      db.uno(
        `SELECT
           (SELECT count(*)::int FROM conversaciones WHERE necesita_atencion) AS necesitan_atencion,
           (SELECT count(*)::int FROM conversaciones WHERE estado = 'asesor') AS con_asesor,
           (SELECT count(*)::int FROM conversaciones WHERE estado = 'asesor' AND asignada_a = $1) AS mias,
           (SELECT count(*)::int FROM conversaciones WHERE actualizado_en > now() - interval '24 hours') AS activas_24h,
           (SELECT count(*)::int FROM pedidos WHERE estado IN ('pendiente_pago', 'comprobante_recibido')) AS pedidos_por_cobrar,
           (SELECT count(*)::int FROM comprobantes WHERE estado = 'pendiente') AS comprobantes_por_revisar,
           (SELECT coalesce(sum(total), 0)::float FROM pedidos WHERE estado IN ('pagado', 'despachado', 'entregado')
              AND creado_en > date_trunc('month', now())) AS ventas_mes,
           (SELECT count(*)::int FROM productos WHERE activo) AS productos`,
        [s.usuarioId],
      ),
    );
  }

  // ---------- Conversaciones ----------

  @Get("conversaciones")
  async listar(@Usuario() s: Sesion, @Query("filtro") filtro = "todas", @Query("q") q = "") {
    const condiciones: Record<string, string> = {
      atencion: "c.necesita_atencion",
      asesor: "c.estado = 'asesor'",
      mias: "c.asignada_a = $1",
      bot: "c.estado = 'bot'",
      todas: "true",
    };
    const donde = condiciones[filtro] ?? "true";
    return conTienda(s.tiendaId, (db) =>
      db.q(
        `SELECT c.id, c.canal, c.contacto_id, c.contacto_nombre, c.estado, c.asignada_a, u.nombre AS asignada_nombre,
                c.necesita_atencion, c.motivo_atencion, c.actualizado_en, c.ultimo_mensaje_cliente_en,
                m.texto AS ultimo_texto, m.autor AS ultimo_autor
         FROM conversaciones c
         LEFT JOIN usuarios u ON u.id = c.asignada_a
         LEFT JOIN LATERAL (SELECT texto, autor FROM mensajes WHERE conversacion_id = c.id ORDER BY creado_en DESC LIMIT 1) m ON true
         WHERE $1::uuid IS NOT NULL AND ${donde} AND ($2 = '' OR c.contacto_nombre ILIKE '%' || $2 || '%' OR c.contacto_id ILIKE '%' || $2 || '%')
         ORDER BY c.necesita_atencion DESC, c.actualizado_en DESC LIMIT 200`,
        [s.usuarioId, q.trim()],
      ),
    );
  }

  @Get("conversaciones/:id")
  async detalle(@Usuario() s: Sesion, @Param("id") cid: string) {
    return conTienda(s.tiendaId, async (db) => {
      const conversacion = await db.uno(
        `SELECT c.id, c.canal, c.contacto_id, c.contacto_nombre, c.estado, c.asignada_a, u.nombre AS asignada_nombre,
                c.necesita_atencion, c.motivo_atencion, c.ultimo_mensaje_cliente_en, c.creado_en
         FROM conversaciones c LEFT JOIN usuarios u ON u.id = c.asignada_a WHERE c.id = $1`,
        [id(cid)],
      );
      if (!conversacion) throw new NotFoundException("Conversación no encontrada");
      const [mensajes, pedidos, avisos] = await Promise.all([
        db.q(
          `SELECT m.id, m.autor, m.texto, m.adjunto, m.creado_en, u.nombre AS usuario_nombre
           FROM mensajes m LEFT JOIN usuarios u ON u.id = m.usuario_id WHERE m.conversacion_id = $1 ORDER BY m.creado_en`,
          [cid],
        ),
        db.q("SELECT id, numero, total, estado, forma_pago, creado_en FROM pedidos WHERE conversacion_id = $1 ORDER BY creado_en DESC", [cid]),
        db.q("SELECT id, tipo, motivo, atendido, notificaciones, creado_en FROM avisos WHERE conversacion_id = $1 ORDER BY creado_en DESC", [cid]),
      ]);
      return { conversacion, mensajes, pedidos, avisos };
    });
  }

  private async cambiar(s: Sesion, cid: string, sql: string, params: unknown[], nota: string) {
    await conTienda(s.tiendaId, async (db) => {
      const r = await db.q(`UPDATE conversaciones SET ${sql}, actualizado_en = now() WHERE id = $1 RETURNING id`, [id(cid), ...params]);
      if (r.length === 0) throw new NotFoundException("Conversación no encontrada");
      await db.q("INSERT INTO mensajes (tienda_id, conversacion_id, autor, usuario_id, texto) VALUES ($1, $2, 'sistema', $3, $4)", [
        s.tiendaId,
        cid,
        s.usuarioId,
        nota,
      ]);
    });
    this.eventos.emitir(s.tiendaId, "conversacion", { id: cid });
    return { ok: true };
  }

  /** Un asesor toma la conversación: el bot deja de responder. */
  @Post("conversaciones/:id/tomar")
  tomar(@Usuario() s: Sesion, @Param("id") cid: string) {
    return this.cambiar(s, cid, "estado = 'asesor', asignada_a = $2, necesita_atencion = false", [s.usuarioId], `${s.nombre} tomó la conversación`);
  }

  /** Devuelve la conversación al bot y marca sus avisos como atendidos. */
  @Post("conversaciones/:id/devolver")
  async devolver(@Usuario() s: Sesion, @Param("id") cid: string) {
    await conTienda(s.tiendaId, (db) =>
      db.q("UPDATE avisos SET atendido = true, atendido_por = $2 WHERE conversacion_id = $1 AND NOT atendido", [id(cid), s.usuarioId]),
    );
    return this.cambiar(s, cid, "estado = 'bot', necesita_atencion = false, motivo_atencion = NULL", [], `${s.nombre} devolvió la conversación al bot`);
  }

  @Post("conversaciones/:id/asignar")
  async asignar(@Usuario() s: Sesion, @Param("id") cid: string, @Body() body: unknown) {
    const d = validar(z.object({ usuario_id: z.uuid() }), body);
    const u = await conTienda(s.tiendaId, (db) => db.uno<{ nombre: string }>("SELECT nombre FROM usuarios WHERE id = $1 AND activo", [d.usuario_id]));
    if (!u) throw new BadRequestException("Usuario no encontrado");
    return this.cambiar(s, cid, "asignada_a = $2", [d.usuario_id], `${s.nombre} asignó la conversación a ${u.nombre}`);
  }

  @Post("conversaciones/:id/atendida")
  async atendida(@Usuario() s: Sesion, @Param("id") cid: string) {
    await conTienda(s.tiendaId, (db) =>
      db.q("UPDATE avisos SET atendido = true, atendido_por = $2 WHERE conversacion_id = $1 AND NOT atendido", [id(cid), s.usuarioId]),
    );
    return this.cambiar(s, cid, "necesita_atencion = false", [], `${s.nombre} marcó los avisos como atendidos`);
  }

  /** El asesor responde desde el panel. Si el bot tenía la conversación, el asesor la toma. */
  @Post("conversaciones/:id/responder")
  async responder(@Usuario() s: Sesion, @Param("id") cid: string, @Body() body: unknown) {
    const d = validar(z.object({ texto: z.string().trim().min(1).max(4000) }), body);
    const conv = await conTienda(s.tiendaId, (db) =>
      db.uno<FilaConversacion>("SELECT canal, contacto_id, estado, ultimo_mensaje_cliente_en FROM conversaciones WHERE id = $1", [id(cid)]),
    );
    if (!conv) throw new NotFoundException("Conversación no encontrada");
    if (conv.canal === "whatsapp") {
      const ultimo = conv.ultimo_mensaje_cliente_en ? new Date(conv.ultimo_mensaje_cliente_en).getTime() : 0;
      if (Date.now() - ultimo > VENTANA_MS) {
        throw new BadRequestException(
          "Pasaron más de 24 horas desde el último mensaje del cliente: WhatsApp solo permite escribirle con una plantilla aprobada.",
        );
      }
      try {
        await this.procesador.enviarAlCliente(s.tiendaId, conv, d.texto);
      } catch (e) {
        throw new BadRequestException(e instanceof ErrorGraph ? `WhatsApp rechazó el mensaje: ${e.message.slice(0, 200)}` : (e as Error).message);
      }
    }
    await conTienda(s.tiendaId, (db) =>
      Promise.all([
        db.q("INSERT INTO mensajes (tienda_id, conversacion_id, autor, usuario_id, texto) VALUES ($1, $2, 'asesor', $3, $4)", [
          s.tiendaId,
          cid,
          s.usuarioId,
          d.texto,
        ]),
        db.q(
          `UPDATE conversaciones SET estado = 'asesor', asignada_a = COALESCE(asignada_a, $2), necesita_atencion = false,
             actualizado_en = now() WHERE id = $1`,
          [cid, s.usuarioId],
        ),
      ]),
    );
    this.eventos.emitir(s.tiendaId, "conversacion", { id: cid });
    return { ok: true };
  }

  @Get("avisos")
  async avisos(@Usuario() s: Sesion, @Query("pendientes") pendientes = "true") {
    return conTienda(s.tiendaId, (db) =>
      db.q(
        `SELECT a.id, a.conversacion_id, a.tipo, a.motivo, a.atendido, a.notificaciones, a.creado_en,
                c.contacto_nombre, c.contacto_id, c.canal
         FROM avisos a JOIN conversaciones c ON c.id = a.conversacion_id
         WHERE ($1::boolean = false OR NOT a.atendido) ORDER BY a.creado_en DESC LIMIT 100`,
        [pendientes === "true"],
      ),
    );
  }

  @Post("avisos/:id/atendido")
  async avisoAtendido(@Usuario() s: Sesion, @Param("id") aid: string) {
    await conTienda(s.tiendaId, (db) => db.q("UPDATE avisos SET atendido = true, atendido_por = $2 WHERE id = $1", [id(aid), s.usuarioId]));
    this.eventos.emitir(s.tiendaId, "aviso", { id: aid, atendido: true });
    return { ok: true };
  }

  /** Imagen o PDF que envió un cliente (mensaje o comprobante). */
  @Get("adjuntos/:origen/:id")
  async adjunto(@Usuario() s: Sesion, @Param("origen") origen: string, @Param("id") aid: string, @Res() res: Response) {
    const tabla = origen === "comprobante" ? "comprobantes" : origen === "mensaje" ? "mensajes" : undefined;
    if (!tabla) throw new NotFoundException();
    const fila = await conTienda(s.tiendaId, (db) =>
      db.uno<{ adjunto: { mime: string; ruta: string } | null }>(`SELECT adjunto FROM ${tabla} WHERE id = $1`, [id(aid)]),
    );
    if (!fila?.adjunto) throw new NotFoundException("Adjunto no encontrado");
    const datos = await this.procesador.leerAdjunto(fila.adjunto.ruta);
    res.setHeader("Content-Type", fila.adjunto.mime);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(datos);
  }

  // ---------- Pedidos ----------

  @Get("pedidos")
  async pedidos(@Usuario() s: Sesion, @Query("estado") estado = "", @Query("q") q = "") {
    return conTienda(s.tiendaId, (db) =>
      db.q(
        `SELECT p.id, p.numero, p.cliente_nombre, p.cliente_contacto, p.items, p.forma_pago, p.entrega, p.subtotal, p.envio,
                p.total, p.estado, p.creado_en, p.conversacion_id,
                (SELECT count(*)::int FROM comprobantes k WHERE k.pedido_id = p.id AND k.estado = 'pendiente') AS comprobantes_pendientes
         FROM pedidos p
         WHERE ($1 = '' OR p.estado = $1) AND ($2 = '' OR p.numero ILIKE '%' || $2 || '%' OR p.cliente_nombre ILIKE '%' || $2 || '%')
         ORDER BY p.creado_en DESC LIMIT 200`,
        [estado, q.trim()],
      ),
    );
  }

  @Get("pedidos/:id")
  async pedido(@Usuario() s: Sesion, @Param("id") pid: string) {
    return conTienda(s.tiendaId, async (db) => {
      const pedido = await db.uno<FilaPedido>("SELECT * FROM pedidos WHERE id = $1", [id(pid)]);
      if (!pedido) throw new NotFoundException("Pedido no encontrado");
      const comprobantes = await db.q(
        `SELECT k.*, u.nombre AS revisado_por_nombre FROM comprobantes k LEFT JOIN usuarios u ON u.id = k.revisado_por
         WHERE k.pedido_id = $1 ORDER BY k.creado_en DESC`,
        [pid],
      );
      return { pedido, comprobantes };
    });
  }

  @Patch("pedidos/:id")
  async actualizarPedido(@Usuario() s: Sesion, @Param("id") pid: string, @Body() body: unknown) {
    const d = validar(
      z.object({
        estado: z.enum(["pendiente_pago", "comprobante_recibido", "pagado", "despachado", "entregado", "cancelado"]).optional(),
        notas: z.string().max(2000).optional(),
        /** Total acordado por un asesor (p. ej. con descuento). Queda registrado en las notas. */
        total: z.number().positive().optional(),
        avisar_cliente: z.boolean().default(false),
      }),
      body,
    );
    const pedido = await conTienda(s.tiendaId, async (db) => {
      const actual = await db.uno<FilaPedido>("SELECT total, notas FROM pedidos WHERE id = $1", [id(pid)]);
      if (!actual) return undefined;
      let notas = d.notas ?? actual.notas;
      if (d.total !== undefined && d.total !== actual.total) {
        const linea = `${new Date().toLocaleDateString("es-EC")}: ${s.nombre} cambió el total de $${actual.total} a $${d.total}.`;
        notas = notas ? `${notas}\n${linea}` : linea;
      }
      return db.uno<FilaPedido>(
        `UPDATE pedidos SET estado = COALESCE($2, estado), notas = $3, total = COALESCE($4, total), actualizado_en = now()
         WHERE id = $1 RETURNING *`,
        [pid, d.estado ?? null, notas, d.total ?? null],
      );
    });
    if (!pedido) throw new NotFoundException("Pedido no encontrado");
    this.eventos.emitir(s.tiendaId, "pedido", { numero: pedido.numero });
    let aviso: string | undefined;
    if (d.avisar_cliente && d.estado) aviso = await this.avisarCliente(s, pedido, d.estado);
    return { ok: true, aviso_cliente: aviso };
  }

  /** Aprueba o rechaza un comprobante. Al aprobar, el pedido pasa a "pagado" y se avisa al cliente. */
  @Post("comprobantes/:id/revisar")
  async revisar(@Usuario() s: Sesion, @Param("id") kid: string, @Body() body: unknown) {
    const d = validar(z.object({ aprobado: z.boolean(), avisar_cliente: z.boolean().default(true) }), body);
    const pedido = await conTienda(s.tiendaId, async (db) => {
      const k = await db.uno<{ pedido_id: string }>(
        `UPDATE comprobantes SET estado = $2, revisado_por = $3, revisado_en = now() WHERE id = $1 RETURNING pedido_id`,
        [id(kid), d.aprobado ? "aprobado" : "rechazado", s.usuarioId],
      );
      if (!k) throw new NotFoundException("Comprobante no encontrado");
      return db.uno<FilaPedido>(
        `UPDATE pedidos SET estado = $2, actualizado_en = now() WHERE id = $1 RETURNING *`,
        [k.pedido_id, d.aprobado ? "pagado" : "pendiente_pago"],
      );
    });
    this.eventos.emitir(s.tiendaId, "pedido", { numero: pedido!.numero });
    const aviso = d.avisar_cliente ? await this.avisarCliente(s, pedido!, d.aprobado ? "pagado" : "comprobante_rechazado") : undefined;
    return { ok: true, aviso_cliente: aviso };
  }

  /** Escribe al cliente por su conversación cuando cambia su pedido. Devuelve un texto si no se pudo. */
  private async avisarCliente(s: Sesion, pedido: FilaPedido, estado: string): Promise<string | undefined> {
    const textos: Record<string, string> = {
      pagado: `✅ Confirmamos el pago de su pedido *${pedido.numero}* por $${pedido.total}. ¡Gracias por su compra!`,
      comprobante_rechazado: `No pudimos confirmar el pago de su pedido *${pedido.numero}*. ¿Nos puede enviar de nuevo el comprobante o revisar la transferencia, por favor?`,
      despachado: `📦 Su pedido *${pedido.numero}* ya fue despachado.`,
      entregado: `Su pedido *${pedido.numero}* figura como entregado. ¡Gracias por comprar con nosotros!`,
      cancelado: `Su pedido *${pedido.numero}* fue cancelado. Si tiene alguna duda, escríbanos por aquí.`,
    };
    const texto = textos[estado];
    if (!texto || !pedido.conversacion_id) return undefined;
    const conv = await conTienda(s.tiendaId, (db) =>
      db.uno<FilaConversacion>("SELECT canal, contacto_id, ultimo_mensaje_cliente_en FROM conversaciones WHERE id = $1", [pedido.conversacion_id]),
    );
    if (!conv) return undefined;
    try {
      if (conv.canal === "whatsapp") {
        const ultimo = conv.ultimo_mensaje_cliente_en ? new Date(conv.ultimo_mensaje_cliente_en).getTime() : 0;
        if (Date.now() - ultimo > VENTANA_MS) return "No se avisó al cliente: pasaron más de 24 h desde su último mensaje.";
        await this.procesador.enviarAlCliente(s.tiendaId, conv, texto);
      }
      await conTienda(s.tiendaId, (db) =>
        db.q("INSERT INTO mensajes (tienda_id, conversacion_id, autor, usuario_id, texto) VALUES ($1, $2, 'asesor', $3, $4)", [
          s.tiendaId,
          pedido.conversacion_id,
          s.usuarioId,
          texto,
        ]),
      );
      this.eventos.emitir(s.tiendaId, "conversacion", { id: pedido.conversacion_id });
      return undefined;
    } catch (e) {
      return `No se pudo avisar al cliente: ${(e as Error).message.slice(0, 200)}`;
    }
  }
}
