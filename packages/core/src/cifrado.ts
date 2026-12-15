// Cifrado de secretos guardados en la base (tokens de WhatsApp, cadenas de conexión de clientes).
// AES-256-GCM con la clave RIMAQ_CLAVE_CIFRADO (32 bytes en hex) que solo vive en .env.
import crypto from "node:crypto";

function clave(): Buffer {
  const hex = process.env.RIMAQ_CLAVE_CIFRADO;
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error("RIMAQ_CLAVE_CIFRADO debe tener 64 caracteres hexadecimales (32 bytes) en .env");
  }
  return Buffer.from(hex, "hex");
}

/** Devuelve "v1.<iv>.<tag>.<datos>" en base64url. */
export function cifrar(texto: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", clave(), iv);
  const datos = Buffer.concat([c.update(texto, "utf8"), c.final()]);
  return ["v1", iv, c.getAuthTag(), datos].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

export function descifrar(cifrado: string): string {
  const [version, iv, tag, datos] = cifrado.split(".");
  if (version !== "v1" || !iv || !tag || datos === undefined) throw new Error("Secreto con formato inválido");
  const d = crypto.createDecipheriv("aes-256-gcm", clave(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(datos, "base64url")), d.final()]).toString("utf8");
}

/** Muestra solo el final de un secreto: "••••a1b2". */
export function enmascarar(secreto: string | null | undefined): string {
  if (!secreto) return "";
  return `••••${secreto.slice(-4)}`;
}
