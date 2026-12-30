const RUC_CONSUMIDOR_FINAL = "9999999999999";
const CEDULA_CONSUMIDOR_FINAL = "9999999999";

export interface ClienteFactura {
  /** Cédula (10) o RUC (13). "9999999999999" es consumidor final. */
  identificacion: string;
  razonSocial: string;
  email?: string;
  telefono?: string;
  direccion?: string;
}

export interface LineaFactura {
  codigoProducto: string;
  cantidad: number;
  precio: number;
  /**
   * 15 grava IVA, 0 tarifa cero. Contifico exige el campo numérico en cada
   * línea: mandarlo nulo ("no objeto de IVA") devuelve «falta campo:
   * porcentaje_iva», así que lo que no grava va como 0 %.
   */
  porcentajeIva: number;
  /** 0–100, sobre cantidad × precio. Sin él (o 0) la línea sale igual que siempre. */
  porcentajeDescuento?: number;
}

/** DD/MM/YYYY del día en Ecuador, que es la fecha que el SRI espera ver. */
export function fechaContifico(d: Date = new Date()): string {
  const partes = new Intl.DateTimeFormat("es-EC", {
    timeZone: "America/Guayaquil",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(d);
  const get = (t: string) => partes.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")}`;
}

const soloDigitos = (s: string) => String(s ?? "").replace(/\D+/g, "");

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Un correo sólo viaja si tiene forma de correo. Contifico valida el formato
 * incluso de un campo vacío: mandar `email: ""` devolvía «Formato de email
 * incorrecto» y tumbaba la factura de cualquier cliente sin correo.
 */
export function emailParaContifico(raw: unknown): string | undefined {
  const email = String(raw ?? "").trim().toLowerCase().slice(0, 50);
  return EMAIL_RX.test(email) ? email : undefined;
}

/**
 * El bloque `cliente` del documento. Contifico crea o reutiliza la persona por
 * identificación. Una natural con RUC lleva cédula y RUC con tipo N; una
 * sociedad (tercer dígito 6 o 9) es tipo J.
 */
export function clienteContifico(c: ClienteFactura) {
  const id = soloDigitos(c.identificacion);
  const esConsumidorFinal = id === RUC_CONSUMIDOR_FINAL || id === CEDULA_CONSUMIDOR_FINAL;
  if (esConsumidorFinal) {
    return {
      cedula: CEDULA_CONSUMIDOR_FINAL,
      ruc: RUC_CONSUMIDOR_FINAL,
      razon_social: "Consumidor Final",
      tipo: "N",
      es_extranjero: false,
    };
  }
  const tercer = Number(id[2]);
  const esRuc = id.length === 13;
  const tipo = esRuc && (tercer === 6 || tercer === 9) ? "J" : "N";

  // Lo opcional sólo va si tiene valor: Contifico valida el formato de lo que
  // recibe, aunque sea una cadena vacía.
  const cliente: Record<string, unknown> = {
    cedula: id.slice(0, 10),
    razon_social: c.razonSocial.trim().slice(0, 300),
    tipo,
    es_extranjero: false,
  };
  if (esRuc) cliente.ruc = id;
  const telefonos = soloDigitos(c.telefono ?? "").slice(0, 300);
  if (telefonos) cliente.telefonos = telefonos;
  const direccion = (c.direccion ?? "").trim().slice(0, 300);
  if (direccion) cliente.direccion = direccion;
  const email = emailParaContifico(c.email);
  if (email) cliente.email = email;
  return cliente;
}

export const money = (n: number) => Number(n.toFixed(2));

/** Como el SRI, redondear el bruto y su descuento antes de restar. */
export function baseNeta(cantidad: number, precio: number, descuento: number) {
  const bruto = money(cantidad * precio);
  return descuento > 0 ? money(bruto - money(bruto * descuento / 100)) : bruto;
}

/** Las líneas y los totales tal como Contifico los quiere, a partir de las nuestras. */
export function armarDetalles(lineas: Array<LineaFactura & { productoId: string }>) {
  let subtotalGravado = 0;
  let subtotalCero = 0;
  let iva = 0;
  const detalles = lineas.map((l) => {
    const descuento = Number(l.porcentajeDescuento) || 0;
    const base = baseNeta(l.cantidad, l.precio, descuento);
    const porcentaje = Number(l.porcentajeIva) || 0;
    const gravado = porcentaje > 0;
    if (gravado) {
      subtotalGravado += base;
      iva += money(base * (porcentaje / 100));
    } else subtotalCero += base;
    return {
      producto_id: l.productoId,
      cantidad: Number(l.cantidad.toFixed(2)),
      precio: Number(l.precio.toFixed(2)),
      porcentaje_iva: porcentaje,
      porcentaje_descuento: descuento,
      base_cero: gravado ? 0 : base,
      base_gravable: gravado ? base : 0,
      base_no_gravable: 0,
    };
  });
  subtotalGravado = money(subtotalGravado);
  subtotalCero = money(subtotalCero);
  iva = money(iva);
  return { detalles, subtotal_0: subtotalCero, subtotal_12: subtotalGravado, iva, total: money(subtotalGravado + subtotalCero + iva) };
}
