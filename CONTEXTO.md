# Contexto del proyecto Rimaq (traspaso desde la sesión en la nube)

Este archivo resume lo decidido y hecho hasta ahora, para que una sesión de Claude Code en la PC
de Bryan (Windows) continúe el trabajo. **Responder siempre en español.**

## El proyecto

**Rimaq** ("el que habla" en kichwa) es un SaaS para que los negocios atiendan a sus clientes por
WhatsApp (y luego Instagram y Messenger) con un agente de IA. El agente responde con los datos del
propio negocio: puede conectarse a la base de datos del cliente o importar/migrar sus datos (Excel,
Sheets, ERP) a una base de datos de la plataforma.

- **País:** Ecuador (USD, IVA 15%, precio contado vs. tarjeta, diferido, transferencias
  Pichincha/Guayaquil/Produbanco, DeUna, Payphone/Kushki, Servientrega/Laar, LOPDP, facturación SRI).
- **Nicho inicial:** tiendas de tecnología. Después: ropa y comida (diseño de "núcleo comercio +
  paquetes por industria").
- **Stack planeado para el SaaS:** TypeScript (monorepo), Next.js + NestJS, PostgreSQL + pgvector con
  RLS multi-tenant, Redis + BullMQ, Claude API, WhatsApp Cloud API directo con Meta (Tech Provider +
  Embedded Signup), cobros con Kushki/Payphone.
- **Prioridad acordada:** 1) validar con 10-15 tiendas usando el demo y conseguir 3-5 pilotos,
  2) trámites de Meta en paralelo, 3) recién después construir el MVP.

## Lo que ya está hecho

- **Demo funcional** en este repositorio (ver `README.md`): bot de ventas para la tienda ficticia
  "TecnoMundo Ecuador" con 32 productos. Simulador web en `http://localhost:3000` y webhook de
  WhatsApp en `/webhook`. Herramientas: buscar productos, ver ficha, calcular precio/diferido,
  cotizar envío, crear pedido, registrar comprobante (lee la foto de la transferencia), pasar a humano.
  Modelo `claude-opus-5-5` con esfuerzo `low`, tool runner del SDK `@anthropic-ai/sdk`,
  fallback del lado del servidor activado. Graph API v25.0.
- El demo se probó en la nube con una API simulada (bucle de herramientas, historial, webhook,
  simulador). **Aún no se probó con la API real de Claude ni con WhatsApp real.**
- **Nombre y dominio:** se eligió Rimaq. `rimaq.app` estaba en el carrito (renovación US$19,99/año);
  confirmar con Bryan si ya lo compró. Descartados: Kipu (existe kipu.ec, facturación en Ecuador),
  Rimay (existe "Rimay App" de iOS en rimay.app), Respondo (dominios tomados).
- **Meta:** Bryan creó la app (nombre visible "Agente"; renombrar a Rimaq más adelante) con el caso
  de uso "Conectarte con los clientes a través de WhatsApp". Permisos `whatsapp_business_messaging`
  y `whatsapp_business_management` en "Listo para la prueba".
  - Número de prueba: **+1 555 632 9009**
  - Phone Number ID: `1559745920545340`
  - Identificador de la cuenta de WhatsApp Business: `1189617756882676`
  - Bryan ya generó un token temporal (dura 24 h). **Nunca escribir tokens ni claves en el chat ni
    en archivos versionados: solo en `.env`, que está en `.gitignore`.**

## Próximos pasos (en la PC de Bryan, Windows)

1. Verificar/instalar Git y Node.js LTS (`winget install --id Git.Git`, `winget install --id OpenJS.NodeJS.LTS`).
2. `npm install` en este repositorio y crear `.env` desde `.env.example`. Bryan pega él mismo:
   `ANTHROPIC_API_KEY` (https://platform.claude.com), `WHATSAPP_TOKEN` (Meta) y
   `WHATSAPP_VERIFY_TOKEN` (palabra inventada, p. ej. `rimaq2026`).
3. `npm run dev` y probar el simulador en http://localhost:3000.
4. En Meta (Paso 1. Pruébalo): agregar el celular de Bryan (+593…) como destinatario, enviar la
   plantilla de prueba y responder "hola" desde el celular (abre la ventana de 24 h).
5. Túnel: `winget install --id Cloudflare.cloudflared` y `cloudflared tunnel --url http://localhost:3000`.
6. Meta → WhatsApp → Configuración → Webhook: URL `https://<túnel>/webhook`, token de verificación
   igual al de `.env`, y suscribirse al campo `messages`.
7. Escribir al número de prueba desde el celular y verificar que el bot responda.

## Pendientes posteriores

- Landing page en rimaq.app (qué hace, contacto por WhatsApp, aviso de privacidad LOPDP, términos):
  la necesita la verificación de Meta y sirve para las reuniones con tiendas.
- Correo `hola@rimaq.app` (Zoho Mail gratis), redes `@rimaq.app`, búsqueda en SENADI.
- Cambiar la marca del simulador de "TecnoMundo" a la de cada tienda en las demos.
- Guion de entrevista para tiendas y lista de 30 tiendas objetivo (Quito/Guayaquil).
