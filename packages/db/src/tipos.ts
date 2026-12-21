// Tipos de las filas de la base de datos, tal como las devuelve pg.
import type { ConfigTienda, Sinonimos, Producto, Entrega, ItemPedido } from "@rimaq/core";

export interface FilaTienda {
  id: string;
  nombre: string;
  slug: string;
  config: ConfigTienda;
  sinonimos: Sinonimos;
  creado_en: Date;
}

export type Rol = "admin" | "vendedor";

export interface FilaUsuario {
  id: string;
  tienda_id: string;
  nombre: string;
  email: string;
  rol: Rol;
  telefono_whatsapp: string | null;
  recibe_avisos: boolean;
  activo: boolean;
  creado_en: Date;
}

export interface FilaCanal {
  id: string;
  tienda_id: string;
  phone_number_id: string;
  waba_id: string | null;
  numero_visible: string | null;
  token_cifrado: string | null;
  activo: boolean;
}

export type FilaProducto = Producto & {
  id: string;
  tienda_id: string;
  activo: boolean;
  origen: "archivo" | "conector" | "manual";
  actualizado_en: Date;
};

export interface FilaConector {
  id: string;
  tienda_id: string;
  nombre: string;
  tipo: "postgres" | "mysql" | "csv_url";
  conexion_cifrada: string;
  consulta: string | null;
  mapeo: Record<string, string>;
  intervalo_min: number;
  activo: boolean;
  ultimo_sync: Date | null;
  ultimo_estado: string | null;
  ultimo_error: string | null;
}

export type EstadoConversacion = "bot" | "asesor" | "cerrada";

export interface FilaConversacion {
  id: string;
  tienda_id: string;
  canal: "whatsapp" | "simulador";
  contacto_id: string;
  contacto_nombre: string | null;
  estado: EstadoConversacion;
  asignada_a: string | null;
  necesita_atencion: boolean;
  motivo_atencion: string | null;
  historial_ia: unknown[];
  ultimo_mensaje_cliente_en: Date | null;
  actualizado_en: Date;
  creado_en: Date;
}

export interface FilaMensaje {
  id: string;
  conversacion_id: string;
  autor: "cliente" | "bot" | "asesor" | "sistema";
  usuario_id: string | null;
  texto: string;
  adjunto: { tipo: string; mime: string; ruta: string } | null;
  creado_en: Date;
}

export type EstadoPedido =
  | "pendiente_pago"
  | "comprobante_recibido"
  | "pagado"
  | "despachado"
  | "entregado"
  | "cancelado";

export interface FilaPedido {
  id: string;
  tienda_id: string;
  numero: string;
  conversacion_id: string | null;
  cliente_nombre: string;
  cliente_contacto: string | null;
  items: ItemPedido[];
  forma_pago: "efectivo" | "transferencia" | "tarjeta" | "diferido";
  entrega: Entrega;
  subtotal: number;
  envio: number;
  total: number;
  estado: EstadoPedido;
  notas: string | null;
  creado_en: Date;
  actualizado_en: Date;
}
