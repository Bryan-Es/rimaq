"use client";
// Cliente de la API (mismo origen gracias al rewrite de next.config) y utilidades del panel.
import { useCallback, useEffect, useRef, useState } from "react";

export class ErrorApi extends Error {
  constructor(
    readonly status: number,
    mensaje: string,
    readonly detalle?: string[],
  ) {
    super(mensaje);
  }
}

export async function api<T = unknown>(ruta: string, opciones: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...init } = opciones;
  // Solo rutas propias de la API (nunca otra URL ni subir de carpeta).
  if (!/^\/[\w\-/?=&%.:,]*$/.test(ruta) || ruta.includes("..") || ruta.startsWith("//")) throw new Error(`Ruta de API inválida: ${ruta}`);
  const res = await fetch(`/api${ruta}`, {
    ...init,
    credentials: "same-origin",
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...init.headers },
    body: json !== undefined ? JSON.stringify(json) : init.body,
  });
  if (res.status === 401 && typeof window !== "undefined" && !location.pathname.startsWith("/login") && !location.pathname.startsWith("/registro")) {
    location.href = "/login";
  }
  const texto = await res.text();
  const datos = texto ? (() => { try { return JSON.parse(texto); } catch { return texto; } })() : undefined;
  if (!res.ok) {
    const d = datos as { mensaje?: string; detalle?: string[] } | undefined;
    throw new ErrorApi(res.status, d?.mensaje ?? `Error ${res.status}`, d?.detalle);
  }
  return datos as T;
}

/** Carga datos y los recarga cuando cambian las dependencias o cuando se llama a recargar(). */
export function useDatos<T>(ruta: string | null) {
  const [datos, setDatos] = useState<T | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [cargando, setCargando] = useState(true);
  const rutaActual = useRef(ruta);
  rutaActual.current = ruta;

  const recargar = useCallback(async () => {
    if (!ruta) return;
    try {
      const d = await api<T>(ruta);
      if (rutaActual.current === ruta) {
        setDatos(d);
        setError(undefined);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [ruta]);

  useEffect(() => {
    setCargando(true);
    void recargar();
  }, [recargar]);

  return { datos, error, cargando, recargar, setDatos };
}

export type TipoEvento = "conversacion" | "aviso" | "pedido" | "catalogo";

/** Escucha los eventos en vivo de la tienda (Server-Sent Events) y reconecta si se corta. */
export function useEventos(manejador: (tipo: TipoEvento, datos: Record<string, unknown>) => void) {
  const ref = useRef(manejador);
  ref.current = manejador;
  useEffect(() => {
    let fuente: EventSource | undefined;
    let cerrado = false;
    let reintento: ReturnType<typeof setTimeout> | undefined;
    const conectar = () => {
      fuente = new EventSource("/api/eventos");
      for (const tipo of ["conversacion", "aviso", "pedido", "catalogo"] as const) {
        fuente.addEventListener(tipo, (e) => {
          try {
            ref.current(tipo, JSON.parse((e as MessageEvent).data));
          } catch {}
        });
      }
      fuente.onerror = () => {
        fuente?.close();
        if (!cerrado) reintento = setTimeout(conectar, 3000);
      };
    };
    conectar();
    return () => {
      cerrado = true;
      clearTimeout(reintento);
      fuente?.close();
    };
  }, []);
}

export const dinero = (n: number | string | null | undefined) =>
  `$${Number(n ?? 0).toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function hace(fecha: string | Date | null | undefined): string {
  if (!fecha) return "";
  const s = (Date.now() - new Date(fecha).getTime()) / 1000;
  if (s < 60) return "ahora";
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  return new Date(fecha).toLocaleDateString("es-EC", { day: "numeric", month: "short" });
}

export const hora = (fecha: string | Date) =>
  new Date(fecha).toLocaleTimeString("es-EC", { hour: "2-digit", minute: "2-digit" });

export interface Yo {
  tienda: { id: string; nombre: string; slug: string };
  usuario: { id: string; nombre: string; email: string; rol: "admin" | "vendedor"; telefono_whatsapp: string | null; recibe_avisos: boolean };
}

export const ESTADOS_PEDIDO: Record<string, { texto: string; color: string }> = {
  pendiente_pago: { texto: "Pendiente de pago", color: "bg-amber-100 text-amber-800" },
  comprobante_recibido: { texto: "Comprobante por revisar", color: "bg-sky-100 text-sky-800" },
  pagado: { texto: "Pagado", color: "bg-emerald-100 text-emerald-800" },
  despachado: { texto: "Despachado", color: "bg-indigo-100 text-indigo-800" },
  entregado: { texto: "Entregado", color: "bg-slate-200 text-slate-700" },
  cancelado: { texto: "Cancelado", color: "bg-rose-100 text-rose-700" },
};

export const FORMAS_PAGO: Record<string, string> = {
  efectivo: "Efectivo",
  transferencia: "Transferencia",
  tarjeta: "Tarjeta",
  diferido: "Diferido",
};
