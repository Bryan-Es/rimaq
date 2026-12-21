"use client";
import { useState } from "react";
import { api, dinero, hace, useDatos, useEventos, ErrorApi } from "@/lib/api";
import { Alerta, Area, Boton, Entrada, Etiqueta, Insignia, Selector, Tarjeta, Titulo, Vacio, useToast } from "@/components/ui";
import { useYo } from "@/components/sesion";

interface Producto {
  id: string;
  sku: string;
  nombre: string;
  marca: string;
  categoria: string;
  precio_efectivo: number;
  precio_tarjeta: number;
  stock: Record<string, number>;
  activo: boolean;
  origen: string;
  actualizado_en: string;
}

interface Analisis {
  columnas: string[];
  muestra: Record<string, string>[];
  total_filas: number;
  mapeo_sugerido: Record<string, string>;
  vista_previa: { validos: number; total_errores: number; errores: { fila: number; error: string }[] };
}

interface Conector {
  id: string;
  nombre: string;
  tipo: "postgres" | "mysql" | "csv_url";
  conexion: string;
  consulta: string | null;
  mapeo: Record<string, string>;
  intervalo_min: number;
  activo: boolean;
  ultimo_sync: string | null;
  ultimo_estado: string | null;
  ultimo_error: string | null;
}

const CAMPOS: { id: string; texto: string; obligatorio?: boolean }[] = [
  { id: "sku", texto: "Código (SKU)", obligatorio: true },
  { id: "nombre", texto: "Nombre", obligatorio: true },
  { id: "precio_efectivo", texto: "Precio de contado", obligatorio: true },
  { id: "precio_tarjeta", texto: "Precio con tarjeta" },
  { id: "marca", texto: "Marca" },
  { id: "categoria", texto: "Categoría" },
  { id: "descripcion", texto: "Descripción" },
  { id: "especificaciones", texto: "Especificaciones (clave=valor;...)" },
  { id: "garantia_meses", texto: "Garantía (meses)" },
];

/** Campos obligatorios que todavía no tienen columna asignada. */
function Faltantes({ mapeo }: { mapeo: Record<string, string> }) {
  const faltan = CAMPOS.filter((c) => c.obligatorio && !mapeo[c.id]).map((c) => c.texto);
  if (faltan.length === 0) return null;
  return <p className="text-sm text-amber-700">Elige la columna de: {faltan.join(", ")}.</p>;
}

const mensajeError = (e: unknown) => (e instanceof ErrorApi && e.detalle?.length ? `${e.message}: ${e.detalle.join("; ")}` : (e as Error).message);

/** Editor del mapeo: qué columna del cliente va en cada campo, más las columnas de stock por ciudad. */
function EditorMapeo({ columnas, mapeo, onChange }: { columnas: string[]; mapeo: Record<string, string>; onChange: (m: Record<string, string>) => void }) {
  const stocks = Object.entries(mapeo).filter(([k]) => k.startsWith("stock_"));
  const set = (k: string, v: string) => {
    const n = { ...mapeo };
    if (v) n[k] = v;
    else delete n[k];
    onChange(n);
  };
  const opciones = (
    <>
      <option value="">— no usar —</option>
      {columnas.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {CAMPOS.map((c) => (
        <Etiqueta key={c.id} texto={`${c.texto}${c.obligatorio ? " *" : ""}`}>
          <Selector value={mapeo[c.id] ?? ""} onChange={(e) => set(c.id, e.target.value)}>
            {opciones}
          </Selector>
        </Etiqueta>
      ))}
      <div className="sm:col-span-2">
        <p className="mb-1 text-sm font-medium text-slate-700">Stock por ciudad o sucursal</p>
        {stocks.map(([k, v]) => (
          <div key={k} className="mb-2 flex gap-2">
            <Entrada className="max-w-40" value={k.slice(6)} readOnly />
            <Selector value={v} onChange={(e) => set(k, e.target.value)}>
              {opciones}
            </Selector>
            <Boton type="button" variante="fantasma" onClick={() => set(k, "")}>
              Quitar
            </Boton>
          </div>
        ))}
        <Boton
          type="button"
          variante="secundario"
          onClick={() => {
            const ciudad = prompt("¿Nombre de la ciudad o sucursal? (p. ej. quito)")?.trim().toLowerCase().replace(/\s+/g, "_");
            if (ciudad) set(`stock_${ciudad}`, columnas[0] ?? "");
          }}
        >
          + Agregar ciudad
        </Boton>
      </div>
    </div>
  );
}

function Importar({ onListo }: { onListo: () => void }) {
  const toast = useToast();
  const [archivo, setArchivo] = useState<File>();
  const [analisis, setAnalisis] = useState<Analisis>();
  const [mapeo, setMapeo] = useState<Record<string, string>>({});
  const [modo, setModo] = useState("agregar");
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string>();

  async function analizar(f: File) {
    setArchivo(f);
    setError(undefined);
    setCargando(true);
    try {
      const fd = new FormData();
      fd.append("archivo", f);
      const a = await api<Analisis>("/catalogo/analizar", { method: "POST", body: fd });
      setAnalisis(a);
      setMapeo(a.mapeo_sugerido);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setCargando(false);
    }
  }

  async function importar() {
    if (!archivo) return;
    setCargando(true);
    setError(undefined);
    try {
      const fd = new FormData();
      fd.append("archivo", archivo);
      fd.append("mapeo", JSON.stringify(mapeo));
      fd.append("modo", modo);
      const r = await api<{ guardados: number; desactivados: number; total_errores: number }>("/catalogo/importar", { method: "POST", body: fd });
      toast(`${r.guardados} productos importados${r.desactivados ? `, ${r.desactivados} desactivados` : ""}${r.total_errores ? `, ${r.total_errores} filas con errores` : ""}`, "exito");
      setAnalisis(undefined);
      setArchivo(undefined);
      onListo();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setCargando(false);
    }
  }

  return (
    <Tarjeta titulo="Importar desde Excel o CSV">
      {error && (
        <div className="mb-4">
          <Alerta tipo="error">{error}</Alerta>
        </div>
      )}
      {!analisis ? (
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-300 px-6 py-10 text-center hover:border-marca-500">
          <span className="text-3xl">📄</span>
          <span className="font-medium">{cargando ? "Leyendo archivo…" : "Elige tu archivo .xlsx o .csv"}</span>
          <span className="text-sm text-slate-500">Primera fila con los encabezados. Después eliges qué columna es cada dato.</span>
          <input type="file" accept=".xlsx,.csv" hidden onChange={(e) => e.target.files?.[0] && analizar(e.target.files[0])} />
        </label>
      ) : (
        <div className="space-y-5">
          <p className="text-sm text-slate-600">
            <strong>{archivo?.name}</strong>: {analisis.total_filas} filas. Revisa qué columna corresponde a cada dato:
          </p>
          <EditorMapeo columnas={analisis.columnas} mapeo={mapeo} onChange={setMapeo} />
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-xs">
              <thead className="bg-slate-50">
                <tr>
                  {analisis.columnas.map((c) => (
                    <th key={c} className="px-2 py-1.5 text-left font-medium">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {analisis.muestra.map((f, i) => (
                  <tr key={i} className="border-t border-slate-100">
                    {analisis.columnas.map((c) => (
                      <td key={c} className="max-w-40 truncate px-2 py-1.5">
                        {f[c]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Etiqueta texto="¿Qué hago con los productos que ya tienes?">
            <Selector value={modo} onChange={(e) => setModo(e.target.value)}>
              <option value="agregar">Agregar y actualizar (no tocar los que no vienen en el archivo)</option>
              <option value="reemplazar">Reemplazar: desactivar los que no vienen en el archivo</option>
            </Selector>
          </Etiqueta>
          <div className="flex gap-2">
            <Boton onClick={importar} cargando={cargando} disabled={!mapeo.sku || !mapeo.nombre || !mapeo.precio_efectivo}>
              Importar
            </Boton>
            <Faltantes mapeo={mapeo} />
            <Boton variante="secundario" onClick={() => setAnalisis(undefined)}>
              Cancelar
            </Boton>
          </div>
        </div>
      )}
    </Tarjeta>
  );
}

const EJEMPLOS = {
  postgres: "postgres://usuario:clave@servidor:5432/base",
  mysql: "mysql://usuario:clave@servidor:3306/base",
  csv_url: "https://docs.google.com/spreadsheets/d/e/.../pub?output=csv",
};

function ConectorForm({ actual, onListo }: { actual?: Conector; onListo: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    nombre: actual?.nombre ?? "Sistema de la tienda",
    tipo: actual?.tipo ?? ("postgres" as Conector["tipo"]),
    conexion: "",
    consulta: actual?.consulta ?? "SELECT * FROM productos",
    intervalo_min: actual?.intervalo_min ?? 30,
  });
  const [mapeo, setMapeo] = useState<Record<string, string>>(actual?.mapeo ?? {});
  const [prueba, setPrueba] = useState<Analisis>();
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string>();

  const cuerpo = () => ({ ...f, consulta: f.tipo === "csv_url" ? undefined : f.consulta, conexion: f.conexion || undefined, mapeo });

  async function probar() {
    setCargando(true);
    setError(undefined);
    try {
      const r = await api<Analisis>("/catalogo/conectores/probar", { method: "POST", json: { ...cuerpo(), mapeo: Object.keys(mapeo).length ? mapeo : undefined } });
      setPrueba(r);
      if (!Object.keys(mapeo).length) setMapeo(r.mapeo_sugerido);
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setCargando(false);
    }
  }

  async function guardar() {
    setCargando(true);
    setError(undefined);
    try {
      if (actual) {
        await api(`/catalogo/conectores/${actual.id}`, { method: "PUT", json: cuerpo() });
        await api(`/catalogo/conectores/${actual.id}/sincronizar`, { method: "POST" });
      } else {
        const r = await api<{ ok: boolean; estado: string; error?: string }>("/catalogo/conectores", { method: "POST", json: cuerpo() });
        if (!r.ok) throw new Error(r.error);
        toast(`Conectado: ${r.estado}`, "exito");
      }
      onListo();
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setCargando(false);
    }
  }

  return (
    <div className="space-y-4">
      {error && <Alerta tipo="error">{error}</Alerta>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Etiqueta texto="Tipo de origen">
          <Selector value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value as Conector["tipo"] })}>
            <option value="postgres">Base de datos PostgreSQL</option>
            <option value="mysql">Base de datos MySQL / MariaDB</option>
            <option value="csv_url">CSV publicado (Google Sheets, ERP)</option>
          </Selector>
        </Etiqueta>
        <Etiqueta texto="Sincronizar cada" ayuda="Minutos (mínimo 5).">
          <Entrada type="number" min={5} max={1440} value={f.intervalo_min} onChange={(e) => setF({ ...f, intervalo_min: Number(e.target.value) })} />
        </Etiqueta>
      </div>
      <Etiqueta
        texto={f.tipo === "csv_url" ? "URL del CSV" : "Cadena de conexión"}
        ayuda={actual ? `Actual: ${actual.conexion}. Déjalo vacío para no cambiarla.` : "Usa un usuario de solo lectura. La guardamos cifrada."}
      >
        <Entrada type="password" autoComplete="off" placeholder={EJEMPLOS[f.tipo]} value={f.conexion} onChange={(e) => setF({ ...f, conexion: e.target.value })} />
      </Etiqueta>
      {f.tipo !== "csv_url" && (
        <Etiqueta texto="Consulta de productos" ayuda="Un solo SELECT. Corre en modo solo lectura, máximo 20 000 filas.">
          <Area className="font-mono" value={f.consulta} onChange={(e) => setF({ ...f, consulta: e.target.value })} />
        </Etiqueta>
      )}
      <Boton variante="secundario" onClick={probar} cargando={cargando} disabled={!actual && !f.conexion}>
        Probar conexión
      </Boton>
      {prueba && (
        <div className="space-y-4 rounded-lg border border-slate-200 p-4">
          <p className="text-sm">
            ✅ Conexión correcta: {prueba.total_filas} filas, {prueba.vista_previa.validos} válidas con este mapeo
            {prueba.vista_previa.total_errores ? ` (${prueba.vista_previa.total_errores} con errores, p. ej. fila ${prueba.vista_previa.errores[0]?.fila}: ${prueba.vista_previa.errores[0]?.error})` : ""}.
          </p>
          <EditorMapeo columnas={prueba.columnas} mapeo={mapeo} onChange={setMapeo} />
          <div className="flex flex-wrap items-center gap-3">
            <Boton onClick={guardar} cargando={cargando} disabled={!mapeo.sku || !mapeo.nombre || !mapeo.precio_efectivo}>
              {actual ? "Guardar y sincronizar" : "Conectar y sincronizar ahora"}
            </Boton>
            <Faltantes mapeo={mapeo} />
          </div>
        </div>
      )}
    </div>
  );
}

function Conectores() {
  const toast = useToast();
  const { datos, recargar } = useDatos<Conector[]>("/catalogo/conectores");
  const [editando, setEditando] = useState(false);
  const [sincronizando, setSincronizando] = useState(false);
  const c = datos?.[0];

  return (
    <Tarjeta
      titulo="Conectar la base de datos de tu sistema"
      accion={c && !editando && <Boton variante="secundario" onClick={() => setEditando(true)}>Editar</Boton>}
    >
      {!c || editando ? (
        <>
          {!c && <p className="mb-4 text-sm text-slate-600">Si tu tienda ya tiene un sistema de inventario, Rimaq puede leer de ahí los productos, precios y stock, y mantenerlos al día solo.</p>}
          <ConectorForm
            actual={c}
            onListo={() => {
              setEditando(false);
              void recargar();
            }}
          />
        </>
      ) : (
        <div className="space-y-3 text-sm">
          <p>
            <strong>{c.nombre}</strong> · {c.tipo === "csv_url" ? "CSV" : c.tipo} · cada {c.intervalo_min} min {!c.activo && <Insignia>Pausado</Insignia>}
          </p>
          <p className="font-mono text-xs text-slate-500">{c.conexion}</p>
          {c.ultimo_error ? (
            <Alerta tipo="error">Última sincronización con error ({hace(c.ultimo_sync)}): {c.ultimo_error}</Alerta>
          ) : (
            <p className="text-slate-600">
              Última sincronización: {c.ultimo_sync ? `${hace(c.ultimo_sync)} · ${c.ultimo_estado}` : "pendiente"}
            </p>
          )}
          <div className="flex gap-2">
            <Boton
              cargando={sincronizando}
              onClick={async () => {
                setSincronizando(true);
                const r = await api<{ ok: boolean; estado: string; error?: string }>(`/catalogo/conectores/${c.id}/sincronizar`, { method: "POST" }).catch((e) => ({ ok: false, estado: "", error: (e as Error).message }));
                toast(r.ok ? r.estado : (r.error ?? "Error"), r.ok ? "exito" : "error");
                setSincronizando(false);
                void recargar();
              }}
            >
              Sincronizar ahora
            </Boton>
            <Boton
              variante="peligro"
              onClick={async () => {
                if (!confirm("¿Desconectar? Los productos ya importados se mantienen.")) return;
                await api(`/catalogo/conectores/${c.id}`, { method: "DELETE" });
                void recargar();
              }}
            >
              Desconectar
            </Boton>
          </div>
        </div>
      )}
    </Tarjeta>
  );
}

function FilaProducto({ p, onCambio }: { p: Producto; onCambio: () => void }) {
  const toast = useToast();
  const [editando, setEditando] = useState(false);
  const [v, setV] = useState({ efectivo: String(p.precio_efectivo), tarjeta: String(p.precio_tarjeta), stock: { ...p.stock } });

  async function guardar(cambios: Record<string, unknown>) {
    try {
      await api(`/catalogo/productos/${p.id}`, { method: "PATCH", json: cambios });
      setEditando(false);
      onCambio();
    } catch (e) {
      toast(mensajeError(e), "error");
    }
  }

  return (
    <tr className={`border-t border-slate-100 ${p.activo ? "" : "opacity-50"}`}>
      <td className="px-4 py-2.5">
        <p className="font-medium">{p.nombre}</p>
        <p className="text-xs text-slate-400">
          {p.sku} · {p.marca || "sin marca"} · {p.categoria || "sin categoría"} {p.origen === "conector" && "· 🔗"}
        </p>
      </td>
      {editando ? (
        <>
          <td className="px-2 py-2">
            <Entrada className="w-24" type="number" step="0.01" value={v.efectivo} onChange={(e) => setV({ ...v, efectivo: e.target.value })} />
          </td>
          <td className="px-2 py-2">
            <Entrada className="w-24" type="number" step="0.01" value={v.tarjeta} onChange={(e) => setV({ ...v, tarjeta: e.target.value })} />
          </td>
          <td className="px-2 py-2">
            {Object.entries(v.stock).map(([ciudad, n]) => (
              <label key={ciudad} className="mb-1 flex items-center gap-1 text-xs">
                <span className="w-16 truncate">{ciudad}</span>
                <Entrada className="w-16 py-1" type="number" min={0} value={n} onChange={(e) => setV({ ...v, stock: { ...v.stock, [ciudad]: Number(e.target.value) } })} />
              </label>
            ))}
          </td>
          <td className="px-4 py-2 text-right whitespace-nowrap">
            <Boton onClick={() => guardar({ precio_efectivo: Number(v.efectivo), precio_tarjeta: Number(v.tarjeta), stock: v.stock })}>Guardar</Boton>
          </td>
        </>
      ) : (
        <>
          <td className="px-4 py-2.5">{dinero(p.precio_efectivo)}</td>
          <td className="px-4 py-2.5">{dinero(p.precio_tarjeta)}</td>
          <td className="px-4 py-2.5 text-xs">
            {Object.entries(p.stock).map(([c, n]) => (
              <span key={c} className={`mr-2 ${n === 0 ? "text-rose-600" : ""}`}>
                {c}: {n}
              </span>
            ))}
          </td>
          <td className="px-4 py-2.5 text-right whitespace-nowrap">
            <button type="button" className="mr-3 text-xs text-marca-700 hover:underline" onClick={() => setEditando(true)}>
              Editar
            </button>
            <button type="button" className="text-xs text-slate-500 hover:underline" onClick={() => guardar({ activo: !p.activo })}>
              {p.activo ? "Ocultar" : "Activar"}
            </button>
          </td>
        </>
      )}
    </tr>
  );
}

export default function Catalogo() {
  const yo = useYo();
  const [q, setQ] = useState("");
  const [pagina, setPagina] = useState(1);
  const [inactivos, setInactivos] = useState(false);
  const [vista, setVista] = useState<"productos" | "importar" | "conector">("productos");
  const lista = useDatos<{ total: number; por_pagina: number; productos: Producto[] }>(
    `/catalogo/productos?q=${encodeURIComponent(q)}&pagina=${pagina}&inactivos=${inactivos}`,
  );
  useEventos((tipo) => tipo === "catalogo" && void lista.recargar());
  const esAdmin = yo.usuario.rol === "admin";
  const paginas = lista.datos ? Math.ceil(lista.datos.total / lista.datos.por_pagina) : 1;

  return (
    <div className="mx-auto max-w-6xl p-6 lg:p-8">
      <Titulo titulo="Catálogo" subtitulo="Lo que el bot puede vender: precios, stock por ciudad y especificaciones." />
      <div className="mb-5 flex gap-1 border-b border-slate-200">
        {(
          [
            ["productos", `Productos${lista.datos ? ` (${lista.datos.total})` : ""}`],
            ...(esAdmin ? [["importar", "Importar archivo"], ["conector", "Conectar mi sistema"]] : []),
          ] as [typeof vista, string][]
        ).map(([id, texto]) => (
          <button type="button" key={id} onClick={() => setVista(id)} className={`-mb-px border-b-2 px-4 py-2 text-sm ${vista === id ? "border-marca-600 font-medium text-marca-900" : "border-transparent text-slate-500"}`}>
            {texto}
          </button>
        ))}
      </div>

      {vista === "importar" && <Importar onListo={() => { setVista("productos"); void lista.recargar(); }} />}
      {vista === "conector" && <Conectores />}
      {vista === "productos" && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Entrada className="max-w-sm" placeholder="Buscar por nombre, código, marca o categoría" value={q} onChange={(e) => { setQ(e.target.value); setPagina(1); }} />
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={inactivos} onChange={(e) => setInactivos(e.target.checked)} /> Mostrar ocultos
            </label>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            {lista.datos?.productos.length === 0 ? (
              <Vacio titulo="Sin productos" texto="Importa tu Excel o conecta tu sistema para que el bot pueda vender.">
                {esAdmin && <Boton onClick={() => setVista("importar")}>Importar catálogo</Boton>}
              </Vacio>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs text-slate-500 uppercase">
                  <tr>
                    <th className="px-4 py-3">Producto</th>
                    <th className="px-4 py-3">Contado</th>
                    <th className="px-4 py-3">Tarjeta</th>
                    <th className="px-4 py-3">Stock</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {lista.datos?.productos.map((p) => (
                    <FilaProducto key={p.id} p={p} onCambio={() => void lista.recargar()} />
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {paginas > 1 && (
            <div className="mt-4 flex items-center justify-center gap-3 text-sm">
              <Boton variante="secundario" disabled={pagina <= 1} onClick={() => setPagina(pagina - 1)}>
                ← Anterior
              </Boton>
              Página {pagina} de {paginas}
              <Boton variante="secundario" disabled={pagina >= paginas} onClick={() => setPagina(pagina + 1)}>
                Siguiente →
              </Boton>
            </div>
          )}
        </>
      )}
    </div>
  );
}
