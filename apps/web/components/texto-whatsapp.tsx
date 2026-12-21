// Muestra un mensaje con el formato de WhatsApp: *negrita*, _cursiva_, ~tachado~ y `monoespaciado`.
// Se arma con elementos de React (nunca HTML crudo), así que el texto del cliente no puede inyectar nada.
import type { ReactNode } from "react";

const MARCAS: Record<string, (contenido: ReactNode, clave: number) => ReactNode> = {
  "*": (c, k) => <strong key={k}>{c}</strong>,
  _: (c, k) => <em key={k}>{c}</em>,
  "~": (c, k) => <s key={k}>{c}</s>,
  "`": (c, k) => (
    <code key={k} className="rounded bg-black/5 px-1">
      {c}
    </code>
  ),
};

// Igual que WhatsApp: la marca abre al inicio o tras un espacio/puntuación, el contenido no empieza
// ni termina en espacio, y cierra antes de un espacio, puntuación o el final.
const PATRON = /(^|[\s([{¿¡"'])([*_~`])(?!\s)([^\n]*?[^\s])\2(?=$|[\s.,;:!?)\]}"'-])/g;

function formatear(linea: string, base: number): ReactNode[] {
  const partes: ReactNode[] = [];
  let ultimo = 0;
  let clave = base;
  for (const m of linea.matchAll(PATRON)) {
    const [completo, antes, marca, contenido] = m;
    const inicio = (m.index ?? 0) + antes.length;
    if (inicio > ultimo) partes.push(linea.slice(ultimo, inicio));
    partes.push(MARCAS[marca](marca === "`" ? contenido : formatear(contenido, clave * 100), clave++));
    ultimo = (m.index ?? 0) + completo.length;
  }
  if (ultimo < linea.length) partes.push(linea.slice(ultimo));
  return partes;
}

export function TextoWhatsApp({ texto, className }: { texto: string; className?: string }) {
  const lineas = texto.split("\n");
  return (
    <p className={className}>
      {lineas.map((linea, i) => (
        <span key={i}>
          {formatear(linea, i * 1000)}
          {i < lineas.length - 1 && "\n"}
        </span>
      ))}
    </p>
  );
}
