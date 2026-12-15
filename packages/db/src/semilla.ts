// Crea la tienda de demostración "TecnoMundo Ecuador" con su catálogo, un administrador y un vendedor.
// Si existe WHATSAPP_PHONE_NUMBER_ID y WHATSAPP_TOKEN en .env, conecta también ese número.
// Uso: npm run db:semilla   (se puede repetir: actualiza en vez de duplicar)
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { ConfigTiendaSchema, cifrar, filasAProductos, parseCsv, type ConfigTiendaEntrada } from "@rimaq/core";
import { cerrar, conTienda, raizDelRepo, sistema } from "./index.js";
import { guardarProductos } from "./productos.js";

const raiz = raizDelRepo();
const sinonimos = JSON.parse(fs.readFileSync(path.join(raiz, "demo/data/sinonimos.json"), "utf8"));
const csv = fs.readFileSync(path.join(raiz, "demo/data/catalogo.csv"), "utf8");

const config: ConfigTiendaEntrada = {
  rubro: "tienda de tecnología",
  descripcion:
    "Tienda de tecnología: laptops, celulares, tablets, monitores, impresoras y accesorios. Productos nuevos y sellados con factura.",
  horario_atencion: "Lunes a sábado de 09:30 a 19:00",
  sucursales: [
    { ciudad: "Quito", direccion: "Av. Amazonas N34-120 y Av. República, local 5", horario: "Lunes a sábado 09:30-19:00, domingo 10:00-14:00" },
    { ciudad: "Guayaquil", direccion: "Av. 9 de Octubre 1205 y Av. Quito, local 2", horario: "Lunes a sábado 09:30-19:00, domingo cerrado" },
  ],
  iva: "Todos los precios ya incluyen IVA 15%.",
  formas_de_pago: {
    efectivo: { activo: true, descripcion: "Precio de contado, pagando en caja de la sucursal.", solo_con_entrega: ["retiro"] },
    transferencia: {
      activo: true,
      titular: "TecnoMundo S.A.",
      ruc: "1790000000001",
      cuentas: [
        { banco: "Banco Pichincha", tipo: "corriente", numero: "2100000000" },
        { banco: "Banco Guayaquil", tipo: "ahorros", numero: "0000000000" },
      ],
      otros: "También DeUna.",
    },
    tarjeta: { activo: true, descripcion: "Precio con tarjeta, en un solo pago.", link_de_pago: "Le enviamos un link de pago con tarjeta (Payphone) por WhatsApp." },
    diferido: {
      activo: true,
      descripcion: "Con tarjeta de crédito Visa, Mastercard o Diners, sobre el precio con tarjeta.",
      sin_intereses_meses: [3, 6],
      con_intereses_meses: [9, 12],
      tasa_anual_aprox_pct: 15.6,
    },
  },
  envios: {
    activo: true,
    tarifas: [
      { zona: "Quito urbano o Guayaquil urbano", costo: 3.5, tiempo: "mismo día si se confirma antes de las 14:00", lugares: ["quito", "guayaquil"] },
      {
        zona: "Valles y periferia",
        costo: 5,
        tiempo: "24 horas",
        lugares: ["cumbaya", "tumbaco", "los chillos", "sangolqui", "conocoto", "puembo", "pifo", "samborondon", "via a la costa", "duran", "daule"],
      },
      {
        zona: "Capitales de provincia y ciudades principales",
        costo: 7,
        tiempo: "24 a 48 horas por Servientrega",
        lugares: ["cuenca", "ambato", "manta", "loja", "machala", "ibarra", "santo domingo", "riobamba", "portoviejo", "esmeraldas", "latacunga", "babahoyo", "tulcan", "azogues", "guaranda", "santa elena", "salinas", "quevedo", "milagro", "nueva loja", "lago agrio", "tena", "puyo", "macas", "zamora", "coca"],
      },
      { zona: "Galápagos", costo: 25, tiempo: "5 a 7 días", lugares: ["galapagos", "puerto ayora", "santa cruz", "san cristobal", "puerto baquerizo moreno", "isabela"] },
      { zona: "Resto del país", costo: 9, tiempo: "48 a 72 horas por Servientrega", por_defecto: true },
    ],
    envio_gratis_desde: 300,
    envio_gratis_excepto_zonas: ["Galápagos"],
  },
  garantia:
    "Garantía de tienda según el producto. Cubre defectos de fábrica, no golpes, humedad ni daños eléctricos. Para hacerla válida se necesita la factura.",
  politicas: "Cambios por defecto de fábrica dentro de 7 días con caja y accesorios completos. No hay devoluciones de dinero por cambio de opinión.",
  prefijo_pedidos: "TM",
};

const CLAVE_DEMO = process.env.SEMILLA_CLAVE ?? "rimaq-demo-2026";

async function main() {
  const configValida = ConfigTiendaSchema.parse(config);
  const login = await sistema.uno<{ tienda_id: string }>("SELECT tienda_id FROM buscar_usuario_para_login($1)", [
    "admin@tecnomundo.ec",
  ]);
  const tiendaId = login?.tienda_id ?? crypto.randomUUID();
  const hash = await bcrypt.hash(CLAVE_DEMO, 10);

  await conTienda(tiendaId, async (db) => {
    await db.q(
      `INSERT INTO tiendas (id, nombre, slug, config, sinonimos) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET nombre = EXCLUDED.nombre, config = EXCLUDED.config, sinonimos = EXCLUDED.sinonimos`,
      [tiendaId, "TecnoMundo Ecuador", "tecnomundo", configValida, sinonimos],
    );
    for (const u of [
      { nombre: "Bryan (administrador)", email: "admin@tecnomundo.ec", rol: "admin", tel: process.env.SEMILLA_TELEFONO_ADMIN ?? null },
      { nombre: "Ana (vendedora)", email: "ventas@tecnomundo.ec", rol: "vendedor", tel: null },
    ]) {
      await db.q(
        `INSERT INTO usuarios (tienda_id, nombre, email, password_hash, rol, telefono_whatsapp)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (lower(email)) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [tiendaId, u.nombre, u.email, hash, u.rol, u.tel],
      );
    }
    const { productos, errores } = filasAProductos(parseCsv(csv));
    if (errores.length) console.warn("Filas con errores:", errores);
    await guardarProductos(db, tiendaId, productos, "archivo", true);

    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const token = process.env.WHATSAPP_TOKEN;
    if (phoneNumberId && token) {
      await db.q(
        `INSERT INTO canales_whatsapp (tienda_id, phone_number_id, waba_id, numero_visible, token_cifrado)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (phone_number_id) DO UPDATE SET token_cifrado = EXCLUDED.token_cifrado, activo = true`,
        [tiendaId, phoneNumberId, process.env.WHATSAPP_WABA_ID ?? null, process.env.WHATSAPP_NUMERO_VISIBLE ?? null, cifrar(token)],
      );
      console.log(`Número de WhatsApp ${phoneNumberId} conectado a la tienda.`);
    }
    console.log(`Tienda TecnoMundo Ecuador lista: ${productos.length} productos.`);
  });
  console.log("Usuarios: admin@tecnomundo.ec y ventas@tecnomundo.ec (clave en SEMILLA_CLAVE o la de por defecto del README).");
}

try {
  await main();
} finally {
  await cerrar();
}
