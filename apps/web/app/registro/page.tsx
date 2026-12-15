"use client";
import { useState } from "react";
import { api, ErrorApi } from "@/lib/api";
import { Alerta, Boton, Entrada, Etiqueta } from "@/components/ui";
import { MarcoAcceso } from "@/components/marco-acceso";

export default function Registro() {
  const [f, setF] = useState({ nombre_tienda: "", rubro: "", nombre: "", email: "", password: "" });
  const [error, setError] = useState<string>();
  const [cargando, setCargando] = useState(false);
  const campo = (k: keyof typeof f) => ({ value: f[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value }) });

  async function crear(e: React.FormEvent) {
    e.preventDefault();
    setCargando(true);
    setError(undefined);
    try {
      await api("/auth/registro", { method: "POST", json: { ...f, rubro: f.rubro || "tienda" } });
      location.href = "/inicio?bienvenida=1";
    } catch (err) {
      const d = err instanceof ErrorApi && err.detalle?.length ? `: ${err.detalle.join("; ")}` : "";
      setError((err as Error).message + d);
      setCargando(false);
    }
  }

  return (
    <MarcoAcceso titulo="Crea la cuenta de tu tienda" pie={<>¿Ya tienes cuenta? <a className="font-medium text-marca-700" href="/login">Inicia sesión</a></>}>
      <form onSubmit={crear} className="space-y-4">
        {error && <Alerta tipo="error">{error}</Alerta>}
        <Etiqueta texto="Nombre de la tienda">
          <Entrada required minLength={2} placeholder="TecnoMundo Ecuador" {...campo("nombre_tienda")} />
        </Etiqueta>
        <Etiqueta texto="¿Qué vende?" ayuda="El bot lo usa para presentarse. Ej.: tienda de tecnología, tienda de ropa.">
          <Entrada placeholder="tienda de tecnología" {...campo("rubro")} />
        </Etiqueta>
        <Etiqueta texto="Tu nombre">
          <Entrada required minLength={2} {...campo("nombre")} />
        </Etiqueta>
        <Etiqueta texto="Correo">
          <Entrada type="email" required autoComplete="email" {...campo("email")} />
        </Etiqueta>
        <Etiqueta texto="Contraseña" ayuda="Mínimo 8 caracteres.">
          <Entrada type="password" required minLength={8} autoComplete="new-password" {...campo("password")} />
        </Etiqueta>
        <Boton className="w-full" cargando={cargando}>
          Crear cuenta
        </Boton>
      </form>
    </MarcoAcceso>
  );
}
