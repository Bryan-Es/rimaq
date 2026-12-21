# Rimaq

Agente de ventas por WhatsApp con IA para tiendas de Ecuador. Cada tienda sube su catálogo (o conecta su
propio sistema), configura pagos y envíos, y el bot atiende a sus clientes con precios y stock reales,
arma pedidos, lee comprobantes de transferencia y avisa al equipo cuando una conversación necesita a una persona.

## Qué incluye el MVP

- **Varias tiendas en una sola instalación.** Cada tienda solo ve sus datos: PostgreSQL con Row Level Security.
- **Alta de tienda** desde `/registro`, con usuarios administradores y vendedores.
- **Catálogo.** Importación de Excel o CSV eligiendo qué columna es cada dato, edición de precios y stock, y
  **conector a la base de datos de la tienda** (PostgreSQL, MySQL o CSV publicado). El conector usa solo lectura
  y se sincroniza solo cada N minutos.
- **Conversaciones.** Bandeja en vivo con filtros (necesitan atención, mías, con asesor, con el bot). Un asesor
  puede tomar, responder, asignar y devolver la conversación al bot.
- **Avisos al equipo.** Cuando el cliente pide una persona, hace una consulta que el bot no puede resolver o envía
  un comprobante, se avisa por WhatsApp a los administradores o vendedores que tengan avisos activos. También
  aparece en el panel y como notificación del navegador.
- **Pedidos y comprobantes.** El bot crea el pedido (envío calculado en código, stock validado) y lee la foto o el
  PDF del comprobante. El equipo aprueba o rechaza y el cliente recibe la confirmación.
- **Simulador** para probar el bot o hacer una demo sin depender de Meta.
- **Ajustes de la tienda**: datos, sucursales, formas de pago, zonas de envío, sinónimos, número de WhatsApp y equipo.

## Estructura

```
apps/api        API NestJS: autenticación, catálogo, conectores, webhook, colas, bandeja y pedidos
apps/web        Panel Next.js
packages/core   Agente (Claude), búsqueda, reglas de comercio, importación, cliente de WhatsApp
packages/db     Migraciones SQL, semilla y acceso a datos con aislamiento por tienda
demo/           Primer prototipo de una sola tienda (se mantiene como referencia)
```

## Cómo correrlo en tu computadora

Requisitos: Node 24 y Docker Desktop.

```powershell
npm install
copy .env.example .env      # y completa los valores
npm run servicios           # PostgreSQL (puerto 5433) y Redis (6380) en Docker
npm run db:migrar
npm run db:semilla          # tienda demo TecnoMundo Ecuador con 32 productos
npm run dev                 # API en :4000 y panel en http://localhost:3001
```

Usuarios de la tienda demo (contraseña `rimaq-demo-2026`, o la que pongas en `SEMILLA_CLAVE`):

| Correo | Rol |
|---|---|
| admin@tecnomundo.ec | Administrador |
| ventas@tecnomundo.ec | Vendedor |

## Conectar WhatsApp

1. Expón la API con un túnel (por ejemplo `cloudflared tunnel --url http://localhost:4000`).
2. En Meta for Developers > WhatsApp > Configuración, pon la URL `https://TU-TUNEL/webhook` y el mismo
   `WHATSAPP_VERIFY_TOKEN` del `.env`. Suscríbete al campo `messages`.
3. Copia la **clave secreta de la app** (Configuración de la app > Básica) en `META_APP_SECRET`. Sin ella el
   webhook rechaza los mensajes.
4. En el panel, ve a Ajustes > WhatsApp y conecta el número con su Phone Number ID y un token permanente.

Un solo webhook sirve para todas las tiendas: cada mensaje se enruta por el `phone_number_id` del número que lo recibió.

### Avisos por WhatsApp al equipo

En Ajustes > Equipo, pon el WhatsApp de cada persona y activa "Avisos". WhatsApp solo permite escribir texto libre a
quien escribió al número de la tienda en las últimas 24 horas. Para avisar siempre, crea en Meta una plantilla de
utilidad con 2 variables (cliente y motivo) y pon su nombre en `WHATSAPP_PLANTILLA_AVISO`.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run dev` | API y panel con recarga automática |
| `npm test` | Pruebas del paquete core |
| `npm run typecheck` | Revisión de tipos de todo el monorepo |
| `npm run demo` | El prototipo original de una sola tienda |
