import { BadRequestException, HttpException, HttpStatus } from "@nestjs/common";
import type { z } from "zod";

/** Valida el cuerpo con zod y responde 400 con mensajes en español si no cumple. */
export function validar<T extends z.ZodType>(esquema: T, datos: unknown): z.infer<T> {
  const r = esquema.safeParse(datos);
  if (!r.success) {
    const detalle = r.error.issues.map((i) => `${i.path.join(".") || "datos"}: ${i.message}`);
    throw new BadRequestException({ mensaje: "Datos inválidos", detalle });
  }
  return r.data;
}

/** Límite simple de intentos por clave (p. ej. login por IP), en memoria. */
const intentos = new Map<string, { n: number; hasta: number }>();
export function limitar(clave: string, max: number, ventanaMs: number): void {
  const ahora = Date.now();
  const actual = intentos.get(clave);
  if (!actual || actual.hasta < ahora) {
    intentos.set(clave, { n: 1, hasta: ahora + ventanaMs });
    return;
  }
  actual.n++;
  if (actual.n > max) {
    throw new HttpException("Demasiados intentos. Espera unos minutos.", HttpStatus.TOO_MANY_REQUESTS);
  }
}

export function slugDe(texto: string): string {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}
