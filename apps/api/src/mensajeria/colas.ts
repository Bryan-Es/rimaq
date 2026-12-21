// Colas de trabajo con BullMQ (Redis):
// - rimaq-mensajes: cada mensaje de WhatsApp se procesa fuera del webhook (Meta exige responder
//   el webhook en pocos segundos) y se reintenta si algo falla.
// - rimaq-conectores: cada minuto revisa qué conectores toca sincronizar.
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Queue, Worker, type Job } from "bullmq";
import type { MensajeEntrante } from "@rimaq/core";
import { sistema } from "@rimaq/db";
import { conexionRedis } from "../comun/eventos.js";
import { ConectoresService } from "../catalogo/conectores.service.js";
import { Canales } from "./canales.js";
import { Procesador } from "./procesador.js";

export interface TrabajoMensaje {
  tiendaId: string;
  nombre?: string;
  mensaje: MensajeEntrante;
}

const MIME_LEGIBLES = ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"];

@Injectable()
export class Colas implements OnModuleInit, OnModuleDestroy {
  private readonly conexion = conexionRedis();
  readonly mensajes = new Queue<TrabajoMensaje>("rimaq-mensajes", { connection: this.conexion });
  private readonly conectores = new Queue("rimaq-conectores", { connection: this.conexion });
  private readonly workers: Worker[] = [];

  constructor(
    @Inject(Procesador) private readonly procesador: Procesador,
    @Inject(Canales) private readonly canales: Canales,
    @Inject(ConectoresService) private readonly conectoresService: ConectoresService,
  ) {}

  async encolarMensaje(t: TrabajoMensaje): Promise<void> {
    await this.mensajes.add("mensaje", t, {
      jobId: `${t.tiendaId}-${t.mensaje.id}`, // Meta reenvía mensajes: el mismo id no se encola dos veces
      attempts: 3,
      backoff: { type: "exponential", delay: 3000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }

  async onModuleInit() {
    if (process.env.RIMAQ_SIN_WORKERS === "true") return;
    this.workers.push(
      new Worker<TrabajoMensaje>("rimaq-mensajes", (job) => this.procesarWhatsApp(job), {
        connection: conexionRedis(),
        concurrency: 10,
      }),
      new Worker("rimaq-conectores", () => this.planificarConectores(), { connection: conexionRedis(), concurrency: 1 }),
    );
    for (const w of this.workers) w.on("failed", (job, e) => console.error(`Trabajo ${job?.name} falló:`, e.message));
    await this.conectores.upsertJobScheduler("planificar", { every: 60_000 }, { name: "planificar" });
  }

  async onModuleDestroy() {
    await Promise.all(this.workers.map((w) => w.close()));
    await this.mensajes.close();
    await this.conectores.close();
    this.conexion.disconnect();
  }

  private async procesarWhatsApp(job: Job<TrabajoMensaje>) {
    const { tiendaId, nombre, mensaje: msg } = job.data;
    const wa = await this.canales.whatsapp(tiendaId);
    if (!wa) throw new Error(`La tienda ${tiendaId} no tiene token de WhatsApp`);
    await wa.marcarLeido(msg.id);

    const texto =
      msg.text?.body ?? msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? msg.button?.text ??
      msg.image?.caption ?? msg.document?.caption;
    let adjunto: { datos: Buffer; mime: string } | undefined;
    let noSoportado: string | undefined;
    const media = msg.image ?? msg.document;
    if (media) {
      if (MIME_LEGIBLES.includes(media.mime_type.split(";")[0])) {
        const d = await wa.descargarMedia(media.id);
        adjunto = { datos: d.datos, mime: d.mime };
      } else noSoportado = `archivo ${media.mime_type}`;
    } else if (!texto) {
      noSoportado = `mensaje de tipo ${msg.type}`;
    }

    const r = await this.procesador.mensajeCliente({
      tiendaId,
      canal: "whatsapp",
      contactoId: msg.from,
      nombre,
      texto,
      adjunto,
      noSoportado,
      waMessageId: msg.id,
    });
    if (r.respuesta && !r.duplicado) await wa.enviarTexto(msg.from, r.respuesta);
  }

  private async planificarConectores() {
    const pendientes = await sistema.q<{ id: string; tienda_id: string }>("SELECT * FROM conectores_pendientes()");
    for (const c of pendientes) await this.conectoresService.sincronizar(c.tienda_id, c.id);
  }
}
