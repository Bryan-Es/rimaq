// Reglas de comercio de una tienda: envíos, formas de pago, sucursales, cuotas y números de pedido.
// Son funciones puras sobre la configuración: el agente nunca calcula estos valores por su cuenta.
import crypto from "node:crypto";
import { limpiarLugar, redondear } from "./texto.js";
import type { ConfigTienda, FormaPago } from "./tipos.js";

type Tarifa = ConfigTienda["envios"]["tarifas"][number];

/** Zona de envío de un lugar: gana el nombre más largo que aparezca ("Vía a la Costa, Guayaquil" es periferia). */
export function zonaDeEnvio(config: ConfigTienda, lugar: string): { tarifa: Tarifa; reconocido: boolean } | undefined {
  const tarifas = config.envios.tarifas;
  if (tarifas.length === 0) return undefined;
  const texto = limpiarLugar(lugar);
  let mejor: { tarifa: Tarifa; largo: number } | undefined;
  for (const tarifa of tarifas) {
    for (const l of tarifa.lugares) {
      const nombre = limpiarLugar(l);
      if (nombre.trim() && texto.includes(nombre) && (!mejor || nombre.length > mejor.largo)) {
        mejor = { tarifa, largo: nombre.length };
      }
    }
  }
  if (mejor) return { tarifa: mejor.tarifa, reconocido: true };
  return { tarifa: tarifas.find((t) => t.por_defecto) ?? tarifas.at(-1)!, reconocido: false };
}

export interface CotizacionEnvio {
  zona: string;
  zona_reconocida: boolean;
  tiempo: string;
  tarifa: number;
  costo: number;
  envio_gratis_aplicado: boolean;
}

/** Costo de envío a un lugar según el subtotal, aplicando la regla de envío gratis. */
export function costoDeEnvio(config: ConfigTienda, lugar: string, subtotal: number): CotizacionEnvio | undefined {
  const zona = zonaDeEnvio(config, lugar);
  if (!zona) return undefined;
  const { tarifa, reconocido } = zona;
  const desde = config.envios.envio_gratis_desde;
  const aplicaGratis =
    desde !== null && subtotal >= desde && !config.envios.envio_gratis_excepto_zonas.includes(tarifa.zona);
  return {
    zona: tarifa.zona,
    zona_reconocida: reconocido,
    tiempo: tarifa.tiempo,
    tarifa: tarifa.costo,
    costo: aplicaGratis ? 0 : tarifa.costo,
    envio_gratis_aplicado: aplicaGratis,
  };
}

export function describirEnvioGratis(config: ConfigTienda): string | undefined {
  const desde = config.envios.envio_gratis_desde;
  if (desde === null) return undefined;
  const excepto = config.envios.envio_gratis_excepto_zonas;
  return `Envío gratis en compras desde $${desde}${excepto.length ? ` (excepto ${excepto.join(", ")})` : ""}.`;
}

/** Busca la sucursal por ciudad (sin tildes ni mayúsculas). */
export function buscarSucursal(config: ConfigTienda, ciudad: string) {
  const texto = limpiarLugar(ciudad);
  return config.sucursales.find((s) => texto.includes(limpiarLugar(s.ciudad)));
}

/**
 * Motivo por el que una forma de pago no se puede usar con esa entrega (o si la tienda no la ofrece).
 * Devuelve undefined si se puede usar.
 */
export function formaPagoNoDisponible(
  config: ConfigTienda,
  forma: FormaPago,
  entrega: "retiro" | "envio",
): string | undefined {
  const fp = config.formas_de_pago;
  switch (forma) {
    case "efectivo":
      if (!fp.efectivo.activo) return "La tienda no recibe pagos en efectivo.";
      if (!fp.efectivo.solo_con_entrega.includes(entrega))
        return entrega === "envio"
          ? `${fp.efectivo.descripcion} El efectivo solo se acepta al retirar en tienda: no hay pago contra entrega.`
          : `${fp.efectivo.descripcion} El efectivo solo se acepta contra entrega.`;
      return undefined;
    case "transferencia":
      return fp.transferencia.activo ? undefined : "La tienda no recibe transferencias.";
    case "tarjeta":
      return fp.tarjeta.activo ? undefined : "La tienda no recibe pagos con tarjeta.";
    case "diferido":
      return fp.diferido.activo ? undefined : "La tienda no ofrece pagos diferidos.";
  }
}

export function formasDePagoActivas(config: ConfigTienda): FormaPago[] {
  const fp = config.formas_de_pago;
  return (["efectivo", "transferencia", "tarjeta", "diferido"] as const).filter((f) => fp[f].activo);
}

/** Texto con los datos para transferir, armado desde la configuración. */
export function instruccionesTransferencia(config: ConfigTienda): string {
  const t = config.formas_de_pago.transferencia;
  const cuentas = t.cuentas.map((c) => `${c.banco}, cuenta ${c.tipo} ${c.numero}`).join("; ");
  return [
    cuentas ? `Transferencia o depósito a: ${cuentas}.` : "Transferencia bancaria.",
    t.titular ? `A nombre de ${t.titular}${t.ruc ? `, RUC ${t.ruc}` : ""}.` : "",
    t.otros,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Cuota mensual con intereses (sistema francés). */
export function cuotaConIntereses(monto: number, meses: number, tasaAnualPct: number): number {
  const i = tasaAnualPct / 100 / 12;
  if (i === 0) return monto / meses;
  return (monto * i) / (1 - Math.pow(1 + i, -meses));
}

export function calcularDiferido(config: ConfigTienda, totalTarjeta: number, meses: number) {
  const d = config.formas_de_pago.diferido;
  if (!d.activo) return { error: "La tienda no ofrece pagos diferidos." };
  if (d.sin_intereses_meses.includes(meses)) {
    return { meses, cuota_mensual: redondear(totalTarjeta / meses), total: redondear(totalTarjeta), intereses: "sin intereses" };
  }
  if (d.con_intereses_meses.includes(meses)) {
    const c = cuotaConIntereses(totalTarjeta, meses, d.tasa_anual_aprox_pct);
    return {
      meses,
      cuota_mensual_aprox: redondear(c),
      total_aprox: redondear(c * meses),
      intereses: `con intereses (tasa anual aprox. ${d.tasa_anual_aprox_pct}%, puede variar según el banco emisor)`,
    };
  }
  const opciones = [
    d.sin_intereses_meses.length ? `sin intereses a ${d.sin_intereses_meses.join(", ")} meses` : "",
    d.con_intereses_meses.length ? `con intereses a ${d.con_intereses_meses.join(", ")} meses` : "",
  ].filter(Boolean);
  return { error: `No se ofrece diferido a ${meses} meses. Opciones: ${opciones.join("; ") || "ninguna"}.` };
}

const ALFABETO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin 0/O ni 1/I

/** Número de pedido difícil de adivinar, p. ej. TM-7K3Q9P. La base de datos garantiza que sea único. */
export function generarNumeroPedido(prefijo: string): string {
  const codigo = Array.from({ length: 6 }, () => ALFABETO[crypto.randomInt(ALFABETO.length)]).join("");
  return `${prefijo}-${codigo}`;
}
