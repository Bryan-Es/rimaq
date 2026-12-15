"use client";
import { useEffect, useState } from "react";
import { api, dinero, hace, useDatos, useEventos, ESTADOS_PEDIDO, FORMAS_PAGO } from "@/lib/api";
import { Alerta, Boton, Entrada, Insignia, Interruptor, Selector, Titulo, Vacio, useToast } from "@/components/ui";

interface Item {
  sku: string;
  nombre: string;
  cantidad: number;
  precio_unitario: number;
}
type Entrega = { tipo: "retiro"; sucursal: string } | { tipo: "envio"; ciudad: string; direccion: string; referencia?: string };

interface Pedido {
  id: string;
  numero: string;
  cliente_nombre: string;
  cliente_contacto: string | null;
  items: Item[];
  forma_pago: string;
  entrega: Entrega;
  subtotal: number;
  envio: number;
  total: number;
  estado: string;
  notas?: string | null;
  creado_en: string;
  conversacion_id: string | null;
  comprobantes_pendientes?: number;
}

interface Comprobante {
  id: string;
  banco: string | null;
  monto: number | null;
  fecha: string | null;
  referencia: string | null;
  beneficiario: string | null;
  coincide_monto: boolean | null;
  beneficiario_ok: boolean | null;
  adjunto: { tipo: string } | null;
  estado: "pendiente" | "aprobado" | "rechazado";
  revisado_por_nombre: string | null;
  creado_en: string;
}

const entregaTexto = (e: Entrega) => (e.tipo === "retiro" ? `Retira en ${e.sucursal}` : `Envío a ${e.ciudad}: ${e.direccion}${e.referencia ? ` (${e.referencia})` : ""}`);

function DetallePedido({ id, onCerrar, onCambio }: { id: string; onCerrar: () => void; onCambio: () => void }) {
  const toast = useToast();
  const { datos, recargar } = useDatos<{ pedido: Pedido; comprobantes: Comprobante[] }>(`/pedidos/${id}`);
  const [avisar, setAvisar] = useState(true);
  const [total, setTotal] = useState("");
  const [trabajando, setTrabajando] = useState(false);
  useEventos((tipo) => tipo === "pedido" && void recargar());
  useEffect(() => {
    setTotal(datos ? String(datos.pedido.total) : "");
  }, [datos]);
  useEffect(() => {
    const alPresionar = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCerrar();
    };
    window.addEventListener("keydown", alPresionar);
    return () => window.removeEventListener("keydown", alPresionar);
  }, [onCerrar]);

  if (!datos) return null;
  const p = datos.pedido;

  async function ejecutar(fn: () => Promise<{ aviso_cliente?: string } | unknown>, exito: string) {
    setTrabajando(true);
    try {
      const r = (await fn()) as { aviso_cliente?: string } | undefined;
      toast(r?.aviso_cliente ?? exito, r?.aviso_cliente ? "error" : "exito");
      await recargar();
      onCambio();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setTrabajando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button type="button" aria-label="Cerrar detalle" className="absolute inset-0 bg-black/20" onClick={onCerrar} />
      <div role="dialog" aria-modal="true" aria-label={`Pedido ${p.numero}`} className="relative h-full w-full max-w-lg overflow-y-auto bg-white shadow-xl">
        <header className="flex items-start justify-between border-b border-slate-100 p-5">
          <div>
            <p className="font-mono text-lg font-semibold">{p.numero}</p>
            <p className="text-sm text-slate-500">
              {p.cliente_nombre} · {new Date(p.creado_en).toLocaleString("es-EC")}
            </p>
          </div>
          <button type="button" onClick={onCerrar} className="text-xl text-slate-400 hover:text-slate-700" aria-label="Cerrar">
            ×
          </button>
        </header>
        <div className="space-y-5 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Insignia color={ESTADOS_PEDIDO[p.estado]?.color}>{ESTADOS_PEDIDO[p.estado]?.texto}</Insignia>
            <Insignia>{FORMAS_PAGO[p.forma_pago]}</Insignia>
            {p.conversacion_id && (
              <a href={`/bandeja?c=${p.conversacion_id}`} className="ml-auto text-sm text-marca-700 hover:underline">
                Ver conversación →
              </a>
            )}
          </div>

          <table className="w-full text-sm">
            <tbody>
              {p.items.map((i) => (
                <tr key={i.sku} className="border-b border-slate-100">
                  <td className="py-2">
                    {i.cantidad} × {i.nombre}
                  </td>
                  <td className="py-2 text-right">{dinero(i.precio_unitario * i.cantidad)}</td>
                </tr>
              ))}
              <tr>
                <td className="pt-2 text-slate-500">Envío</td>
                <td className="pt-2 text-right">{p.envio > 0 ? dinero(p.envio) : "Gratis / retiro"}</td>
              </tr>
              <tr className="font-semibold">
                <td className="pt-1">Total</td>
                <td className="pt-1 text-right">{dinero(p.total)}</td>
              </tr>
            </tbody>
          </table>
          <p className="text-sm text-slate-600">{entregaTexto(p.entrega)}</p>
          {p.notas && <p className="rounded-lg bg-slate-50 p-3 text-xs whitespace-pre-line text-slate-600">{p.notas}</p>}

          <section>
            <h3 className="mb-2 text-sm font-semibold">Comprobantes</h3>
            {datos.comprobantes.length === 0 && <p className="text-sm text-slate-500">El cliente aún no envía un comprobante.</p>}
            {datos.comprobantes.map((k) => (
              <div key={k.id} className="mb-3 rounded-lg border border-slate-200 p-3">
                <div className="flex gap-3">
                  {k.adjunto && (
                    <a href={`/api/adjuntos/comprobante/${k.id}`} target="_blank" rel="noreferrer" className="shrink-0">
                      {k.adjunto.tipo === "imagen" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={`/api/adjuntos/comprobante/${k.id}`} alt="Comprobante" className="h-28 w-20 rounded object-cover" />
                      ) : (
                        <span className="grid h-28 w-20 place-items-center rounded bg-slate-100 text-xs">📄 PDF</span>
                      )}
                    </a>
                  )}
                  <dl className="grid flex-1 grid-cols-2 gap-x-3 gap-y-1 text-xs">
                    <dt className="text-slate-500">Banco</dt>
                    <dd>{k.banco ?? "–"}</dd>
                    <dt className="text-slate-500">Monto</dt>
                    <dd className={k.coincide_monto ? "text-emerald-700" : "font-semibold text-rose-600"}>
                      {dinero(k.monto)} {k.coincide_monto ? "✓" : "≠ total"}
                    </dd>
                    <dt className="text-slate-500">Referencia</dt>
                    <dd>{k.referencia ?? "–"}</dd>
                    <dt className="text-slate-500">Beneficiario</dt>
                    <dd className={k.beneficiario_ok === false ? "text-rose-600" : ""}>{k.beneficiario ?? "–"}</dd>
                    <dt className="text-slate-500">Fecha</dt>
                    <dd>{k.fecha ?? "–"}</dd>
                  </dl>
                </div>
                {k.estado === "pendiente" ? (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Boton cargando={trabajando} onClick={() => ejecutar(() => api(`/comprobantes/${k.id}/revisar`, { method: "POST", json: { aprobado: true, avisar_cliente: avisar } }), "Pago confirmado")}>
                      Confirmar pago
                    </Boton>
                    <Boton variante="peligro" disabled={trabajando} onClick={() => ejecutar(() => api(`/comprobantes/${k.id}/revisar`, { method: "POST", json: { aprobado: false, avisar_cliente: avisar } }), "Comprobante rechazado")}>
                      Rechazar
                    </Boton>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-slate-500">
                    {k.estado === "aprobado" ? "✅ Aprobado" : "❌ Rechazado"}
                    {k.revisado_por_nombre ? ` por ${k.revisado_por_nombre}` : ""}
                  </p>
                )}
              </div>
            ))}
            <p className="text-xs text-slate-500">Revisa en tu banca en línea que el dinero se haya acreditado antes de confirmar.</p>
          </section>

          <section className="space-y-3 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold">Actualizar pedido</h3>
            <Interruptor activo={avisar} onChange={setAvisar} texto="Avisar al cliente por su conversación" />
            <div className="flex flex-wrap gap-2">
              {(["pagado", "despachado", "entregado", "cancelado"] as const)
                .filter((e) => e !== p.estado)
                .map((e) => (
                  <Boton key={e} variante={e === "cancelado" ? "peligro" : "secundario"} disabled={trabajando} onClick={() => ejecutar(() => api(`/pedidos/${p.id}`, { method: "PATCH", json: { estado: e, avisar_cliente: avisar } }), `Pedido: ${ESTADOS_PEDIDO[e].texto}`)}>
                    {ESTADOS_PEDIDO[e].texto}
                  </Boton>
                ))}
            </div>
            <div className="flex items-end gap-2">
              <label className="flex-1 text-sm">
                <span className="mb-1 block text-slate-600">Total acordado (p. ej. con descuento)</span>
                <Entrada type="number" step="0.01" min="0" value={total} onChange={(e) => setTotal(e.target.value)} />
              </label>
              <Boton variante="secundario" disabled={trabajando || Number(total) === p.total || !(Number(total) > 0)} onClick={() => ejecutar(() => api(`/pedidos/${p.id}`, { method: "PATCH", json: { total: Number(total) } }), "Total actualizado")}>
                Guardar total
              </Boton>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export default function Pedidos() {
  const [estado, setEstado] = useState("");
  const [q, setQ] = useState("");
  const [abierto, setAbierto] = useState<string | null>(null);
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    if (p.get("estado")) setEstado(p.get("estado")!);
    if (p.get("p")) setAbierto(p.get("p"));
  }, []);
  const lista = useDatos<Pedido[]>(`/pedidos?estado=${estado}&q=${encodeURIComponent(q)}`);
  useEventos((tipo) => tipo === "pedido" && void lista.recargar());

  return (
    <div className="mx-auto max-w-6xl p-6 lg:p-8">
      <Titulo titulo="Pedidos" subtitulo="Los pedidos que arma el bot. Revisa comprobantes y actualiza el estado." />
      <div className="mb-4 flex flex-wrap gap-2">
        <Selector className="w-auto" value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS_PEDIDO).map(([k, v]) => (
            <option key={k} value={k}>
              {v.texto}
            </option>
          ))}
        </Selector>
        <Entrada className="max-w-xs" placeholder="Buscar número o cliente" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {lista.error && <Alerta tipo="error">{lista.error}</Alerta>}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        {lista.datos?.length === 0 ? (
          <Vacio titulo="No hay pedidos" texto="Cuando un cliente confirme una compra con el bot, el pedido aparecerá aquí." />
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500 uppercase">
              <tr>
                <th className="px-4 py-3">Pedido</th>
                <th className="px-4 py-3">Cliente</th>
                <th className="px-4 py-3">Entrega</th>
                <th className="px-4 py-3">Pago</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lista.datos?.map((p) => (
                <tr key={p.id} onClick={() => setAbierto(p.id)} className="cursor-pointer hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <p className="font-mono font-medium">{p.numero}</p>
                    <p className="text-xs text-slate-400">{hace(p.creado_en)}</p>
                  </td>
                  <td className="px-4 py-3">{p.cliente_nombre}</td>
                  <td className="max-w-56 truncate px-4 py-3 text-slate-600">{p.entrega.tipo === "retiro" ? `Retiro · ${p.entrega.sucursal}` : `Envío · ${p.entrega.ciudad}`}</td>
                  <td className="px-4 py-3">{FORMAS_PAGO[p.forma_pago]}</td>
                  <td className="px-4 py-3 text-right font-medium">{dinero(p.total)}</td>
                  <td className="px-4 py-3">
                    <Insignia color={ESTADOS_PEDIDO[p.estado]?.color}>{ESTADOS_PEDIDO[p.estado]?.texto}</Insignia>
                    {!!p.comprobantes_pendientes && <span className="ml-1 text-xs text-sky-700">🧾</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {abierto && <DetallePedido id={abierto} onCerrar={() => setAbierto(null)} onCambio={() => void lista.recargar()} />}
    </div>
  );
}
