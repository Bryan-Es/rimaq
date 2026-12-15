// API de Rimaq (NestJS): panel, webhook de WhatsApp, colas y eventos en vivo.
import "reflect-metadata";
import { cargarEnv } from "@rimaq/db";
cargarEnv();

import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import cookieParser from "cookie-parser";
import { AppModule } from "./app.module.js";
import { ErroresFiltro } from "./comun/errores.js";

for (const v of ["DATABASE_URL", "REDIS_URL", "JWT_SECRETO", "RIMAQ_CLAVE_CIFRADO"]) {
  if (!process.env[v]) {
    console.error(`Falta ${v} en .env (ver .env.example)`);
    process.exit(1);
  }
}

const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, logger: ["error", "warn", "log"] });
app.useBodyParser("json", { limit: "20mb" });
app.use(cookieParser());
app.useGlobalFilters(new ErroresFiltro());
app.set("trust proxy", "loopback");
app.enableShutdownHooks();

const puerto = Number(process.env.API_PORT ?? 4000);
await app.listen(puerto);
console.log(`API de Rimaq en http://localhost:${puerto}`);
console.log(`Webhook de WhatsApp: http://localhost:${puerto}/webhook (expónlo con un túnel HTTPS)`);
if (!process.env.META_APP_SECRET && process.env.WEBHOOK_SIN_FIRMA !== "true") {
  console.warn("⚠️  Falta META_APP_SECRET: el webhook rechazará los mensajes de WhatsApp.");
}
if (!process.env.ANTHROPIC_API_KEY) console.warn("⚠️  Falta ANTHROPIC_API_KEY: el bot no podrá responder.");
