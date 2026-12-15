"use client";
import { dinero, hace, useDatos, useEventos } from "@/lib/api";
import { Alerta, Insignia, Tarjeta, Titulo, Vacio } from "@/components/ui";
import { useYo } from "@/components/sesion";

interface Resumen {
  necesitan_atencion: number;
  con_asesor: number;
  mias: number;
  activas_24h: number;
  pedidos_por_cobrar: number;
  comprobantes_por_revisar: number;
  ventas_mes: number;
  productos: number;
}

interface Aviso {
  id: string;
  conversacion_id: string;
  tipo: string;
  motivo: string;
  creado_en: string;
  contacto_nombre: string | null;
  contacto_id: string;
  notificaciones: { nombre: string; enviado: boolean; error?: string }[];
}

const TIPOS: Record<string, { texto: string; color: string }> = {
  transferencia: { texto: "Atender", color: "bg-rose-100 text-rose-700" },
  consulta: { texto: "Consulta", color: "bg-amber-100 text-amber-800" },
  comprobante: { texto: "Comprobante", color: "bg-sky-100 text-sky-800" },
  error: { texto: "Error del bot", color: "bg-rose-100 text-rose-700" },
};

function Cifra({ titulo, valor, href, destacado }: { titulo: string; valor: string | number; href?: string; destacado?: boolean }) {
  const contenido = (
    <div className={`rounded-xl border bg-white p-5 shadow-sm ${destacado ? "border-rose-200" : "border-slate-200"}`}>
      <p className="text-sm text-slate-500">{titulo}</p>
      <p className={`mt-1 text-2xl font-semibold ${destacado ? "text-rose-600" : "text-slate-900"}`}>{valor}</p>
    </div>
  );
  return href ? <a href={href}>{contenido}</a> : contenido;
}

export default function Inicio() {
  const yo = useYo();
  const resumen = useDatos<Resumen>("/resumen");
  const avisos = useDatos<Aviso[]>("/avisos");
  useEventos(() => {
    void resumen.recargar();
    void avisos.recargar();
  });
  const r = resumen.datos;
  const bienvenida = typeof window !== "undefined" && location.search.includes("bienvenida");

  return (
    <div className="mx-auto max-w-6xl p-6 lg:p-8">
      <Titulo titulo={`Hola, ${yo.usuario.nombre.split(" ")[0]}`} subtitulo="Esto es lo que pasa hoy en tu tienda." />
      {(bienvenida || r?.productos === 0) && (
        <div className="mb-6">
          <Alerta tipo="info">
            <p className="font-medium">Pon tu tienda en marcha en 3 pasos</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              <li>
                <a className="underline" href="/catalogo">Sube tu catálogo</a> (Excel o CSV) o conecta la base de datos de tu sistema.
              </li>
              <li>
                Completa <a className="underline" href="/ajustes">formas de pago, envíos y sucursales</a>.
              </li>
              <li>
                <a className="underline" href="/simulador">Prueba el bot</a> y luego conecta tu número de WhatsApp en Ajustes.
              </li>
            </ol>
          </Alerta>
        </div>
      )}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Cifra titulo="Necesitan atención" valor={r?.necesitan_atencion ?? "–"} href="/bandeja?filtro=atencion" destacado={!!r?.necesitan_atencion} />
        <Cifra titulo="Asignadas a mí" valor={r?.mias ?? "–"} href="/bandeja?filtro=mias" />
        <Cifra titulo="Comprobantes por revisar" valor={r?.comprobantes_por_revisar ?? "–"} href="/pedidos?estado=comprobante_recibido" destacado={!!r?.comprobantes_por_revisar} />
        <Cifra titulo="Ventas confirmadas del mes" valor={r ? dinero(r.ventas_mes) : "–"} href="/pedidos" />
        <Cifra titulo="Conversaciones (24 h)" valor={r?.activas_24h ?? "–"} href="/bandeja" />
        <Cifra titulo="Con un asesor" valor={r?.con_asesor ?? "–"} href="/bandeja?filtro=asesor" />
        <Cifra titulo="Pedidos por cobrar" valor={r?.pedidos_por_cobrar ?? "–"} href="/pedidos" />
        <Cifra titulo="Productos activos" valor={r?.productos ?? "–"} href="/catalogo" />
      </div>

      <Tarjeta className="mt-6" titulo="Avisos pendientes">
        {avisos.datos?.length ? (
          <ul className="-my-3 divide-y divide-slate-100">
            {avisos.datos.map((a) => (
              <li key={a.id}>
                <a href={`/bandeja?c=${a.conversacion_id}`} className="flex gap-4 py-3 hover:bg-slate-50">
                  <div className="w-28 shrink-0">
                    <Insignia color={TIPOS[a.tipo]?.color}>{TIPOS[a.tipo]?.texto ?? a.tipo}</Insignia>
                    <p className="mt-1 text-xs text-slate-400">{hace(a.creado_en)}</p>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{a.contacto_nombre ?? `+${a.contacto_id}`}</p>
                    <p className="text-sm text-slate-600">{a.motivo}</p>
                    {a.notificaciones?.some((n) => !n.enviado) && (
                      <p className="mt-1 text-xs text-amber-700">
                        Aviso por WhatsApp no enviado: {a.notificaciones.find((n) => !n.enviado)?.error}
                      </p>
                    )}
                  </div>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <Vacio titulo="Todo al día" texto="Cuando el bot necesite a una persona, el aviso aparecerá aquí y le llegará por WhatsApp al equipo." />
        )}
      </Tarjeta>
    </div>
  );
}
