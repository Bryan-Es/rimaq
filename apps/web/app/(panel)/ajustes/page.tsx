"use client";
import { useEffect, useState } from "react";
import { api, useDatos, ErrorApi } from "@/lib/api";
import { Alerta, Area, Boton, Entrada, Etiqueta, Insignia, Interruptor, Selector, Tarjeta, Titulo, useToast } from "@/components/ui";
import { useYo } from "@/components/sesion";

// Mismo formato que ConfigTiendaSchema en @rimaq/core
interface Config {
  rubro: string;
  descripcion: string;
  horario_atencion: string;
  sucursales: { ciudad: string; direccion: string; horario: string }[];
  iva: string;
  formas_de_pago: {
    efectivo: { activo: boolean; descripcion: string; solo_con_entrega: ("retiro" | "envio")[] };
    transferencia: { activo: boolean; titular: string; ruc: string; cuentas: { banco: string; tipo: string; numero: string }[]; otros: string };
    tarjeta: { activo: boolean; descripcion: string; link_de_pago: string };
    diferido: { activo: boolean; descripcion: string; sin_intereses_meses: number[]; con_intereses_meses: number[]; tasa_anual_aprox_pct: number };
  };
  envios: {
    activo: boolean;
    tarifas: { zona: string; costo: number; tiempo: string; lugares: string[]; por_defecto: boolean }[];
    envio_gratis_desde: number | null;
    envio_gratis_excepto_zonas: string[];
  };
  garantia: string;
  politicas: string;
  prefijo_pedidos: string;
  indicaciones_extra: string;
}

interface Tienda {
  nombre: string;
  config: Config;
  sinonimos: { frases?: Record<string, string[]>; palabras?: string[][] };
}

const lista = (t: string) => t.split(",").map((s) => s.trim()).filter(Boolean);
const numeros = (t: string) => lista(t).map(Number).filter((n) => Number.isInteger(n) && n > 0);
const mensajeError = (e: unknown) => (e instanceof ErrorApi && e.detalle?.length ? `${e.message}: ${e.detalle.join("; ")}` : (e as Error).message);

function Fila({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-4 sm:grid-cols-2">{children}</div>;
}

function FormTienda({ tienda, guardar }: { tienda: Tienda; guardar: (t: Tienda) => Promise<void> }) {
  const [t, setT] = useState(tienda);
  const c = t.config;
  const setC = (cambios: Partial<Config>) => setT({ ...t, config: { ...c, ...cambios } });
  const fp = c.formas_de_pago;
  const setFp = <K extends keyof Config["formas_de_pago"]>(k: K, v: Partial<Config["formas_de_pago"][K]>) =>
    setC({ formas_de_pago: { ...fp, [k]: { ...fp[k], ...v } } });
  const env = c.envios;
  const setEnv = (v: Partial<Config["envios"]>) => setC({ envios: { ...env, ...v } });
  const [guardando, setGuardando] = useState(false);

  async function enviar() {
    setGuardando(true);
    await guardar(t).finally(() => setGuardando(false));
  }

  return (
    <div className="space-y-6">
      <Tarjeta titulo="Tu tienda">
        <div className="space-y-4">
          <Fila>
            <Etiqueta texto="Nombre">
              <Entrada value={t.nombre} onChange={(e) => setT({ ...t, nombre: e.target.value })} />
            </Etiqueta>
            <Etiqueta texto="¿Qué vende?" ayuda="Ej.: tienda de tecnología">
              <Entrada value={c.rubro} onChange={(e) => setC({ rubro: e.target.value })} />
            </Etiqueta>
          </Fila>
          <Etiqueta texto="Descripción" ayuda="El bot la usa para presentar la tienda.">
            <Area value={c.descripcion} onChange={(e) => setC({ descripcion: e.target.value })} />
          </Etiqueta>
          <Fila>
            <Etiqueta texto="Horario de atención de asesores">
              <Entrada value={c.horario_atencion} onChange={(e) => setC({ horario_atencion: e.target.value })} />
            </Etiqueta>
            <Etiqueta texto="Prefijo de pedidos" ayuda="Ej.: TM → TM-7K3Q9P">
              <Entrada value={c.prefijo_pedidos} maxLength={6} onChange={(e) => setC({ prefijo_pedidos: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} />
            </Etiqueta>
          </Fila>
          <Etiqueta texto="IVA" ayuda="Cómo explicar el IVA en los precios.">
            <Entrada value={c.iva} onChange={(e) => setC({ iva: e.target.value })} />
          </Etiqueta>
          <Fila>
            <Etiqueta texto="Garantía">
              <Area value={c.garantia} onChange={(e) => setC({ garantia: e.target.value })} />
            </Etiqueta>
            <Etiqueta texto="Políticas de cambios y devoluciones">
              <Area value={c.politicas} onChange={(e) => setC({ politicas: e.target.value })} />
            </Etiqueta>
          </Fila>
          <Etiqueta texto="Indicaciones extra para el bot" ayuda="Tono, promociones vigentes, temas a evitar. Máximo 2000 caracteres.">
            <Area maxLength={2000} value={c.indicaciones_extra} onChange={(e) => setC({ indicaciones_extra: e.target.value })} placeholder="Ej.: Esta semana hay 10% de descuento en mouses. No prometas fechas de llegada de mercadería." />
          </Etiqueta>
        </div>
      </Tarjeta>

      <Tarjeta titulo="Sucursales" accion={<Boton variante="secundario" onClick={() => setC({ sucursales: [...c.sucursales, { ciudad: "", direccion: "", horario: "" }] })}>+ Agregar</Boton>}>
        {c.sucursales.length === 0 && <p className="text-sm text-slate-500">Sin sucursales: el bot no ofrecerá retiro en tienda.</p>}
        <div className="space-y-3">
          {c.sucursales.map((s, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[10rem_1fr_1fr_auto]">
              <Entrada placeholder="Ciudad" value={s.ciudad} onChange={(e) => setC({ sucursales: c.sucursales.map((x, j) => (j === i ? { ...x, ciudad: e.target.value } : x)) })} />
              <Entrada placeholder="Dirección" value={s.direccion} onChange={(e) => setC({ sucursales: c.sucursales.map((x, j) => (j === i ? { ...x, direccion: e.target.value } : x)) })} />
              <Entrada placeholder="Horario" value={s.horario} onChange={(e) => setC({ sucursales: c.sucursales.map((x, j) => (j === i ? { ...x, horario: e.target.value } : x)) })} />
              <Boton variante="fantasma" onClick={() => setC({ sucursales: c.sucursales.filter((_, j) => j !== i) })}>
                Quitar
              </Boton>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">La ciudad debe coincidir con la del stock del catálogo (p. ej. stock_quito → Quito).</p>
      </Tarjeta>

      <Tarjeta titulo="Formas de pago">
        <div className="space-y-6">
          <div className="space-y-3">
            <Interruptor activo={fp.efectivo.activo} onChange={(v) => setFp("efectivo", { activo: v })} texto="Efectivo" />
            {fp.efectivo.activo && (
              <Fila>
                <Etiqueta texto="Descripción">
                  <Entrada value={fp.efectivo.descripcion} onChange={(e) => setFp("efectivo", { descripcion: e.target.value })} />
                </Etiqueta>
                <Etiqueta texto="Se acepta con">
                  <Selector
                    value={fp.efectivo.solo_con_entrega.join(",")}
                    onChange={(e) => setFp("efectivo", { solo_con_entrega: e.target.value.split(",") as ("retiro" | "envio")[] })}
                  >
                    <option value="retiro">Solo al retirar en tienda</option>
                    <option value="retiro,envio">Retiro y contra entrega</option>
                    <option value="envio">Solo contra entrega</option>
                  </Selector>
                </Etiqueta>
              </Fila>
            )}
          </div>
          <div className="space-y-3 border-t border-slate-100 pt-5">
            <Interruptor activo={fp.transferencia.activo} onChange={(v) => setFp("transferencia", { activo: v })} texto="Transferencia o depósito" />
            {fp.transferencia.activo && (
              <>
                <Fila>
                  <Etiqueta texto="Titular de las cuentas">
                    <Entrada value={fp.transferencia.titular} onChange={(e) => setFp("transferencia", { titular: e.target.value })} />
                  </Etiqueta>
                  <Etiqueta texto="RUC o cédula">
                    <Entrada value={fp.transferencia.ruc} onChange={(e) => setFp("transferencia", { ruc: e.target.value })} />
                  </Etiqueta>
                </Fila>
                {fp.transferencia.cuentas.map((k, i) => (
                  <div key={i} className="grid gap-2 sm:grid-cols-[1fr_9rem_1fr_auto]">
                    <Entrada placeholder="Banco" value={k.banco} onChange={(e) => setFp("transferencia", { cuentas: fp.transferencia.cuentas.map((x, j) => (j === i ? { ...x, banco: e.target.value } : x)) })} />
                    <Selector value={k.tipo} onChange={(e) => setFp("transferencia", { cuentas: fp.transferencia.cuentas.map((x, j) => (j === i ? { ...x, tipo: e.target.value } : x)) })}>
                      <option value="ahorros">Ahorros</option>
                      <option value="corriente">Corriente</option>
                    </Selector>
                    <Entrada placeholder="Número" value={k.numero} onChange={(e) => setFp("transferencia", { cuentas: fp.transferencia.cuentas.map((x, j) => (j === i ? { ...x, numero: e.target.value } : x)) })} />
                    <Boton variante="fantasma" onClick={() => setFp("transferencia", { cuentas: fp.transferencia.cuentas.filter((_, j) => j !== i) })}>
                      Quitar
                    </Boton>
                  </div>
                ))}
                <Boton variante="secundario" onClick={() => setFp("transferencia", { cuentas: [...fp.transferencia.cuentas, { banco: "", tipo: "ahorros", numero: "" }] })}>
                  + Agregar cuenta
                </Boton>
                <Etiqueta texto="Otros medios" ayuda="Ej.: También DeUna o Payphone.">
                  <Entrada value={fp.transferencia.otros} onChange={(e) => setFp("transferencia", { otros: e.target.value })} />
                </Etiqueta>
              </>
            )}
          </div>
          <div className="space-y-3 border-t border-slate-100 pt-5">
            <Interruptor activo={fp.tarjeta.activo} onChange={(v) => setFp("tarjeta", { activo: v })} texto="Tarjeta (un solo pago)" />
            {fp.tarjeta.activo && (
              <Etiqueta texto="Cómo se cobra" ayuda="Lo que el bot le dice al cliente después del pedido.">
                <Entrada value={fp.tarjeta.link_de_pago} onChange={(e) => setFp("tarjeta", { link_de_pago: e.target.value })} />
              </Etiqueta>
            )}
          </div>
          <div className="space-y-3 border-t border-slate-100 pt-5">
            <Interruptor activo={fp.diferido.activo} onChange={(v) => setFp("diferido", { activo: v })} texto="Diferido con tarjeta de crédito" />
            {fp.diferido.activo && (
              <Fila>
                <Etiqueta texto="Meses sin intereses" ayuda="Separados por coma: 3, 6">
                  <Entrada defaultValue={fp.diferido.sin_intereses_meses.join(", ")} onBlur={(e) => setFp("diferido", { sin_intereses_meses: numeros(e.target.value) })} />
                </Etiqueta>
                <Etiqueta texto="Meses con intereses" ayuda="Separados por coma: 9, 12">
                  <Entrada defaultValue={fp.diferido.con_intereses_meses.join(", ")} onBlur={(e) => setFp("diferido", { con_intereses_meses: numeros(e.target.value) })} />
                </Etiqueta>
                <Etiqueta texto="Tasa anual aproximada (%)">
                  <Entrada type="number" step="0.1" value={fp.diferido.tasa_anual_aprox_pct} onChange={(e) => setFp("diferido", { tasa_anual_aprox_pct: Number(e.target.value) })} />
                </Etiqueta>
              </Fila>
            )}
          </div>
        </div>
      </Tarjeta>

      <Tarjeta titulo="Envíos">
        <div className="space-y-4">
          <Interruptor activo={env.activo} onChange={(v) => setEnv({ activo: v })} texto="Hacemos envíos" />
          {env.activo && (
            <>
              {env.tarifas.map((z, i) => (
                <div key={i} className="space-y-2 rounded-lg border border-slate-200 p-3">
                  <div className="grid gap-2 sm:grid-cols-[1fr_7rem_1fr_auto]">
                    <Entrada placeholder="Zona" value={z.zona} onChange={(e) => setEnv({ tarifas: env.tarifas.map((x, j) => (j === i ? { ...x, zona: e.target.value } : x)) })} />
                    <Entrada type="number" step="0.01" min={0} placeholder="Costo" value={z.costo} onChange={(e) => setEnv({ tarifas: env.tarifas.map((x, j) => (j === i ? { ...x, costo: Number(e.target.value) } : x)) })} />
                    <Entrada placeholder="Tiempo de entrega" value={z.tiempo} onChange={(e) => setEnv({ tarifas: env.tarifas.map((x, j) => (j === i ? { ...x, tiempo: e.target.value } : x)) })} />
                    <Boton variante="fantasma" onClick={() => setEnv({ tarifas: env.tarifas.filter((_, j) => j !== i) })}>
                      Quitar
                    </Boton>
                  </div>
                  {z.por_defecto ? (
                    <p className="text-xs text-slate-500">Zona por defecto: se usa para cualquier ciudad que no esté en otra zona.</p>
                  ) : (
                    <Entrada
                      placeholder="Ciudades o sectores separados por coma: cuenca, ambato, manta"
                      defaultValue={z.lugares.join(", ")}
                      onBlur={(e) => setEnv({ tarifas: env.tarifas.map((x, j) => (j === i ? { ...x, lugares: lista(e.target.value) } : x)) })}
                    />
                  )}
                  <label className="flex items-center gap-2 text-xs text-slate-600">
                    <input type="radio" name="por_defecto" checked={z.por_defecto} onChange={() => setEnv({ tarifas: env.tarifas.map((x, j) => ({ ...x, por_defecto: j === i })) })} />{" "}
                    Usar como zona por defecto
                  </label>
                </div>
              ))}
              <Boton variante="secundario" onClick={() => setEnv({ tarifas: [...env.tarifas, { zona: "", costo: 0, tiempo: "", lugares: [], por_defecto: env.tarifas.length === 0 }] })}>
                + Agregar zona
              </Boton>
              <Fila>
                <Etiqueta texto="Envío gratis desde ($)" ayuda="Vacío = sin envío gratis.">
                  <Entrada type="number" min={0} value={env.envio_gratis_desde ?? ""} onChange={(e) => setEnv({ envio_gratis_desde: e.target.value === "" ? null : Number(e.target.value) })} />
                </Etiqueta>
                <Etiqueta texto="Excepto en las zonas" ayuda="Nombres de zona separados por coma.">
                  <Entrada defaultValue={env.envio_gratis_excepto_zonas.join(", ")} onBlur={(e) => setEnv({ envio_gratis_excepto_zonas: lista(e.target.value) })} />
                </Etiqueta>
              </Fila>
            </>
          )}
        </div>
      </Tarjeta>

      <div className="sticky bottom-0 -mx-1 flex justify-end bg-gradient-to-t from-slate-50 via-slate-50 to-transparent px-1 pt-6 pb-2">
        <Boton onClick={enviar} cargando={guardando}>
          Guardar cambios
        </Boton>
      </div>
    </div>
  );
}

function Sinonimos({ tienda, onGuardado }: { tienda: Tienda; onGuardado: () => void }) {
  const toast = useToast();
  const [frases, setFrases] = useState(
    Object.entries(tienda.sinonimos.frases ?? {})
      .map(([k, v]) => `${k}: ${v.join(", ")}`)
      .join("\n"),
  );
  const [palabras, setPalabras] = useState((tienda.sinonimos.palabras ?? []).map((g) => g.join(", ")).join("\n"));
  async function guardar() {
    const f: Record<string, string[]> = {};
    for (const linea of frases.split("\n")) {
      const [k, v] = linea.split(":");
      if (k?.trim() && v) f[k.trim()] = lista(v);
    }
    const p = palabras.split("\n").map(lista).filter((g) => g.length > 0);
    try {
      await api("/tienda/sinonimos", { method: "PUT", json: { frases: f, palabras: p } });
      toast("Sinónimos guardados", "exito");
      onGuardado();
    } catch (e) {
      toast(mensajeError(e), "error");
    }
  }
  return (
    <Tarjeta titulo="Sinónimos de búsqueda">
      <div className="space-y-4">
        <p className="text-sm text-slate-600">Así el bot entiende cómo hablan tus clientes. Por ejemplo, que "tipo c" es lo mismo que "USB-C".</p>
        <Etiqueta texto="Palabras equivalentes" ayuda="Una línea por grupo; la primera palabra es la principal. Ej.: celular, teléfono, móvil">
          <Area className="min-h-40 font-mono" value={palabras} onChange={(e) => setPalabras(e.target.value)} />
        </Etiqueta>
        <Etiqueta texto="Frases" ayuda="término: variantes. Ej.: usbc: tipo c, type c, usb c">
          <Area className="min-h-32 font-mono" value={frases} onChange={(e) => setFrases(e.target.value)} />
        </Etiqueta>
        <Boton onClick={guardar}>Guardar sinónimos</Boton>
      </div>
    </Tarjeta>
  );
}

interface Canal {
  canal: { phone_number_id: string; waba_id: string | null; numero_visible: string | null; activo: boolean; token: string } | null;
  webhook: { ruta: string; verify_token_configurado: boolean; firma_configurada: boolean };
}

function WhatsApp() {
  const toast = useToast();
  const { datos, recargar } = useDatos<Canal>("/canal-whatsapp");
  const [f, setF] = useState({ phone_number_id: "", waba_id: "", token: "" });
  const [guardando, setGuardando] = useState(false);
  useEffect(() => {
    if (datos?.canal) setF({ phone_number_id: datos.canal.phone_number_id, waba_id: datos.canal.waba_id ?? "", token: "" });
  }, [datos]);

  async function guardar() {
    setGuardando(true);
    try {
      const r = await api<{ numero_visible: string }>("/canal-whatsapp", {
        method: "PUT",
        json: { phone_number_id: f.phone_number_id, waba_id: f.waba_id || null, token: f.token || undefined },
      });
      toast(`Número ${r.numero_visible} conectado`, "exito");
      setF({ ...f, token: "" });
      void recargar();
    } catch (e) {
      toast(mensajeError(e), "error");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div className="space-y-6">
      <Tarjeta titulo="Número de WhatsApp de la tienda">
        <div className="space-y-4">
          {datos?.canal && (
            <Alerta tipo="exito">
              Conectado: <strong>{datos.canal.numero_visible ?? datos.canal.phone_number_id}</strong> · token {datos.canal.token}
            </Alerta>
          )}
          <Fila>
            <Etiqueta texto="Phone Number ID" ayuda="Meta for Developers → WhatsApp → Configuración de la API.">
              <Entrada value={f.phone_number_id} onChange={(e) => setF({ ...f, phone_number_id: e.target.value.trim() })} />
            </Etiqueta>
            <Etiqueta texto="ID de la cuenta de WhatsApp Business (opcional)">
              <Entrada value={f.waba_id} onChange={(e) => setF({ ...f, waba_id: e.target.value.trim() })} />
            </Etiqueta>
          </Fila>
          <Etiqueta texto="Token de acceso" ayuda={datos?.canal ? "Déjalo vacío para mantener el actual. Usa un token permanente de usuario del sistema." : "Usa un token permanente de usuario del sistema; el temporal vence en 24 h."}>
            <Entrada type="password" autoComplete="off" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value.trim() })} />
          </Etiqueta>
          <Boton onClick={guardar} cargando={guardando} disabled={!f.phone_number_id || (!datos?.canal && !f.token)}>
            Verificar y guardar
          </Boton>
        </div>
      </Tarjeta>
      <Tarjeta titulo="Webhook (configuración de la plataforma)">
        <ul className="space-y-2 text-sm">
          <li>
            URL en Meta: <code className="rounded bg-slate-100 px-1.5">https://TU-DOMINIO/webhook</code>
          </li>
          <li>
            Token de verificación: {datos?.webhook.verify_token_configurado ? <Insignia color="bg-emerald-100 text-emerald-800">configurado</Insignia> : <Insignia color="bg-rose-100 text-rose-700">falta WHATSAPP_VERIFY_TOKEN</Insignia>}
          </li>
          <li>
            Firma de Meta: {datos?.webhook.firma_configurada ? <Insignia color="bg-emerald-100 text-emerald-800">configurada</Insignia> : <Insignia color="bg-rose-100 text-rose-700">falta META_APP_SECRET: se rechazan los mensajes</Insignia>}
          </li>
        </ul>
      </Tarjeta>
    </div>
  );
}

interface Miembro {
  id: string;
  nombre: string;
  email: string;
  rol: "admin" | "vendedor";
  telefono_whatsapp: string | null;
  recibe_avisos: boolean;
  activo: boolean;
}

function Equipo() {
  const yo = useYo();
  const toast = useToast();
  const { datos, recargar } = useDatos<Miembro[]>("/equipo");
  const [nuevo, setNuevo] = useState({ nombre: "", email: "", password: "", rol: "vendedor", telefono_whatsapp: "" });
  const [abierto, setAbierto] = useState(false);
  const esAdmin = yo.usuario.rol === "admin";

  async function editar(id: string, cambios: Record<string, unknown>) {
    try {
      await api(`/equipo/${id}`, { method: "PATCH", json: cambios });
      void recargar();
    } catch (e) {
      toast(mensajeError(e), "error");
    }
  }

  async function crear(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/equipo", { method: "POST", json: { ...nuevo, telefono_whatsapp: nuevo.telefono_whatsapp || null } });
      toast(`${nuevo.nombre} agregado. Comparte con esa persona su correo y contraseña.`, "exito");
      setNuevo({ nombre: "", email: "", password: "", rol: "vendedor", telefono_whatsapp: "" });
      setAbierto(false);
      void recargar();
    } catch (err) {
      toast(mensajeError(err), "error");
    }
  }

  return (
    <Tarjeta titulo="Equipo y avisos" accion={esAdmin && <Boton variante="secundario" onClick={() => setAbierto(!abierto)}>+ Agregar persona</Boton>}>
      <p className="mb-4 text-sm text-slate-600">
        Cuando el bot necesite a una persona (el cliente pide un asesor, una consulta, un comprobante), les llega un mensaje de WhatsApp a quienes tengan los avisos activos. Las conversaciones transferidas se reparten entre los vendedores.
      </p>
      <Alerta tipo="aviso">
        WhatsApp solo deja escribirle a alguien si esa persona escribió al número de la tienda en las últimas 24 horas. Para que los avisos lleguen siempre, hace falta una plantilla aprobada por Meta (WHATSAPP_PLANTILLA_AVISO).
      </Alerta>
      {abierto && (
        <form onSubmit={crear} className="mt-4 grid gap-3 rounded-lg border border-slate-200 p-4 sm:grid-cols-2">
          <Etiqueta texto="Nombre">
            <Entrada required value={nuevo.nombre} onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} />
          </Etiqueta>
          <Etiqueta texto="Correo">
            <Entrada required type="email" value={nuevo.email} onChange={(e) => setNuevo({ ...nuevo, email: e.target.value })} />
          </Etiqueta>
          <Etiqueta texto="Contraseña inicial" ayuda="Mínimo 8 caracteres.">
            <Entrada required minLength={8} type="password" autoComplete="new-password" value={nuevo.password} onChange={(e) => setNuevo({ ...nuevo, password: e.target.value })} />
          </Etiqueta>
          <Etiqueta texto="Rol">
            <Selector value={nuevo.rol} onChange={(e) => setNuevo({ ...nuevo, rol: e.target.value })}>
              <option value="vendedor">Vendedor: atiende conversaciones y pedidos</option>
              <option value="admin">Administrador: además configura la tienda</option>
            </Selector>
          </Etiqueta>
          <Etiqueta texto="WhatsApp para avisos" ayuda="Con código de país, sin +: 593991234567">
            <Entrada inputMode="numeric" value={nuevo.telefono_whatsapp} onChange={(e) => setNuevo({ ...nuevo, telefono_whatsapp: e.target.value.replace(/\D/g, "") })} />
          </Etiqueta>
          <div className="flex items-end">
            <Boton>Agregar</Boton>
          </div>
        </form>
      )}
      <ul className="mt-4 divide-y divide-slate-100">
        {datos?.map((m) => {
          const puedeEditar = esAdmin || m.id === yo.usuario.id;
          return (
            <li key={m.id} className={`flex flex-wrap items-center gap-4 py-3 ${m.activo ? "" : "opacity-50"}`}>
              <div className="min-w-48 flex-1">
                <p className="text-sm font-medium">
                  {m.nombre} {m.id === yo.usuario.id && <span className="text-slate-400">(tú)</span>}
                </p>
                <p className="text-xs text-slate-500">
                  {m.email} · {m.rol === "admin" ? "Administrador" : "Vendedor"}
                </p>
              </div>
              <Entrada
                className="w-44"
                inputMode="numeric"
                placeholder="593991234567"
                defaultValue={m.telefono_whatsapp ?? ""}
                disabled={!puedeEditar}
                onBlur={(e) => {
                  const v = e.target.value.replace(/\D/g, "");
                  if (v !== (m.telefono_whatsapp ?? "")) void editar(m.id, { telefono_whatsapp: v || null });
                }}
              />
              <Interruptor activo={m.recibe_avisos} onChange={(v) => puedeEditar && editar(m.id, { recibe_avisos: v })} texto="Avisos" />
              {esAdmin && m.id !== yo.usuario.id && (
                <button type="button" className="text-xs text-slate-500 hover:underline" onClick={() => editar(m.id, { activo: !m.activo })}>
                  {m.activo ? "Desactivar" : "Activar"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Tarjeta>
  );
}

const PESTANAS = [
  { id: "tienda", texto: "Tienda, pagos y envíos", admin: true },
  { id: "equipo", texto: "Equipo y avisos", admin: false },
  { id: "whatsapp", texto: "WhatsApp", admin: true },
  { id: "sinonimos", texto: "Sinónimos", admin: true },
] as const;

export default function Ajustes() {
  const yo = useYo();
  const toast = useToast();
  const esAdmin = yo.usuario.rol === "admin";
  const [pestana, setPestana] = useState<(typeof PESTANAS)[number]["id"]>(esAdmin ? "tienda" : "equipo");
  const tienda = useDatos<Tienda>("/tienda");
  const [error, setError] = useState<string>();

  async function guardar(t: Tienda) {
    setError(undefined);
    try {
      await api("/tienda", { method: "PUT", json: { nombre: t.nombre, config: t.config } });
      toast("Cambios guardados. El bot ya los usa.", "exito");
      void tienda.recargar();
    } catch (e) {
      setError(mensajeError(e));
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  return (
    <div className="mx-auto max-w-4xl p-6 lg:p-8">
      <Titulo titulo="Ajustes" />
      <div className="mb-6 flex flex-wrap gap-1 border-b border-slate-200">
        {PESTANAS.filter((p) => esAdmin || !p.admin).map((p) => (
          <button type="button" key={p.id} onClick={() => setPestana(p.id)} className={`-mb-px border-b-2 px-4 py-2 text-sm ${pestana === p.id ? "border-marca-600 font-medium text-marca-900" : "border-transparent text-slate-500"}`}>
            {p.texto}
          </button>
        ))}
      </div>
      {error && (
        <div className="mb-4">
          <Alerta tipo="error">{error}</Alerta>
        </div>
      )}
      {pestana === "tienda" && tienda.datos && <FormTienda key={tienda.datos.nombre + JSON.stringify(tienda.datos.config).length} tienda={tienda.datos} guardar={guardar} />}
      {pestana === "equipo" && <Equipo />}
      {pestana === "whatsapp" && <WhatsApp />}
      {pestana === "sinonimos" && tienda.datos && <Sinonimos tienda={tienda.datos} onGuardado={() => void tienda.recargar()} />}
    </div>
  );
}
