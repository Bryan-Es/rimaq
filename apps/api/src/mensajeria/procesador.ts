// Procesa cada mensaje de un cliente (de WhatsApp o del simulador): lo guarda, decide si responde
// el bot o si la conversación está con un asesor, aplica lo que el bot decidió (pedidos, avisos,
// transferencias) y avisa al panel en vivo.
import { Inject, Injectable } from "@nestjs/common";
import fs from "node:fs/promises";
import {
  generarNumeroPedido,
  responder,
  type Entrada,
  type MensajeIA,
  type RepositorioAgente,
} from "@rimaq/core";
import { conTienda, type FilaConversacion, type FilaPedido } from "@rimaq/db";
import { Eventos } from "../comun/eventos.js";
import { CatalogoService } from "../catalogo/catalogo.service.js";
import { Canales, guardarAdjunto, rutaAdjunto } from "./canales.js";
import { Notificaciones, type TipoAvisoEquipo } from "./notificaciones.js";

export interface MensajeDeCliente {
  tiendaId: string;
  canal: "whatsapp" | "simulador";
  contactoId: string;
  nombre?: string;
  texto?: string;
  adjunto?: { datos: Buffer; mime: string };
  /** Tipo de mensaje que no se puede leer (audio, video, ubicación...). */
  noSoportado?: string;
  waMessageId?: string;
}

export interface ResultadoMensaje {
  conversacionId?: string;
  respuesta?: string;
  enPausa: boolean;
  duplicado?: boolean;
}

const RESPUESTA_ERROR = "Disculpe, tuvimos un problema técnico para responderle. Un asesor le escribirá por aquí en breve 🙏";
const IMAGENES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;

@Injectable()
export class Procesador {
  /** Un mensaje a la vez por conversación, para que el historial no se mezcle. */
  private readonly cadenas = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(CatalogoService) private readonly catalogo: CatalogoService,
    @Inject(Eventos) private readonly eventos: Eventos,
    @Inject(Notificaciones) private readonly notificaciones: Notificaciones,
    @Inject(Canales) private readonly canales: Canales,
  ) {}

  private enOrden<T>(clave: string, fn: () => Promise<T>): Promise<T> {
    const anterior = this.cadenas.get(clave) ?? Promise.resolve();
    const actual = anterior.catch(() => {}).then(fn);
    this.cadenas.set(clave, actual);
    void actual.finally(() => {
      if (this.cadenas.get(clave) === actual) this.cadenas.delete(clave);
    });
    return actual;
  }

  mensajeCliente(m: MensajeDeCliente): Promise<ResultadoMensaje> {
    return this.enOrden(`${m.tiendaId}:${m.canal}:${m.contactoId}`, () => this.procesar(m));
  }

  private async procesar(m: MensajeDeCliente): Promise<ResultadoMensaje> {
    const adjunto = m.adjunto
      ? { tipo: m.adjunto.mime.startsWith("image/") ? "imagen" : "documento", mime: m.adjunto.mime, ruta: await guardarAdjunto(m.tiendaId, m.adjunto.datos, m.adjunto.mime) }
      : null;
    const textoGuardado = m.texto ?? (m.noSoportado ? `(${m.noSoportado})` : "");

    // 1) Guardar el mensaje y la conversación.
    const guardado = await conTienda(m.tiendaId, async (db) => {
      const conv = await db.uno<FilaConversacion>(
        `INSERT INTO conversaciones (tienda_id, canal, contacto_id, contacto_nombre, ultimo_mensaje_cliente_en)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (tienda_id, canal, contacto_id) DO UPDATE SET
           contacto_nombre = COALESCE(EXCLUDED.contacto_nombre, conversaciones.contacto_nombre),
           ultimo_mensaje_cliente_en = now(), actualizado_en = now(),
           estado = CASE WHEN conversaciones.estado = 'cerrada' THEN 'bot' ELSE conversaciones.estado END
         RETURNING *`,
        [m.tiendaId, m.canal, m.contactoId, m.nombre ?? null],
      );
      const insertado = await db.uno<{ id: string }>(
        `INSERT INTO mensajes (tienda_id, conversacion_id, autor, texto, adjunto, wa_message_id)
         VALUES ($1, $2, 'cliente', $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
        [m.tiendaId, conv!.id, textoGuardado, adjunto, m.waMessageId ?? null],
      );
      return { conv: conv!, duplicado: !insertado };
    });
    const conv = guardado.conv;
    if (guardado.duplicado) return { conversacionId: conv.id, enPausa: conv.estado === "asesor", duplicado: true };
    this.eventos.emitir(m.tiendaId, "conversacion", { id: conv.id });

    // 2) Si un asesor tiene la conversación, el bot no responde.
    if (conv.estado === "asesor") return { conversacionId: conv.id, enPausa: true };

    // 3) Mensajes que el bot no puede leer.
    if (m.noSoportado) {
      const respuesta = "Por ahora solo puedo leer mensajes de texto, imágenes y PDF. ¿Me lo puede escribir, por favor?";
      await this.guardarRespuesta(m.tiendaId, conv.id, respuesta, undefined);
      return { conversacionId: conv.id, respuesta, enPausa: false };
    }

    // 4) Responder con el agente.
    const ctx = await this.catalogo.contexto(m.tiendaId);
    const entrada: Entrada = { texto: await this.textoConContexto(m.tiendaId, conv.id, m.texto) };
    if (m.adjunto && (IMAGENES as readonly string[]).includes(m.adjunto.mime)) {
      entrada.imagen = { base64: m.adjunto.datos.toString("base64"), mediaType: m.adjunto.mime as (typeof IMAGENES)[number] };
    } else if (m.adjunto?.mime === "application/pdf") {
      entrada.pdf = { base64: m.adjunto.datos.toString("base64") };
    }

    let respuesta: string;
    let historial: MensajeIA[] | undefined;
    let avisos: { tipo: TipoAvisoEquipo; motivo: string }[] = [];
    let tomar = false;
    try {
      const salida = await responder(
        { nombreTienda: ctx.nombre, config: ctx.config, buscador: ctx.buscador, repo: this.repositorio(m.tiendaId, conv) },
        conv.historial_ia as MensajeIA[],
        entrada,
      );
      respuesta = salida.respuesta;
      historial = salida.historial;
      avisos = salida.avisos;
      tomar = salida.tomarConversacion;
    } catch (e) {
      console.error(`Error del agente (tienda ${m.tiendaId}):`, (e as Error).message);
      respuesta = RESPUESTA_ERROR;
      avisos = [{ tipo: "error", motivo: `El bot no pudo responder: ${(e as Error).message.slice(0, 300)}. Último mensaje: "${m.texto ?? "(adjunto)"}"` }];
      tomar = true; // que lo atienda una persona
    }

    await this.guardarRespuesta(m.tiendaId, conv.id, respuesta, historial, avisos, tomar);
    return { conversacionId: conv.id, respuesta, enPausa: tomar };
  }

  /**
   * Si un asesor escribió al cliente desde la última respuesta del bot, se lo cuenta al bot para que
   * no contradiga lo que dijo la persona.
   */
  private async textoConContexto(tiendaId: string, conversacionId: string, texto: string | undefined) {
    const notas = await conTienda(tiendaId, (db) =>
      db.q<{ texto: string }>(
        `SELECT texto FROM mensajes WHERE conversacion_id = $1 AND autor = 'asesor'
           AND creado_en > COALESCE((SELECT max(creado_en) FROM mensajes WHERE conversacion_id = $1 AND autor = 'bot'), 'epoch')
         ORDER BY creado_en`,
        [conversacionId],
      ),
    );
    if (notas.length === 0) return texto;
    const resumen = notas.map((n) => `«${n.texto}»`).join(" ");
    return `(Contexto interno, no lo menciones: mientras tanto un asesor de la tienda le escribió al cliente: ${resumen})\n\n${texto ?? ""}`;
  }

  private async guardarRespuesta(
    tiendaId: string,
    conversacionId: string,
    respuesta: string,
    historial: MensajeIA[] | undefined,
    avisos: { tipo: TipoAvisoEquipo; motivo: string }[] = [],
    tomar = false,
  ) {
    const creados = await conTienda(tiendaId, async (db) => {
      await db.q("INSERT INTO mensajes (tienda_id, conversacion_id, autor, texto) VALUES ($1, $2, 'bot', $3)", [
        tiendaId,
        conversacionId,
        respuesta,
      ]);
      const ids: { id: string; tipo: TipoAvisoEquipo; motivo: string }[] = [];
      for (const a of avisos) {
        const fila = await db.uno<{ id: string }>(
          "INSERT INTO avisos (tienda_id, conversacion_id, tipo, motivo) VALUES ($1, $2, $3, $4) RETURNING id",
          [tiendaId, conversacionId, a.tipo, a.motivo],
        );
        ids.push({ id: fila!.id, ...a });
      }
      let asignada: string | null = null;
      if (tomar) asignada = await this.elegirResponsable(db, conversacionId);
      const motivo = avisos.at(-1)?.motivo ?? null;
      await db.q(
        `UPDATE conversaciones SET
           historial_ia = COALESCE($2, historial_ia),
           estado = CASE WHEN $3 THEN 'asesor' ELSE estado END,
           asignada_a = COALESCE(asignada_a, $4),
           necesita_atencion = necesita_atencion OR $5,
           motivo_atencion = COALESCE($6, motivo_atencion),
           actualizado_en = now()
         WHERE id = $1`,
        [conversacionId, historial ? JSON.stringify(historial) : null, tomar, asignada, avisos.length > 0, motivo],
      );
      return ids;
    });
    this.eventos.emitir(tiendaId, "conversacion", { id: conversacionId });
    for (const a of creados) {
      this.eventos.emitir(tiendaId, "aviso", { id: a.id, conversacionId, tipo: a.tipo, motivo: a.motivo });
      void this.notificaciones.avisar(tiendaId, conversacionId, a.id, a.tipo, a.motivo);
    }
  }

  /** Reparte las conversaciones transferidas entre los vendedores que reciben avisos (al que tenga menos abiertas). */
  private async elegirResponsable(db: import("@rimaq/db").Consultor, conversacionId: string): Promise<string | null> {
    const actual = await db.uno<{ asignada_a: string | null }>("SELECT asignada_a FROM conversaciones WHERE id = $1", [conversacionId]);
    if (actual?.asignada_a) return actual.asignada_a;
    const elegido = await db.uno<{ id: string }>(
      `SELECT u.id FROM usuarios u
       LEFT JOIN conversaciones c ON c.asignada_a = u.id AND c.estado = 'asesor'
       WHERE u.activo AND u.recibe_avisos
       GROUP BY u.id, u.rol
       ORDER BY (u.rol = 'vendedor') DESC, count(c.id), random() LIMIT 1`,
    );
    return elegido?.id ?? null;
  }

  /** Pedidos y comprobantes del agente, limitados a esta conversación. */
  private repositorio(tiendaId: string, conv: FilaConversacion): RepositorioAgente {
    return {
      crearPedido: async (p) => {
        const { config } = await this.catalogo.contexto(tiendaId);
        for (let intento = 0; intento < 5; intento++) {
          const numero = generarNumeroPedido(config.prefijo_pedidos);
          try {
            await conTienda(tiendaId, (db) =>
              db.q(
                `INSERT INTO pedidos (tienda_id, numero, conversacion_id, cliente_nombre, cliente_contacto, items, forma_pago,
                                      entrega, subtotal, envio, total)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
                [tiendaId, numero, conv.id, p.cliente_nombre, conv.canal === "whatsapp" ? conv.contacto_id : null,
                 JSON.stringify(p.items), p.forma_pago, JSON.stringify(p.entrega), p.subtotal, p.envio, p.total],
              ),
            );
            this.eventos.emitir(tiendaId, "pedido", { numero });
            return { numero };
          } catch (e) {
            if ((e as { code?: string }).code !== "23505") throw e; // número repetido: probar otro
          }
        }
        throw new Error("No se pudo generar un número de pedido único");
      },

      pedidosDeLaConversacion: () =>
        conTienda(tiendaId, (db) =>
          db.q<Pick<FilaPedido, "numero" | "total" | "forma_pago" | "estado">>(
            "SELECT numero, total, forma_pago, estado FROM pedidos WHERE conversacion_id = $1 ORDER BY creado_en",
            [conv.id],
          ),
        ),

      registrarComprobante: async (numero, d) => {
        const r = await conTienda(tiendaId, async (db) => {
          const pedido = await db.uno<{ id: string; total: number }>(
            "SELECT id, total FROM pedidos WHERE numero = $1 AND conversacion_id = $2",
            [numero, conv.id],
          );
          if (!pedido) throw new Error("Pedido no encontrado en la conversación");
          const adj = await db.uno<{ adjunto: unknown }>(
            `SELECT adjunto FROM mensajes WHERE conversacion_id = $1 AND autor = 'cliente' AND adjunto IS NOT NULL
             ORDER BY creado_en DESC LIMIT 1`,
            [conv.id],
          );
          await db.q(
            `INSERT INTO comprobantes (tienda_id, pedido_id, banco, monto, fecha, referencia, beneficiario, coincide_monto,
                                       beneficiario_ok, adjunto)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [tiendaId, pedido.id, d.banco, d.monto, d.fecha ?? null, d.referencia ?? null, d.beneficiario ?? null,
             d.coincide_monto, d.beneficiario_ok, adj?.adjunto ?? null],
          );
          await db.q(
            "UPDATE pedidos SET estado = 'comprobante_recibido', actualizado_en = now() WHERE id = $1 AND estado = 'pendiente_pago'",
            [pedido.id],
          );
          const motivo = `Pedido ${numero}: comprobante de ${d.banco} por $${d.monto} (total $${pedido.total}). ${
            d.coincide_monto ? "El monto coincide." : "⚠️ El monto NO coincide."
          }${d.beneficiario_ok ? "" : " ⚠️ El beneficiario no parece ser la tienda."} Verificar la acreditación y aprobarlo en Pedidos.`;
          const aviso = await db.uno<{ id: string }>(
            "INSERT INTO avisos (tienda_id, conversacion_id, tipo, motivo) VALUES ($1, $2, 'comprobante', $3) RETURNING id",
            [tiendaId, conv.id, motivo],
          );
          return { avisoId: aviso!.id, motivo };
        });
        this.eventos.emitir(tiendaId, "pedido", { numero });
        this.eventos.emitir(tiendaId, "aviso", { id: r.avisoId, conversacionId: conv.id, tipo: "comprobante", motivo: r.motivo });
        void this.notificaciones.avisar(tiendaId, conv.id, r.avisoId, "comprobante", r.motivo);
      },
    };
  }

  /**
   * Envía un texto al cliente por su canal. En el simulador no hay envío: el panel lee los mensajes.
   * Devuelve un error legible si WhatsApp no lo permite.
   */
  async enviarAlCliente(tiendaId: string, conv: Pick<FilaConversacion, "canal" | "contacto_id">, texto: string): Promise<void> {
    if (conv.canal !== "whatsapp") return;
    const wa = await this.canales.whatsapp(tiendaId);
    if (!wa) throw new Error("La tienda no tiene un número de WhatsApp conectado");
    await wa.enviarTexto(conv.contacto_id, texto);
  }

  /** Lee un adjunto guardado (para mostrarlo en el panel). */
  async leerAdjunto(ruta: string): Promise<Buffer> {
    return fs.readFile(rutaAdjunto(ruta));
  }
}
