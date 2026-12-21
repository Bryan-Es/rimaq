"use client";
// Simulador de WhatsApp: para probar el bot y hacer demos sin depender de Meta.
// Lo que pase aquí aparece en Conversaciones y Pedidos como "Prueba".
import { useEffect, useRef, useState } from "react";
import { api, hora, useEventos } from "@/lib/api";
import { useToast } from "@/components/ui";
import { useYo } from "@/components/sesion";
import { TextoWhatsApp } from "@/components/texto-whatsapp";

interface Mensaje {
  id: string;
  autor: "cliente" | "bot" | "asesor" | "sistema";
  texto: string;
  adjunto: { tipo: string } | null;
  creado_en: string;
}

const SUGERENCIAS = ["Hola, ¿qué laptops tienen para la U?", "¿Tienen cargador tipo C?", "¿Cuánto es el envío a Cuenca?", "Quiero hablar con una persona"];

function nuevaSesion() {
  return Math.random().toString(36).slice(2, 10);
}

export default function Simulador() {
  const yo = useYo();
  const toast = useToast();
  const [sesion, setSesion] = useState<string>("");
  const [mensajes, setMensajes] = useState<Mensaje[]>([]);
  const [conversacionId, setConversacionId] = useState<string>();
  const [estado, setEstado] = useState<string>("bot");
  const [texto, setTexto] = useState("");
  const [escribiendo, setEscribiendo] = useState(false);
  const archivo = useRef<HTMLInputElement>(null);
  const fin = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const guardada = localStorage.getItem("rimaq-simulador") ?? nuevaSesion();
    localStorage.setItem("rimaq-simulador", guardada);
    setSesion(guardada);
  }, []);

  async function cargar(s = sesion) {
    if (!s) return;
    const r = await api<{ conversacion: { id: string; estado: string } | null; mensajes: Mensaje[] }>(`/simulador/conversacion?sesion=${s}`);
    setMensajes(r.mensajes);
    setConversacionId(r.conversacion?.id);
    setEstado(r.conversacion?.estado ?? "bot");
  }
  useEffect(() => {
    void cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sesion]);
  useEffect(() => {
    fin.current?.scrollIntoView({ block: "end" });
  }, [mensajes.length, escribiendo]);

  // Respuestas de un asesor desde la bandeja
  useEventos((tipo, datos) => {
    if (tipo === "conversacion" && datos.id === conversacionId && !escribiendo) void cargar();
  });

  async function enviar(t: string, adjunto?: { base64: string; mime: string }) {
    if (!t.trim() && !adjunto) return;
    const temporal: Mensaje = { id: `tmp-${Date.now()}`, autor: "cliente", texto: t || (adjunto ? "📎 Archivo" : ""), adjunto: null, creado_en: new Date().toISOString() };
    setMensajes((m) => [...m, temporal]);
    setTexto("");
    setEscribiendo(true);
    try {
      await api("/simulador/mensaje", { method: "POST", json: { sesion, texto: t || undefined, adjunto, nombre: `Cliente de prueba (${yo.usuario.nombre.split(" ")[0]})` } });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setEscribiendo(false);
      await cargar();
    }
  }

  async function adjuntar(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) return toast("El archivo pesa más de 8 MB", "error");
    const base64 = await new Promise<string>((ok) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(",")[1]);
      r.readAsDataURL(f);
    });
    await enviar(texto, { base64, mime: f.type });
  }

  async function reiniciar() {
    await api("/simulador/reiniciar", { method: "POST", json: { sesion } });
    const s = nuevaSesion();
    localStorage.setItem("rimaq-simulador", s);
    setSesion(s);
    setMensajes([]);
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-4 lg:flex-row lg:items-start lg:p-8">
      <div className="flex h-[min(760px,calc(100vh-4rem))] w-full max-w-md flex-col overflow-hidden rounded-3xl border-8 border-slate-900 bg-white shadow-2xl">
        <header className="flex items-center gap-3 bg-[#008069] px-4 py-3 text-white">
          <span className="grid size-9 place-items-center rounded-full bg-white/20 font-semibold">{yo.tienda.nombre.slice(0, 1)}</span>
          <div className="flex-1">
            <p className="font-medium">{yo.tienda.nombre}</p>
            <p className="text-xs text-white/80">{escribiendo ? "escribiendo…" : estado === "asesor" ? "te atiende un asesor" : "en línea"}</p>
          </div>
          <button type="button" onClick={reiniciar} className="rounded px-2 py-1 text-xs text-white/80 hover:bg-white/10">
            Reiniciar
          </button>
        </header>
        <div className="fondo-chat flex-1 space-y-2 overflow-y-auto p-3">
          {mensajes.length === 0 && (
            <div className="mx-auto mt-6 max-w-xs rounded-lg bg-[#fff3c4] p-3 text-center text-xs text-slate-700 shadow-sm">
              Escribe como si fueras un cliente. El bot responde con el catálogo y la configuración reales de tu tienda.
            </div>
          )}
          {mensajes.map((m) =>
            m.autor === "sistema" ? (
              <p key={m.id} className="text-center text-[11px] text-slate-500">
                {m.texto}
              </p>
            ) : (
              <div key={m.id} className={`flex ${m.autor === "cliente" ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[80%] rounded-lg px-2.5 py-1.5 text-sm shadow-sm ${m.autor === "cliente" ? "bg-[#d9fdd3]" : "bg-white"}`}>
                  {m.autor === "asesor" && <p className="text-[11px] font-semibold text-indigo-700">Asesor</p>}
                  {m.adjunto && <p className="text-xs text-slate-500">{m.adjunto.tipo === "imagen" ? "📷 Imagen" : "📄 Documento"}</p>}
                  <TextoWhatsApp className="burbuja" texto={m.texto} />
                  <p className="text-right text-[10px] text-slate-400">{hora(m.creado_en)}</p>
                </div>
              </div>
            ),
          )}
          {escribiendo && (
            <div className="flex">
              <div className="rounded-lg bg-white px-3 py-2 text-sm text-slate-400 shadow-sm">● ● ●</div>
            </div>
          )}
          <div ref={fin} />
        </div>
        <div className="flex gap-1.5 overflow-x-auto bg-[#f0f2f5] px-2 pt-2">
          {SUGERENCIAS.map((s) => (
            <button type="button" key={s} onClick={() => enviar(s)} disabled={escribiendo} className="shrink-0 rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-600">
              {s}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void enviar(texto);
          }}
          className="flex items-center gap-2 bg-[#f0f2f5] p-2"
        >
          <button type="button" onClick={() => archivo.current?.click()} className="px-1 text-xl" title="Enviar foto o PDF (p. ej. un comprobante)">
            📎
          </button>
          <input ref={archivo} type="file" accept="image/*,application/pdf" hidden onChange={adjuntar} />
          <input
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            placeholder="Escribe un mensaje"
            className="flex-1 rounded-full border-0 bg-white px-4 py-2 text-sm outline-none"
          />
          <button type="submit" disabled={escribiendo || !texto.trim()} className="grid size-9 place-items-center rounded-full bg-[#008069] text-white disabled:opacity-50" aria-label="Enviar">
            ➤
          </button>
        </form>
      </div>
      <div className="max-w-sm space-y-3 text-sm text-slate-600">
        <h1 className="text-xl font-semibold text-slate-900">Prueba el bot</h1>
        <p>Esta conversación es real dentro de Rimaq: si el bot crea un pedido o pide ayuda, lo verás en Pedidos y Conversaciones (marcado como prueba).</p>
        <p>Usa 📎 para enviar la foto o el PDF de un comprobante de transferencia.</p>
        {conversacionId && (
          <a className="font-medium text-marca-700 hover:underline" href={`/bandeja?c=${conversacionId}`}>
            Ver esta conversación en la bandeja →
          </a>
        )}
      </div>
    </div>
  );
}
