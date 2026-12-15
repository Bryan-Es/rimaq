import type { ReactNode } from "react";

export function Logo({ claro }: { claro?: boolean }) {
  return (
    <span className={`flex items-center gap-2 text-lg font-semibold tracking-tight ${claro ? "text-white" : "text-slate-900"}`}>
      <span className="grid size-8 place-items-center rounded-lg bg-marca-600 text-white">R</span>{" "}
      Rimaq
    </span>
  );
}

export function MarcoAcceso({ titulo, children, pie }: { titulo: string; children: ReactNode; pie?: ReactNode }) {
  return (
    <main className="grid min-h-full lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-marca-900 p-10 text-marca-50 lg:flex">
        <Logo claro />
        <div>
          <p className="text-3xl leading-snug font-semibold text-white">Tu mejor vendedor, atendiendo por WhatsApp a toda hora.</p>
          <p className="mt-4 max-w-md text-marca-100/80">
            Responde con tus precios y tu stock reales, arma el pedido, revisa comprobantes y te avisa cuando un cliente necesita a una persona.
          </p>
        </div>
        <p className="text-sm text-marca-100/60">Hecho en Ecuador</p>
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <Logo />
          </div>
          <h1 className="mb-6 text-2xl font-semibold tracking-tight">{titulo}</h1>
          {children}
          {pie && <p className="mt-6 text-center text-sm text-slate-500">{pie}</p>}
        </div>
      </div>
    </main>
  );
}
