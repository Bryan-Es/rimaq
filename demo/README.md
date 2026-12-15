# Demo: asesor de ventas por WhatsApp para tiendas de tecnología

Bot que atiende a los clientes de una tienda por WhatsApp usando Claude. Responde con los datos reales
del catálogo: precios de contado y con tarjeta, diferido, stock por ciudad y envíos. También crea pedidos,
lee fotos de comprobantes de transferencia y pasa la conversación a un asesor humano cuando hace falta.

Trae un catálogo de ejemplo (32 productos) de una tienda ficticia, **TecnoMundo Ecuador**.

## Qué puede hacer

| El cliente escribe… | El bot… |
|---|---|
| "Busco una laptop para la U, máximo $600" | Busca en el catálogo y recomienda 2 o 3 opciones |
| "¿Tienen el Galaxy A55 en Guayaquil?" | Revisa el stock por ciudad |
| "¿Cuánto queda el iPhone 15 a 12 meses?" | Calcula el diferido con o sin intereses |
| "¿Cuánto cuesta el envío a Cuenca?" | Cotiza según la zona |
| "Lo quiero, pago por transferencia" | Crea el pedido y envía los datos bancarios |
| (foto del comprobante) | Lee banco, monto y referencia, y los compara con el pedido |
| "Quiero hablar con alguien" / "¿Me hace un descuento?" | Pasa la conversación a un asesor y el bot deja de responder |

## 1. Probarlo en tu computadora (sin WhatsApp)

Necesitas **Node.js 20 o superior** y acceso a la API de Claude.

```bash
npm install
cp .env.example .env
```

**Credenciales de Claude:** ejecuta `ant auth login` (inicias sesión en el navegador con tu cuenta de la
Claude Console y no necesitas copiar ninguna clave), o crea una API key en https://platform.claude.com y
pégala en `ANTHROPIC_API_KEY` dentro de `.env`. En un servidor, usa la API key.

```bash
npm run dev
```

Abre http://localhost:3000 y verás un chat con apariencia de WhatsApp. **Este simulador es el que conviene
usar en las reuniones con las tiendas**: funciona aunque Meta todavía no haya aprobado nada. El botón 📎
sirve para probar el envío de un comprobante.

## 2. Conectarlo a WhatsApp real

### Paso 1: cuenta y app de Meta

1. **Cuenta de Meta Business** (portafolio comercial): https://business.facebook.com
   Créala con tu Facebook personal y el nombre de tu empresa.
2. **Cuenta de desarrollador de Meta**: https://developers.facebook.com
   (botón "Comenzar" o "Get Started").
3. **Crear la app**: https://developers.facebook.com/apps → "Crear app" → caso de uso
   **"Conectarse con los clientes a través de WhatsApp"** → selecciona tu portafolio comercial.
4. En la app, ve a **WhatsApp → Configuración de la API** (API Setup). Ahí encontrarás:
   - un **número de prueba** gratuito de Meta,
   - el **identificador del número de teléfono** (Phone number ID),
   - un **token de acceso temporal** (dura 24 horas). Cópialo en `WHATSAPP_TOKEN`.
5. En la misma página, en "Para", **agrega tu celular** (hasta 5 números) y confírmalo con el código
   que te llega. En modo de prueba el bot solo puede escribir a esos números. Formato de Ecuador: `593` y
   luego el número sin el 0 inicial, por ejemplo `593991234567`.

Guía oficial: https://developers.facebook.com/docs/whatsapp/cloud-api/get-started

### Paso 2: exponer tu computadora con un túnel HTTPS

Meta necesita una URL pública con HTTPS. Para el demo puedes usar Cloudflare Tunnel (gratis):

```bash
# Instalación: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
cloudflared tunnel --url http://localhost:3000
```

Te dará una URL como `https://algo-aleatorio.trycloudflare.com`. ngrok también sirve.

### Paso 3: configurar el webhook

En la app de Meta: **WhatsApp → Configuración** (Configuration) → Webhook → Editar:

- **URL de devolución de llamada:** `https://TU-URL/webhook`
- **Token de verificación:** el mismo texto que pusiste en `WHATSAPP_VERIFY_TOKEN`

Guarda los cambios (el servidor debe estar corriendo) y luego, en "Campos del webhook", **suscríbete a
`messages`**.

Escribe "hola" desde tu celular al número de prueba y el bot te responderá.
Para empezar de cero, escribe `/reiniciar`.

### Paso 4 (opcional): token permanente

El token temporal vence en 24 horas. Para uno permanente: https://business.facebook.com/settings →
**Usuarios del sistema** → crea un usuario administrador → "Generar token" con tu app y los permisos
`whatsapp_business_messaging` y `whatsapp_business_management`.

## 3. Usar el catálogo de una tienda real

Reemplaza `data/catalogo.csv`, o apunta `CATALOG_FILE` a un **Excel (.xlsx)**. La primera fila debe
tener estos encabezados (no importan las mayúsculas ni las tildes):

| Columna | Obligatoria | Ejemplo |
|---|---|---|
| `sku` | sí | LAP-001 |
| `nombre` | sí | Laptop Lenovo IdeaPad Slim 3 |
| `marca` | | Lenovo |
| `categoria` | | laptop / celular / tablet / monitor / impresora / accesorio |
| `precio_efectivo` | sí | 549 |
| `precio_tarjeta` | | 599 (si falta, se usa el de efectivo) |
| `stock_quito`, `stock_guayaquil`, `stock_<ciudad>` | | 6 |
| `garantia_meses` | | 12 |
| `especificaciones` | | `ram=8GB;almacenamiento=512GB SSD;pantalla=15.6` |
| `descripcion` | | Laptop ligera para estudiantes |

Los datos generales de la tienda (sucursales, horarios, cuentas bancarias, diferido, tarifas de envío,
garantía) están en `data/tienda.json`.

> Truco para las reuniones: pide a la tienda su Excel de inventario, cámbiale los encabezados y muéstrales
> el bot respondiendo con **sus** productos en 10 minutos.

## Estructura

```
src/
  server.ts    servidor: simulador web + webhook de WhatsApp
  agent.ts     agente de Claude: instrucciones, historial y bucle de herramientas
  tools.ts     herramientas: buscar, precios/diferido, envío, pedidos, comprobantes, pasar a humano
  catalog.ts   carga del CSV/Excel y búsqueda
  whatsapp.ts  envío de mensajes, descarga de imágenes y verificación de firma (Graph API)
public/index.html   simulador con apariencia de WhatsApp
data/               catálogo y datos de la tienda de ejemplo
```

## Limitaciones del demo (se resuelven en el MVP)

- Las conversaciones y los pedidos se guardan **en memoria**: se pierden al reiniciar el servidor.
- Atiende **una sola tienda**, sin panel de administración ni bandeja de entrada para los asesores.
- El "pasar a humano" solo silencia el bot y lo registra en la consola.
- La validación del comprobante compara los datos de la imagen con el pedido, pero **no confirma la
  acreditación en el banco**: eso lo hace siempre una persona.
- Fuera de la ventana de 24 horas, WhatsApp exige plantillas aprobadas (no incluidas en el demo).

## Modelo y costos

Usa `claude-opus-5-5` con esfuerzo `low`, que da respuestas rápidas en chat. Puedes cambiar el modelo con
`CLAUDE_MODEL` y revisar el consumo real en https://platform.claude.com. Las instrucciones del sistema y
las herramientas se cachean para abaratar cada mensaje, y si el modelo rechaza una petición, la API
reintenta automáticamente con otro modelo.
