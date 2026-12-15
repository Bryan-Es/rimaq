"use client";
import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { api, useDatos, useEventos, type Yo } from "@/lib/api";
import { ProveedorToast, useToast } from "@/components/ui";
import { Logo } from "@/components/marco-acceso";
import { ContextoYo } from "@/components/sesion";


interface Resumen {
  necesitan_atencion: number;
  mias: number;
  comprobantes_por_revisar: number;
  pedidos_por_cobrar: number;
}

const NAV = [
  { href: "/inicio", texto: "Inicio", icono: "◧" },
  { href: "/bandeja", texto: "Conversaciones", icono: "💬", contador: (r?: Resumen) => r?.necesitan_atencion },
  { href: "/pedidos", texto: "Pedidos", icono: "🧾", contador: (r?: Resumen) => r?.comprobantes_por_revisar },
  { href: "/catalogo", texto: "Catálogo", icono: "📦" },
  { href: "/simulador", texto: "Probar el bot", icono: "📱" },
  { href: "/ajustes", texto: "Ajustes", icono: "⚙️" },
];

function Avisos({ onCambio }: { onCambio: () => void }) {
  const toast = useToast();
  useEventos((tipo, datos) => {
    if (tipo === "aviso" && datos.motivo) {
      const etiqueta = datos.tipo === "transferencia" ? "🔔 Cliente para atender" : datos.tipo === "comprobante" ? "🧾 Comprobante recibido" : datos.tipo === "error" ? "⚠️ El bot falló" : "❓ Consulta";
      toast(`${etiqueta}: ${String(datos.motivo).slice(0, 140)}`, datos.tipo === "error" ? "error" : "info", `/bandeja?c=${datos.conversacionId}`);
      if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.hidden) {
        new Notification(etiqueta, { body: String(datos.motivo).slice(0, 200) });
      }
    }
    if (tipo === "catalogo" && datos.error) toast(`Error al sincronizar el catálogo: ${datos.error}`, "error");
    if (tipo !== "catalogo") onCambio();
  });
  return null;
}

export default function LayoutPanel({ children }: { children: ReactNode }) {
  const ruta = usePathname();
  const [yo, setYo] = useState<Yo>();
  const resumen = useDatos<Resumen>(yo ? "/resumen" : null);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    api<Yo>("/auth/yo").then(setYo).catch(() => {});
    if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
  }, []);
  useEffect(() => {
    setMenu(false);
  }, [ruta]);

  if (!yo) {
    return (
      <div className="grid h-full place-items-center text-sm text-slate-500">
        <span className="size-6 animate-spin rounded-full border-2 border-marca-600 border-t-transparent" />
      </div>
    );
  }

  async function salir() {
    await api("/auth/salir", { method: "POST" });
    location.href = "/login";
  }

  return (
    <ContextoYo.Provider value={yo}>
      <ProveedorToast>
        <Avisos onCambio={() => void resumen.recargar()} />
        <div className="flex h-full">
          <aside
            className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-slate-200 bg-white transition-transform lg:static lg:translate-x-0 ${menu ? "translate-x-0" : "-translate-x-full"}`}
          >
            <div className="px-5 pt-5 pb-4">
              <Logo />
              <p className="mt-3 truncate text-sm font-medium text-slate-700">{yo.tienda.nombre}</p>
            </div>
            <nav className="flex-1 space-y-0.5 px-3">
              {NAV.map((n) => {
                const activo = ruta.startsWith(n.href);
                const c = n.contador?.(resumen.datos);
                return (
                  <a
                    key={n.href}
                    href={n.href}
                    className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm ${activo ? "bg-marca-50 font-medium text-marca-900" : "text-slate-600 hover:bg-slate-50"}`}
                  >
                    <span className="w-5 text-center">{n.icono}</span>
                    <span className="flex-1">{n.texto}</span>
                    {!!c && <span className="rounded-full bg-rose-500 px-1.5 text-xs font-semibold text-white">{c}</span>}
                  </a>
                );
              })}
            </nav>
            <div className="border-t border-slate-100 p-4 text-sm">
              <p className="truncate font-medium">{yo.usuario.nombre}</p>
              <p className="text-xs text-slate-500">{yo.usuario.rol === "admin" ? "Administrador" : "Vendedor"}</p>
              <button type="button" onClick={salir} className="mt-2 text-xs text-slate-500 hover:text-slate-800">
                Cerrar sesión
              </button>
            </div>
          </aside>
          {menu && <button type="button" aria-label="Cerrar menú" className="fixed inset-0 z-30 bg-black/20 lg:hidden" onClick={() => setMenu(false)} />}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-3 lg:hidden">
              <button type="button" onClick={() => setMenu(true)} className="text-xl" aria-label="Abrir menú">
                ☰
              </button>
              <Logo />
            </div>
            <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
          </div>
        </div>
      </ProveedorToast>
    </ContextoYo.Provider>
  );
}
