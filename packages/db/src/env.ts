// Carga el .env de la raíz del repositorio, sin importar desde qué carpeta se arranque.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

let cargado = false;

export function raizDelRepo(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!fs.existsSync(path.join(dir, "docker-compose.yml"))) {
    const padre = path.dirname(dir);
    if (padre === dir) return process.cwd();
    dir = padre;
  }
  return dir;
}

export function cargarEnv(): void {
  if (cargado) return;
  cargado = true;
  dotenv.config({ path: path.join(raizDelRepo(), ".env"), quiet: true });
}
