-- Esquema inicial de Rimaq: multi-tienda con aislamiento por Row Level Security (RLS).
--
-- Regla general: toda tabla con datos de una tienda tiene la columna tienda_id y una política que
-- solo deja ver y modificar las filas de la tienda activa en la transacción:
--   SELECT set_config('app.tienda_id', '<uuid>', true);
-- La aplicación se conecta con el rol rimaq_app, que NO es dueño de las tablas ni tiene BYPASSRLS,
-- así que sin esa variable no ve ninguna fila.
-- Las únicas consultas que cruzan tiendas (login por correo y enrutar un webhook por número de
-- WhatsApp) pasan por funciones SECURITY DEFINER que devuelven solo lo mínimo.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE OR REPLACE FUNCTION tienda_actual() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tienda_id', true), '')::uuid
$$;

-- ---------- Tiendas ----------
CREATE TABLE tiendas (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre        text NOT NULL,
  slug          text NOT NULL UNIQUE,
  -- Datos que usa el agente: descripción, sucursales, formas de pago, envíos, garantía, políticas...
  config        jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Sinónimos de búsqueda propios de la tienda: { frases: {...}, palabras: [[...]] }
  sinonimos     jsonb NOT NULL DEFAULT '{}'::jsonb,
  creado_en     timestamptz NOT NULL DEFAULT now()
);

-- ---------- Usuarios del panel (administradores y vendedores) ----------
CREATE TABLE usuarios (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tienda_id         uuid NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  nombre            text NOT NULL,
  email             text NOT NULL,
  password_hash     text NOT NULL,
  rol               text NOT NULL CHECK (rol IN ('admin', 'vendedor')),
  -- Número de WhatsApp al que le llegan los avisos (formato 593991234567)
  telefono_whatsapp text,
  recibe_avisos     boolean NOT NULL DEFAULT true,
  activo            boolean NOT NULL DEFAULT true,
  creado_en         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX usuarios_email_unico ON usuarios (lower(email));
CREATE INDEX usuarios_tienda ON usuarios (tienda_id);

-- ---------- Números de WhatsApp conectados ----------
CREATE TABLE canales_whatsapp (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tienda_id        uuid NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  phone_number_id  text NOT NULL UNIQUE,
  waba_id          text,
  numero_visible   text,
  token_cifrado    text,   -- token de acceso de Meta, cifrado con AES-256-GCM
  activo           boolean NOT NULL DEFAULT true,
  creado_en        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX canales_tienda ON canales_whatsapp (tienda_id);

-- ---------- Catálogo ----------
CREATE TABLE productos (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tienda_id         uuid NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  sku               text NOT NULL,
  nombre            text NOT NULL,
  marca             text NOT NULL DEFAULT '',
  categoria         text NOT NULL DEFAULT '',
  precio_efectivo   numeric(12,2) NOT NULL,
  precio_tarjeta    numeric(12,2) NOT NULL,
  stock             jsonb NOT NULL DEFAULT '{}'::jsonb,   -- { "quito": 6, "guayaquil": 4 }
  garantia_meses    integer NOT NULL DEFAULT 0,
  especificaciones  jsonb NOT NULL DEFAULT '{}'::jsonb,
  descripcion       text NOT NULL DEFAULT '',
  activo            boolean NOT NULL DEFAULT true,
  origen            text NOT NULL DEFAULT 'archivo' CHECK (origen IN ('archivo', 'conector', 'manual')),
  -- Reservado para búsqueda semántica (requiere un proveedor de embeddings).
  embedding         vector(1024),
  actualizado_en    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tienda_id, sku)
);

-- ---------- Conectores a la base de datos del cliente ----------
CREATE TABLE conectores (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tienda_id         uuid NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  nombre            text NOT NULL,
  tipo              text NOT NULL CHECK (tipo IN ('postgres', 'mysql', 'csv_url')),
  -- Cadena de conexión o URL, cifrada con AES-256-GCM
  conexion_cifrada  text NOT NULL,
  -- Consulta SQL de solo lectura que devuelve los productos (no aplica a csv_url)
  consulta          text,
  -- Columna de origen para cada campo de Rimaq: { "sku": "codigo", "nombre": "descripcion", ... }
  mapeo             jsonb NOT NULL DEFAULT '{}'::jsonb,
  intervalo_min     integer NOT NULL DEFAULT 30 CHECK (intervalo_min >= 5),
  activo            boolean NOT NULL DEFAULT true,
  ultimo_sync       timestamptz,
  ultimo_estado     text,
  ultimo_error      text,
  creado_en         timestamptz NOT NULL DEFAULT now()
);

-- ---------- Conversaciones y mensajes ----------
CREATE TABLE conversaciones (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tienda_id           uuid NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  canal               text NOT NULL CHECK (canal IN ('whatsapp', 'simulador')),
  contacto_id         text NOT NULL,      -- wa_id del cliente o id de sesión del simulador
  contacto_nombre     text,
  -- bot: responde la IA; asesor: un humano tomó la conversación; cerrada
  estado              text NOT NULL DEFAULT 'bot' CHECK (estado IN ('bot', 'asesor', 'cerrada')),
  asignada_a          uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  necesita_atencion   boolean NOT NULL DEFAULT false,
  motivo_atencion     text,
  -- Historial en formato de la API de Claude (incluye llamadas a herramientas)
  historial_ia        jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Último mensaje del cliente: WhatsApp solo deja escribir texto libre 24 h después de él
  ultimo_mensaje_cliente_en timestamptz,
  actualizado_en      timestamptz NOT NULL DEFAULT now(),
  creado_en           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tienda_id, canal, contacto_id)
);
CREATE INDEX conversaciones_bandeja ON conversaciones (tienda_id, actualizado_en DESC);

CREATE TABLE mensajes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tienda_id        uuid NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  conversacion_id  uuid NOT NULL REFERENCES conversaciones(id) ON DELETE CASCADE,
  autor            text NOT NULL CHECK (autor IN ('cliente', 'bot', 'asesor', 'sistema')),
  usuario_id       uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  texto            text NOT NULL DEFAULT '',
  adjunto          jsonb,               -- { tipo, mime, ruta }
  wa_message_id    text,
  creado_en        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mensajes_conversacion ON mensajes (conversacion_id, creado_en);
CREATE UNIQUE INDEX mensajes_wa_unico ON mensajes (tienda_id, wa_message_id) WHERE wa_message_id IS NOT NULL;

-- Avisos para el equipo: consultas, transferencias y errores del bot
CREATE TABLE avisos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tienda_id        uuid NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  conversacion_id  uuid NOT NULL REFERENCES conversaciones(id) ON DELETE CASCADE,
  tipo             text NOT NULL CHECK (tipo IN ('consulta', 'transferencia', 'error')),
  motivo           text NOT NULL,
  atendido         boolean NOT NULL DEFAULT false,
  atendido_por     uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  -- [{ usuario_id, telefono, enviado, error }]
  notificaciones   jsonb NOT NULL DEFAULT '[]'::jsonb,
  creado_en        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX avisos_pendientes ON avisos (tienda_id, atendido, creado_en DESC);

-- ---------- Pedidos y comprobantes ----------
CREATE TABLE pedidos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tienda_id        uuid NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  numero           text NOT NULL,
  conversacion_id  uuid REFERENCES conversaciones(id) ON DELETE SET NULL,
  cliente_nombre   text NOT NULL,
  cliente_contacto text,
  items            jsonb NOT NULL,      -- [{ sku, nombre, cantidad, precio_unitario }]
  forma_pago       text NOT NULL CHECK (forma_pago IN ('efectivo', 'transferencia', 'tarjeta', 'diferido')),
  entrega          jsonb NOT NULL,      -- { tipo: retiro, sucursal } | { tipo: envio, ciudad, direccion, referencia }
  subtotal         numeric(12,2) NOT NULL,
  envio            numeric(12,2) NOT NULL DEFAULT 0,
  total            numeric(12,2) NOT NULL,
  estado           text NOT NULL DEFAULT 'pendiente_pago' CHECK (estado IN
                     ('pendiente_pago', 'comprobante_recibido', 'pagado', 'despachado', 'entregado', 'cancelado')),
  notas            text,
  creado_en        timestamptz NOT NULL DEFAULT now(),
  actualizado_en   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tienda_id, numero)
);
CREATE INDEX pedidos_lista ON pedidos (tienda_id, creado_en DESC);

CREATE TABLE comprobantes (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tienda_id         uuid NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
  pedido_id         uuid NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  banco             text,
  monto             numeric(12,2),
  fecha             text,
  referencia        text,
  beneficiario      text,
  coincide_monto    boolean,
  beneficiario_ok   boolean,
  adjunto           jsonb,
  estado            text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'aprobado', 'rechazado')),
  revisado_por      uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  revisado_en       timestamptz,
  creado_en         timestamptz NOT NULL DEFAULT now()
);

-- ---------- Row Level Security ----------
ALTER TABLE tiendas ENABLE ROW LEVEL SECURITY;
CREATE POLICY aislamiento ON tiendas USING (id = tienda_actual()) WITH CHECK (id = tienda_actual());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['usuarios','canales_whatsapp','productos','conectores','conversaciones',
                           'mensajes','avisos','pedidos','comprobantes']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY aislamiento ON %I USING (tienda_id = tienda_actual()) WITH CHECK (tienda_id = tienda_actual())', t);
  END LOOP;
END $$;

-- ---------- Funciones que cruzan tiendas (mínimas, SECURITY DEFINER) ----------

-- Login: devuelve el usuario por correo, con su hash, para validar la contraseña.
CREATE OR REPLACE FUNCTION buscar_usuario_para_login(p_email text)
RETURNS TABLE (id uuid, tienda_id uuid, nombre text, email text, password_hash text, rol text, activo boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, tienda_id, nombre, email, password_hash, rol, activo
  FROM usuarios WHERE lower(email) = lower(p_email) LIMIT 1
$$;

-- ¿Existe ya este correo? (para el alta de tiendas)
CREATE OR REPLACE FUNCTION email_registrado(p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM usuarios WHERE lower(email) = lower(p_email))
$$;

-- ¿Está libre este slug? (para el alta de tiendas)
CREATE OR REPLACE FUNCTION slug_disponible(p_slug text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NOT EXISTS (SELECT 1 FROM tiendas WHERE slug = p_slug)
$$;

-- Webhook: a qué tienda pertenece un número de WhatsApp.
CREATE OR REPLACE FUNCTION tienda_por_phone_number_id(p_phone_number_id text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT tienda_id FROM canales_whatsapp WHERE phone_number_id = p_phone_number_id AND activo LIMIT 1
$$;

-- ¿El número ya está conectado a otra tienda?
CREATE OR REPLACE FUNCTION phone_number_id_en_uso(p_phone_number_id text, p_tienda uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM canales_whatsapp WHERE phone_number_id = p_phone_number_id AND tienda_id <> p_tienda)
$$;

-- Conectores que toca sincronizar (el planificador luego trabaja dentro de cada tienda).
CREATE OR REPLACE FUNCTION conectores_pendientes() RETURNS TABLE (id uuid, tienda_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id, tienda_id FROM conectores
  WHERE activo AND (ultimo_sync IS NULL OR ultimo_sync < now() - make_interval(mins => intervalo_min))
$$;
