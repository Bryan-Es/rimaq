// Número de WhatsApp de cada tienda y archivos adjuntos.
import fs from "node:fs/promises";
import path from "node:path";
import { Injectable } from "@nestjs/common";
import { ClienteWhatsApp, descifrar } from "@rimaq/core";
import { conTienda, raizDelRepo, type FilaCanal } from "@rimaq/db";

@Injectable()
export class Canales {
  /** Cliente de la Graph API con el número y el token de la tienda (o undefined si no tiene). */
  async whatsapp(tiendaId: string): Promise<ClienteWhatsApp | undefined> {
    const canal = await conTienda(tiendaId, (db) =>
      db.uno<FilaCanal>("SELECT * FROM canales_whatsapp WHERE activo ORDER BY creado_en LIMIT 1"),
    );
    if (!canal?.token_cifrado) return undefined;
    return new ClienteWhatsApp(canal.phone_number_id, descifrar(canal.token_cifrado));
  }
}

const EXTENSIONES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
};

export const carpetaSubidas = () => path.join(raizDelRepo(), "apps/api/subidas");

/** Guarda un adjunto en disco (en producción: almacenamiento de objetos) y devuelve su ruta relativa. */
export async function guardarAdjunto(tiendaId: string, datos: Buffer, mime: string): Promise<string> {
  const relativa = path.join(tiendaId, `${crypto.randomUUID()}.${EXTENSIONES[mime] ?? "bin"}`);
  const absoluta = path.join(carpetaSubidas(), relativa);
  await fs.mkdir(path.dirname(absoluta), { recursive: true });
  await fs.writeFile(absoluta, datos);
  return relativa.replace(/\\/g, "/");
}

export function rutaAdjunto(relativa: string): string {
  const absoluta = path.resolve(carpetaSubidas(), relativa);
  if (!absoluta.startsWith(path.resolve(carpetaSubidas()))) throw new Error("Ruta de adjunto inválida");
  return absoluta;
}
