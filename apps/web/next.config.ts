import path from "node:path";
import type { NextConfig } from "next";

const api = process.env.API_INTERNA_URL ?? "http://localhost:4000";

const config: NextConfig = {
  // El panel y la API comparten origen: /api/* se reenvía a NestJS (así la cookie de sesión funciona igual).
  async rewrites() {
    return [{ source: "/api/:ruta*", destination: `${api}/api/:ruta*` }];
  },
  turbopack: { root: path.join(import.meta.dirname, "../..") },
  poweredByHeader: false,
};

export default config;
