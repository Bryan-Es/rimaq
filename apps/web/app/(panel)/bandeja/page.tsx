"use client";
import { useEffect, useRef, useState } from "react";
import { api, dinero, hace, hora, useDatos, useEventos, ESTADOS_PEDIDO } from "@/lib/api";
import { Boton, Insignia, Selector, Vacio, useToast } from "@/components/ui";
import { useYo } from "@/components/sesion";
import { TextoWhatsApp } from "@/components/texto-whatsapp";

interface ItemLista {
  id: string;
  canal: "whatsapp" | "simulador";
  contacto_id: string;
  contacto_nombre: string | null;
  estado: "bot" | "asesor" | "cerrada";
  asignada_nombre: string | null;
  necesita_atencion: boolean;
  motivo_atencion: string | null;
  actualizado_en: string;
  ultimo_texto: string | null;
  ultimo_autor: string | null;
}

interface Mensaje {
  id: string;
  autor: "cliente" | "bot" | "asesor" | "sistema";
  texto: string;
  adjunto: { tipo: string; mime: string } | null;
  creado_en: string;
  usuario_nombre: string | null;
}

interface Detalle {
  conversacion: ItemLista & { asignada_a: string | null; ultimo_mensaje_cliente_en: string | null };
  mensajes: Mensaje[];
  pedidos: { id: string; numero: string; total: number; estado: string; creado_en: string }[];
  avisos: { id: string; tipo: string; motivo: string; atendido: boolean; creado_en: string; notificaciones: { nombre: string; enviado: boolean; error?: string }[] }[];
}

interface Miembro {
  id: string;
  nombre: string;
  activo: boolean;
}

const FILTROS = [
  { id: "atencion", texto: "Necesitan atención" },
  { id: "mias", texto: "Mías" },
  { id: "asesor", texto: "Con asesor" },
  { id: "bot", texto: "Con el bot" },
  { id: "todas", texto: "Todas" },
];

const nombreDe = (c: Pick<ItemLista, "contacto_nombre" | "contacto_id" | "canal">) =>
  c.contacto_nombre ?? (c.canal === "whatsapp" ? `+${c.contacto_id}` : "Cliente");

function EstadoChip({ c }: { c: ItemLista }) {
  if (c.estado === "asesor") return <Insignia color="bg-indigo-100 text-indigo-800">Asesor{c.asignada_nombre ? `: ${c.asignada_nombre.split(" ")[0]}` : ""}</Insignia>;
  if (c.estado === "cerrada") return <Insignia>Cerrada</Insignia>;
  return <Insignia color="bg-emerald-100 text-emerald-800">Bot</Insignia>;
}

function Burbuja({ m }: { m: Mensaje }) {
  if (m.autor === "sistema") {
    return (
      <div className="my-2 text-center">
        <span className="rounded-full bg-white/80 px-3 py-1 text-xs text-slate-500 shadow-sm">
          {m.texto} · {hora(m.creado_en)}
        </span>
      </div>
    );
  }
  const propio = m.autor !== "cliente";
  return (
    <div className={`flex ${propio ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[78%] rounded-lg px-3 py-2 text-sm shadow-sm ${m.autor === "asesor" ? "bg-indigo-50" : propio ? "bg-[#d9fdd3]" : "bg-white"}`}>
        {propio && <p className="mb-0.5 text-[11px] font-semibold text-slate-500">{m.autor === "bot" ? "🤖 Bot" : `👤 ${m.usuario_nombre ?? "Asesor"}`}</p>}
        {m.adjunto && (
          <a href={`/api/adjuntos/mensaje/${m.id}`} target="_blank" rel="noreferrer" className="mb-1 block">
            {m.adjunto.tipo === "imagen" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/adjuntos/mensaje/${m.id}`} alt="Imagen enviada por el cliente" className="max-h-60 rounded" />
            ) : (
              <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-1 text-xs">📄 Ver PDF</span>
            )}
          </a>
        )}
        <TextoWhatsApp className="burbuja" texto={m.texto.replace(/^\((?:archivo|mensaje de tipo) .*\)$/, "(mensaje que el bot no puede leer)")} />
        <p className="mt-0.5 text-right text-[10px] text-slate-400">{hora(m.creado_en)}</p>
      </div>
    </div>
  );
}

export default function Bandeja() {
  const yo = useYo();
  const toast = useToast();
  const [filtro, setFiltro] = useState("atencion");
  const [q, setQ] = useState("");
  const [seleccion, setSeleccion] = useState<string | null>(null);
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const finRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const p = new URLSearchParams(location.search);
    if (p.get("filtro")) setFiltro(p.get("filtro")!);
    if (p.get("c")) {
      setSeleccion(p.get("c"));
      if (!p.get("filtro")) setFiltro("todas");
    }
  }, []);

  const lista = useDatos<ItemLista[]>(`/conversaciones?filtro=${filtro}&q=${encodeURIComponent(q)}`);
  const detalle = useDatos<Detalle>(seleccion ? `/conversaciones/${seleccion}` : null);
  const equipo = useDatos<Miembro[]>("/equipo");

  useEventos((tipo, datos) => {
    if (tipo === "conversacion" || tipo === "aviso") {
      void lista.recargar();
      if (seleccion && (datos.id === seleccion || datos.conversacionId === seleccion)) void detalle.recargar();
    }
    if (tipo === "pedido" && seleccion) void detalle.recargar();
  });

  useEffect(() => {
    finRef.current?.scrollIntoView({ block: "end" });
  }, [detalle.datos?.mensajes.length, seleccion]);

  function abrir(id: string) {
    setSeleccion(id);
    history.replaceState(null, "", `/bandeja?c=${id}`);
  }

  async function accion(ruta: string, json?: unknown) {
    if (!seleccion) return;
    try {
      await api(`/conversaciones/${seleccion}/${ruta}`, { method: "POST", json });
      await Promise.all([detalle.recargar(), lista.recargar()]);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!texto.trim() || !seleccion) return;
    setEnviando(true);
    try {
      await api(`/conversaciones/${seleccion}/responder`, { method: "POST", json: { texto } });
      setTexto("");
      await detalle.recargar();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setEnviando(false);
    }
  }

  const d = detalle.datos;
  const c = d?.conversacion;
  const ventanaCerrada =
    c?.canal === "whatsapp" && (!c.ultimo_mensaje_cliente_en || Date.now() - new Date(c.ultimo_mensaje_cliente_en).getTime() > 24 * 3600 * 1000);
  const avisosPendientes = d?.avisos.filter((a) => !a.atendido) ?? [];

  return (
    <div className="flex h-full">
      {/* Lista */}
      <div className={`flex w-full flex-col border-r border-slate-200 bg-white md:w-96 ${seleccion ? "hidden md:flex" : "flex"}`}>
        <div className="space-y-2 border-b border-slate-100 p-3">
          <h1 className="px-1 text-lg font-semibold">Conversaciones</h1>
          <div className="flex flex-wrap gap-1">
            {FILTROS.map((f) => (
              <button type="button"
                key={f.id}
                onClick={() => setFiltro(f.id)}
                className={`rounded-full px-2.5 py-1 text-xs ${filtro === f.id ? "bg-marca-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}
              >
                {f.texto}
              </button>
            ))}
          </div>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar por nombre o número"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm outline-none focus:border-marca-500"
          />
        </div>
        <ul className="flex-1 overflow-y-auto">
          {lista.datos?.length === 0 && <Vacio titulo="Sin conversaciones" texto={filtro === "atencion" ? "Nadie necesita atención ahora mismo." : "Aún no hay conversaciones aquí."} />}
          {lista.datos?.map((c) => (
            <li key={c.id}>
              <button type="button"
                onClick={() => abrir(c.id)}
                className={`flex w-full gap-3 border-b border-slate-50 px-4 py-3 text-left hover:bg-slate-50 ${seleccion === c.id ? "bg-marca-50" : ""}`}
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-slate-200 text-sm font-semibold text-slate-600">
                  {nombreDe(c).replace("+", "").slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{nombreDe(c)}</span>
                    {c.canal === "simulador" && <Insignia>Prueba</Insignia>}
                    <span className="ml-auto shrink-0 text-xs text-slate-400">{hace(c.actualizado_en)}</span>
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-slate-500">
                    {c.necesita_atencion ? <span className="font-medium text-rose-600">● {c.motivo_atencion}</span> : c.ultimo_texto}
                  </span>
                  <span className="mt-1 block">
                    <EstadoChip c={c} />
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      {/* Conversación */}
      <div className={`min-w-0 flex-1 flex-col ${seleccion ? "flex" : "hidden md:flex"}`}>
        {!c ? (
          <div className="grid flex-1 place-items-center">
            <Vacio titulo="Elige una conversación" texto="Aquí verás el chat completo, los pedidos del cliente y podrás responder o devolverle la conversación al bot." />
          </div>
        ) : (
          <>
            <header className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-3">
              <button type="button" className="md:hidden" onClick={() => setSeleccion(null)} aria-label="Volver">
                ←
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{nombreDe(c)}</p>
                <p className="text-xs text-slate-500">
                  {c.canal === "whatsapp" ? `WhatsApp +${c.contacto_id}` : "Simulador"} · <EstadoChip c={c} />
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Selector
                  className="w-auto py-1.5"
                  value={c.asignada_a ?? ""}
                  onChange={(e) => e.target.value && accion("asignar", { usuario_id: e.target.value })}
                  aria-label="Responsable"
                >
                  <option value="">Sin responsable</option>
                  {equipo.datos?.filter((m) => m.activo).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nombre}
                    </option>
                  ))}
                </Selector>
                {c.estado === "asesor" ? (
                  <Boton variante="secundario" onClick={() => accion("devolver")}>
                    🤖 Devolver al bot
                  </Boton>
                ) : (
                  <Boton onClick={() => accion("tomar")}>Tomar conversación</Boton>
                )}
              </div>
            </header>

            {avisosPendientes.length > 0 && (
              <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
                {avisosPendientes.map((a) => (
                  <p key={a.id}>
                    <strong>{a.tipo === "transferencia" ? "Para atender" : a.tipo === "comprobante" ? "Comprobante" : a.tipo === "error" ? "Error del bot" : "Consulta"}:</strong> {a.motivo}
                  </p>
                ))}
                <button type="button" onClick={() => accion("atendida")} className="mt-1 text-xs font-medium underline">
                  Marcar como atendido
                </button>
              </div>
            )}

            <div className="flex min-h-0 flex-1">
              <div className="fondo-chat flex-1 space-y-2 overflow-y-auto p-4">
                {d.mensajes.map((m) => (
                  <Burbuja key={m.id} m={m} />
                ))}
                <div ref={finRef} />
              </div>
              {d.pedidos.length > 0 && (
                <aside className="hidden w-64 shrink-0 overflow-y-auto border-l border-slate-200 bg-white p-4 xl:block">
                  <p className="mb-2 text-sm font-semibold">Pedidos del cliente</p>
                  {d.pedidos.map((p) => (
                    <a key={p.id} href={`/pedidos?p=${p.id}`} className="mb-2 block rounded-lg border border-slate-200 p-3 hover:bg-slate-50">
                      <p className="font-mono text-sm font-medium">{p.numero}</p>
                      <p className="text-sm">{dinero(p.total)}</p>
                      <span className="mt-1 inline-block">
                        <Insignia color={ESTADOS_PEDIDO[p.estado]?.color}>{ESTADOS_PEDIDO[p.estado]?.texto}</Insignia>
                      </span>
                    </a>
                  ))}
                </aside>
              )}
            </div>

            <form onSubmit={enviar} className="border-t border-slate-200 bg-white p-3">
              {ventanaCerrada ? (
                <p className="text-sm text-slate-500">
                  Pasaron más de 24 horas desde el último mensaje del cliente: WhatsApp solo permite escribirle con una plantilla aprobada.
                </p>
              ) : (
                <div className="flex gap-2">
                  <textarea
                    value={texto}
                    onChange={(e) => setTexto(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void enviar(e);
                      }
                    }}
                    rows={1}
                    placeholder={c.estado === "bot" ? "Escribe para tomar la conversación y responder…" : `Responder como ${yo.usuario.nombre}…`}
                    className="max-h-32 min-h-10 flex-1 resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-marca-500"
                  />
                  <Boton cargando={enviando} disabled={!texto.trim()}>
                    Enviar
                  </Boton>
                </div>
              )}
            </form>
          </>
        )}
      </div>
    </div>
  );
}
