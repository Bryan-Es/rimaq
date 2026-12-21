"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import { Alerta, Boton, Entrada, Etiqueta } from "@/components/ui";
import { MarcoAcceso } from "@/components/marco-acceso";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [cargando, setCargando] = useState(false);

  async function entrar(e: React.FormEvent) {
    e.preventDefault();
    setCargando(true);
    setError(undefined);
    try {
      await api("/auth/login", { method: "POST", json: { email, password } });
      location.href = "/inicio";
    } catch (err) {
      setError((err as Error).message);
      setCargando(false);
    }
  }

  return (
    <MarcoAcceso titulo="Inicia sesión" pie={<>¿Tu tienda aún no usa Rimaq? <a className="font-medium text-marca-700" href="/registro">Crea una cuenta</a></>}>
      <form onSubmit={entrar} className="space-y-4">
        {error && <Alerta tipo="error">{error}</Alerta>}
        <Etiqueta texto="Correo">
          <Entrada type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Etiqueta>
        <Etiqueta texto="Contraseña">
          <Entrada type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Etiqueta>
        <Boton className="w-full" cargando={cargando}>
          Entrar
        </Boton>
      </form>
    </MarcoAcceso>
  );
}
