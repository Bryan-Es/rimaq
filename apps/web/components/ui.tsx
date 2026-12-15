"use client";
// Componentes básicos del panel.
import { createContext, useCallback, useContext, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

type Variante = "primario" | "secundario" | "peligro" | "fantasma";
const VARIANTES: Record<Variante, string> = {
  primario: "bg-marca-600 text-white hover:bg-marca-700 shadow-sm",
  secundario: "bg-white text-slate-700 border border-slate-300 hover:bg-slate-50",
  peligro: "bg-white text-rose-700 border border-rose-200 hover:bg-rose-50",
  fantasma: "text-slate-600 hover:bg-slate-100",
};

export function Boton({
  variante = "primario",
  cargando,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variante?: Variante; cargando?: boolean }) {
  return (
    <button
      {...props}
      disabled={props.disabled || cargando}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
        VARIANTES[variante],
        className,
      )}
    >
      {cargando && <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />}
      {children}
    </button>
  );
}

export function Etiqueta({ texto, ayuda, children }: { texto: string; ayuda?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{texto}</span>
      {children}
      {ayuda && <span className="mt-1 block text-xs text-slate-500">{ayuda}</span>}
    </label>
  );
}

const base = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm outline-none focus:border-marca-500 focus:ring-2 focus:ring-marca-100";

export const Entrada = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(base, p.className)} />;
export const Area = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={cx(base, "min-h-20", p.className)} />;
export const Selector = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(base, p.className)} />;

export function Interruptor({ activo, onChange, texto }: { activo: boolean; onChange: (v: boolean) => void; texto?: string }) {
  return (
    <button type="button" onClick={() => onChange(!activo)} className="inline-flex items-center gap-2 text-sm text-slate-700">
      <span className={cx("relative h-5 w-9 rounded-full transition", activo ? "bg-marca-600" : "bg-slate-300")}>
        <span className={cx("absolute top-0.5 size-4 rounded-full bg-white shadow transition", activo ? "left-4.5" : "left-0.5")} />
      </span>
      {texto}
    </button>
  );
}

export function Tarjeta({ titulo, accion, children, className }: { titulo?: ReactNode; accion?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-xl border border-slate-200 bg-white shadow-sm", className)}>
      {(titulo || accion) && (
        <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <h2 className="font-semibold text-slate-900">{titulo}</h2>
          {accion}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Insignia({ children, color = "bg-slate-100 text-slate-700" }: { children: ReactNode; color?: string }) {
  return <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", color)}>{children}</span>;
}

export function Vacio({ titulo, texto, children }: { titulo: string; texto?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      <p className="font-medium text-slate-700">{titulo}</p>
      {texto && <p className="max-w-sm text-sm text-slate-500">{texto}</p>}
      {children}
    </div>
  );
}

export function Titulo({ titulo, subtitulo, accion }: { titulo: string; subtitulo?: string; accion?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{titulo}</h1>
        {subtitulo && <p className="mt-1 text-sm text-slate-500">{subtitulo}</p>}
      </div>
      {accion}
    </div>
  );
}

export function Alerta({ tipo = "info", children }: { tipo?: "info" | "error" | "exito" | "aviso"; children: ReactNode }) {
  const colores = {
    info: "border-sky-200 bg-sky-50 text-sky-900",
    error: "border-rose-200 bg-rose-50 text-rose-800",
    exito: "border-emerald-200 bg-emerald-50 text-emerald-900",
    aviso: "border-amber-200 bg-amber-50 text-amber-900",
  };
  return <div className={cx("rounded-lg border px-4 py-3 text-sm", colores[tipo])}>{children}</div>;
}

// ---------- Notificaciones flotantes ----------
interface Toast {
  id: number;
  texto: string;
  tipo: "info" | "error" | "exito";
  enlace?: string;
}
const ContextoToast = createContext<(texto: string, tipo?: Toast["tipo"], enlace?: string) => void>(() => {});
export const useToast = () => useContext(ContextoToast);

export function ProveedorToast({ children }: { children: ReactNode }) {
  const [lista, setLista] = useState<Toast[]>([]);
  const mostrar = useCallback((texto: string, tipo: Toast["tipo"] = "info", enlace?: string) => {
    const id = Date.now() + Math.random();
    setLista((l) => [...l.slice(-3), { id, texto, tipo, enlace }]);
    setTimeout(() => setLista((l) => l.filter((t) => t.id !== id)), tipo === "error" ? 8000 : 6000);
  }, []);
  return (
    <ContextoToast.Provider value={mostrar}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2">
        {lista.map((t) => (
          <div
            key={t.id}
            className={cx(
              "pointer-events-auto rounded-lg border px-4 py-3 text-sm shadow-lg",
              t.tipo === "error" ? "border-rose-200 bg-rose-50 text-rose-800" : t.tipo === "exito" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-slate-200 bg-white text-slate-800",
            )}
          >
            {t.enlace ? (
              <a href={t.enlace} className="block">
                {t.texto}
              </a>
            ) : (
              t.texto
            )}
          </div>
        ))}
      </div>
    </ContextoToast.Provider>
  );
}
