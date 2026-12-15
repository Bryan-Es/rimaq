// Avisos al equipo por WhatsApp: cuando una conversación necesita atención (consulta, transferencia,
// comprobante o error del bot), se escribe a los administradores y vendedores que reciben avisos.
//
// Regla de WhatsApp: a un número solo se le puede escribir texto libre si ese número escribió al
// negocio en las últimas 24 horas. Si no, hace falta una plantilla aprobada por Meta: configura su
// nombre en WHATSAPP_PLANTILLA_AVISO (con 2 variables: cliente y motivo).
import { Inject, Injectable } from "@nestjs/common";
import { ErrorGraph } from "@rimaq/core";
import { conTienda, type FilaUsuario } from "@rimaq/db";
import { Canales } from "./canales.js";

const ETIQUETAS = {
  consulta: "❓ Consulta",
  transferencia: "🔔 Cliente para atender",
  error: "⚠️ El bot falló",
  comprobante: "🧾 Comprobante recibido",
} as const;

export type TipoAvisoEquipo = keyof typeof ETIQUETAS;

interface ResultadoEnvio {
  usuario_id: string;
  nombre: string;
  enviado: boolean;
  via?: "texto" | "plantilla";
  error?: string;
}

function explicarError(e: unknown): string {
  if (e instanceof ErrorGraph) {
    if (e.codigo === 131047 || e.codigo === 131026)
      return "WhatsApp no deja escribirle: no ha escrito al número de la tienda en las últimas 24 h y no hay plantilla de aviso configurada.";
    if (e.codigo === 131030) return "Ese número no está en la lista de destinatarios permitidos del número de prueba de Meta.";
    if (e.status === 401) return "El token de WhatsApp de la tienda venció o es inválido.";
  }
  return (e as Error).message.slice(0, 200);
}

@Injectable()
export class Notificaciones {
  constructor(@Inject(Canales) private readonly canales: Canales) {}

  async avisar(tiendaId: string, conversacionId: string, avisoId: string, tipo: TipoAvisoEquipo, motivo: string): Promise<void> {
    try {
      const { conversacion, destinatarios, tienda } = await conTienda(tiendaId, async (db) => {
        const conversacion = await db.uno<{ contacto_nombre: string | null; contacto_id: string; asignada_a: string | null; canal: string }>(
          "SELECT contacto_nombre, contacto_id, asignada_a, canal FROM conversaciones WHERE id = $1",
          [conversacionId],
        );
        const usuarios = await db.q<FilaUsuario>(
          "SELECT id, nombre, rol, telefono_whatsapp FROM usuarios WHERE activo AND recibe_avisos AND telefono_whatsapp IS NOT NULL",
        );
        const tienda = await db.uno<{ nombre: string }>("SELECT nombre FROM tiendas");
        // Si la conversación tiene responsable, se avisa a esa persona y a los administradores.
        const asignada = conversacion?.asignada_a;
        const destinatarios = asignada ? usuarios.filter((u) => u.id === asignada || u.rol === "admin") : usuarios;
        return { conversacion, destinatarios, tienda };
      });
      if (!conversacion || destinatarios.length === 0) return;

      const cliente =
        conversacion.contacto_nombre ?? (conversacion.canal === "whatsapp" ? `+${conversacion.contacto_id}` : "Cliente del simulador");
      const enlace = `${process.env.WEB_URL ?? "http://localhost:3001"}/bandeja?c=${conversacionId}`;
      const texto = `${ETIQUETAS[tipo]} · ${tienda?.nombre ?? "Rimaq"}\n*${cliente}*\n${motivo}\n\nAbrir: ${enlace}`;

      const wa = await this.canales.whatsapp(tiendaId);
      const resultados: ResultadoEnvio[] = [];
      for (const u of destinatarios) {
        if (!wa) {
          resultados.push({ usuario_id: u.id, nombre: u.nombre, enviado: false, error: "La tienda no tiene un número de WhatsApp conectado." });
          continue;
        }
        try {
          await wa.enviarTexto(u.telefono_whatsapp!, texto);
          resultados.push({ usuario_id: u.id, nombre: u.nombre, enviado: true, via: "texto" });
        } catch (e) {
          const plantilla = process.env.WHATSAPP_PLANTILLA_AVISO;
          const ventanaCerrada = e instanceof ErrorGraph && (e.codigo === 131047 || e.codigo === 131026);
          if (plantilla && ventanaCerrada) {
            try {
              await wa.enviarPlantilla(u.telefono_whatsapp!, plantilla, process.env.WHATSAPP_PLANTILLA_IDIOMA ?? "es", [cliente, motivo.slice(0, 500)]);
              resultados.push({ usuario_id: u.id, nombre: u.nombre, enviado: true, via: "plantilla" });
              continue;
            } catch (e2) {
              resultados.push({ usuario_id: u.id, nombre: u.nombre, enviado: false, error: explicarError(e2) });
              continue;
            }
          }
          resultados.push({ usuario_id: u.id, nombre: u.nombre, enviado: false, error: explicarError(e) });
        }
      }
      await conTienda(tiendaId, (db) =>
        db.q("UPDATE avisos SET notificaciones = $2 WHERE id = $1", [avisoId, JSON.stringify(resultados)]),
      );
      for (const r of resultados) if (!r.enviado) console.warn(`Aviso no enviado a ${r.nombre}: ${r.error}`);
    } catch (e) {
      console.error("Error al avisar al equipo:", (e as Error).message);
    }
  }
}
