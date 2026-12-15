/** Minúsculas y sin tildes. */
export function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
}

/** Quita tildes, pasa a minúsculas y deja solo letras, números y puntos decimales. */
export function limpiar(texto: string): string {
  return normalizar(texto)
    .replace(/[^a-z0-9.]+/g, " ")
    .replace(/(^|\s)\.|\.(\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Plural a singular, simple: "cables" -> "cable", "cargadores" -> "cargador". */
export function singular(palabra: string): string {
  if (palabra.length <= 3 || /\d/.test(palabra)) return palabra;
  if (/[rlndz]es$/.test(palabra)) return palabra.slice(0, -2);
  if (palabra.endsWith("s") && !palabra.endsWith("ss")) return palabra.slice(0, -1);
  return palabra;
}

/** Texto de lugar con espacios a los lados, para buscar nombres completos dentro de otro texto. */
export function limpiarLugar(texto: string): string {
  return ` ${normalizar(texto).replace(/[^a-z0-9]+/g, " ").trim()} `;
}

export const redondear = (n: number) => Math.round(n * 100) / 100;
