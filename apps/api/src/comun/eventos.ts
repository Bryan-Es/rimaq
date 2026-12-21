// Eventos en vivo por tienda (mensaje nuevo, aviso, pedido...). Se publican en Redis para que
// cualquier proceso (API o worker) los emita, y el panel los recibe por Server-Sent Events.
import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import { Observable, Subject, filter, map } from "rxjs";

export type TipoEvento =
  | "conversacion" // cambió una conversación (mensaje nuevo, estado, asignación)
  | "aviso" // un aviso nuevo para el equipo
  | "pedido" // pedido nuevo o cambio de estado
  | "catalogo"; // terminó una importación o sincronización

export interface Evento {
  tiendaId: string;
  tipo: TipoEvento;
  datos: Record<string, unknown>;
}

const CANAL = "rimaq:eventos";

export function conexionRedis(): Redis {
  return new Redis(process.env.REDIS_URL ?? "redis://localhost:6380", { maxRetriesPerRequest: null });
}

@Injectable()
export class Eventos implements OnModuleDestroy {
  private readonly pub = conexionRedis();
  private readonly sub = conexionRedis();
  private readonly flujo = new Subject<Evento>();

  constructor() {
    void this.sub.subscribe(CANAL);
    this.sub.on("message", (_canal, texto) => {
      try {
        this.flujo.next(JSON.parse(texto) as Evento);
      } catch {}
    });
  }

  emitir(tiendaId: string, tipo: TipoEvento, datos: Record<string, unknown> = {}): void {
    void this.pub.publish(CANAL, JSON.stringify({ tiendaId, tipo, datos } satisfies Evento));
  }

  /** Eventos de una tienda en formato SSE. */
  deTienda(tiendaId: string): Observable<{ type: string; data: Record<string, unknown> }> {
    return this.flujo.pipe(
      filter((e) => e.tiendaId === tiendaId),
      map((e) => ({ type: e.tipo, data: e.datos })),
    );
  }

  async onModuleDestroy() {
    this.pub.disconnect();
    this.sub.disconnect();
  }
}
