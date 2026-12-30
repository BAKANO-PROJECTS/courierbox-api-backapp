import { datosEnvio } from "./tarifas_invoice";
import { TIPOS_LINEA_LIBRE, type ILineaLibre } from "../models/factura.model";
import { todayAsCalendarDate, toCalendarDate } from "../utils/calendar-date";

/** Igual que contifico.service: dos decimales con toFixed, para que ambos lados redondeen idéntico. */
const money = (n: number) => Number(n.toFixed(2));
const MAX_LINEAS = 50;
const DIA_MS = 24 * 60 * 60 * 1000;

type Resultado<T> = ({ ok: true } & T) | { ok: false; error: string };

export function productoDelivery(descripcion: string) {
  switch (descripcion) {
    case "Delivery": return "DLV001";
    case "DELIVERY AIRPORT": return "DELAIRPORT";
    case "ALMACENAJE APROX + DELIVERY": return "VFDJ764734";
    default: return null;
  }
}

/** Valida y redondea a centavos las líneas que escribió el counter. */
export function normalizarLineas(raw: unknown): Resultado<{ lineas: ILineaLibre[] }> {
  if (raw == null) return { ok: true, lineas: [] };
  if (!Array.isArray(raw)) return { ok: false, error: "Las líneas no tienen el formato esperado." };
  if (raw.length > MAX_LINEAS) return { ok: false, error: `Máximo ${MAX_LINEAS} líneas por factura.` };
  const lineas: ILineaLibre[] = [];
  for (const [i, l] of raw.entries()) {
    const n = i + 1;
    const tipo = String(l?.tipo ?? "");
    if (!TIPOS_LINEA_LIBRE.includes(tipo as ILineaLibre["tipo"])) return { ok: false, error: `Línea ${n}: tipo inválido.` };
    const descripcion = String(l?.descripcion ?? "").trim().slice(0, 200);
    if (!descripcion) return { ok: false, error: `Línea ${n}: escribe la descripción.` };
    if (tipo === "delivery" && !productoDelivery(descripcion)) {
      return { ok: false, error: `Línea ${n}: selecciona un producto de Delivery del catálogo.` };
    }
    const cantidad = Number(l?.cantidad);
    if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 100000) return { ok: false, error: `Línea ${n}: la cantidad debe ser mayor a 0.` };
    const precio = Number(l?.precioUnitario);
    if (!Number.isFinite(precio) || precio <= 0 || precio > 1000000) return { ok: false, error: `Línea ${n}: el precio debe ser mayor a 0.` };
    const linea = { tipo: tipo as ILineaLibre["tipo"], descripcion, cantidad: money(cantidad), precioUnitario: money(precio), gravaIva: tipo === "delivery" && productoDelivery(descripcion) === "DLV001" ? false : l?.gravaIva !== false };
    if (tipo === "reembolso" || tipo === "gestion") linea.gravaIva = false;
    if (tipo === "courier" || tipo === "aduana") linea.gravaIva = true;
    if (linea.cantidad <= 0 || linea.precioUnitario <= 0) return { ok: false, error: `Línea ${n}: cantidad y precio deben ser de al menos 0.01.` };
    if (tipo === "courier") {
      if (["celulares", "laptops"].includes(l.mercaderia) && !Number.isInteger(cantidad)) return { ok: false, error: "La cantidad debe ser entera." };
      lineas.push({ ...linea, ...datosEnvio(l), ...(l.valorDeclarado != null && { valorDeclarado: Number(l.valorDeclarado) }) });
    } else lineas.push(linea);
  }
  return { ok: true, lineas };
}

/** 0 ≤ descuento < 100, en porcentaje con dos decimales (lo que Contifico recibe por línea). */
export function normalizarDescuento(raw: unknown): Resultado<{ porcentaje: number }> {
  const n = raw == null || raw === "" ? 0 : Number(raw);
  if (!Number.isFinite(n) || n < 0 || n >= 100) return { ok: false, error: "El descuento debe estar entre 0 % y 99.99 %." };
  return { ok: true, porcentaje: money(n) };
}

/** Vencimiento: por defecto el día de emisión; nunca antes ni a más de un año. */
export function resolverVencimiento(raw: unknown, hoy: Date = todayAsCalendarDate()): Resultado<{ fecha: Date }> {
  if (raw == null || raw === "") return { ok: true, fecha: hoy };
  const fecha = toCalendarDate(raw);
  if (!fecha) return { ok: false, error: "La fecha de vencimiento no es válida." };
  if (fecha.getTime() < hoy.getTime()) return { ok: false, error: "El vencimiento no puede ser antes de la emisión (hoy)." };
  if (fecha.getTime() > hoy.getTime() + 366 * DIA_MS) return { ok: false, error: "El vencimiento no puede pasar de un año." };
  return { ok: true, fecha };
}

