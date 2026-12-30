import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { models } from "../models";
import { todayAsCalendarDate } from "../utils/calendar-date";
import { money, baseNeta } from "./contifico_payload";
import type { Cargo } from "./tarifas_invoice";
import type { ILineaLibre } from "../models/factura.model";

export const inicio = "2027-01-01";
export const hoy = (fecha = new Date()) => todayAsCalendarDate(fecha).toISOString().slice(0, 10);
export const rolesAsesor = ["asesor", "admin", "gerencia", "superadmin", "asistente"] as const;
// Igual que el inicio de sesión: las cuentas antiguas sin campo activo siguen habilitadas.
export const filtroAsesores = { activo: { $ne: false }, role: { $in: rolesAsesor } };
export const rolesGerencia = ["gerencia", "superadmin"];
export const claveReglas = "facturacion.comisionesEnvio";

export interface TarifaEnvio {
  servicio: string;
  mercaderia: string;
  unidad: "lb" | "unidad";
  costo: number;
  lista: number;
  verde: number | null;
  amarilla: number | null;
}

export interface Reglas {
  desde: string;
  tarifas: TarifaEnvio[];
  porcentajes: { verde: number; amarilla: number; sin_zonas: number };
  asesores: Record<string, boolean>;
}

const prioritario = (mercaderia: string, costo: number, lista: number, verde: number | null, amarilla: number | null): TarifaEnvio =>
  ({ servicio: "prioritario", mercaderia, unidad: verde === null ? "unidad" : "lb", costo, lista, verde, amarilla });

export const inicial: Reglas = {
  desde: inicio,
  tarifas: [
    { servicio: "sin_apuro", mercaderia: "", unidad: "lb", costo: 3, lista: 6, verde: 5.5, amarilla: 5 },
    { servicio: "estandar", mercaderia: "", unidad: "lb", costo: 5.6, lista: 8, verde: 7.75, amarilla: 7.5 },
    prioritario("variada", 6, 9, 8.5, 8),
    prioritario("splash_cremas", 6.5, 9.5, 9, 8.5),
    prioritario("perfumes", 8, 10.5, 10.1, 9.65),
    prioritario("electrodomesticos", 6.5, 9.5, 9, 8.5),
    prioritario("consolas", 10, 13, 12.5, 12),
    prioritario("celulares", 50, 95, null, null),
    prioritario("laptops", 60, 120, null, null),
  ],
  porcentajes: { verde: 20, amarilla: 10, sin_zonas: 20 },
  asesores: {},
};

export async function leerReglas(fecha: string) {
  const doc = await models.configuraciones.findOne({ clave: claveReglas }).lean();
  const historial = (doc?.valor ?? [inicial]) as Reglas[];
  const reglas = historial.findLast(r => r.desde <= fecha) ?? inicial;
  return { reglas, historial, version: doc?.updatedAt.toISOString() ?? "" };
}

export function comisionActiva(reglas: Reglas, asesor: { _id: unknown; name: string }) {
  return reglas.asesores[String(asesor._id)] ?? /^(ronny|mathias)(\s|$)/i.test(asesor.name.trim());
}

export interface DatosEnvio {
  servicio?: string;
  mercaderia?: string;
  detalleMercaderia?: string;
  valorDeclarado?: number;
}

export interface LineaEnvio extends DatosEnvio {
  paqueteId?: string;
  indiceLinea?: number;
  tarifa: number;
  cantidad: number;
  asesorId: string;
  asesor: string;
}

export function calcularEnvio(linea: LineaEnvio, reglas: Reglas, activa: boolean, anterior: boolean, venta = money(linea.tarifa * linea.cantidad)) {
  const { servicio, mercaderia = "", tarifa, cantidad } = linea;
  const fila = reglas.tarifas.find(t => t.servicio === servicio && t.mercaderia === mercaderia);
  const unidad = fila?.unidad ?? "lb";
  const costo = anterior || !fila ? null : money(fila.costo * cantidad);
  const margen = costo === null ? null : money(venta - costo);
  const bajoCosto = !!fila && tarifa < fila.costo;
  const zona = anterior ? "anterior"
    : !fila || bajoCosto ? "roja"
    : fila.verde === null ? "sin_zonas"
    : tarifa >= fila.verde ? "verde"
    : tarifa >= fila.amarilla! ? "amarilla" : "roja";
  const porcentaje = !activa || zona === "anterior" || zona === "roja" ? 0 : reglas.porcentajes[zona];
  const comision = anterior
    ? money(unidad === "lb" ? cantidad * 0.75 : 0)
    : porcentaje ? Math.round(Math.round((margen ?? 0) * 100) * Math.round(porcentaje * 100) / 10000) / 100 : 0;
  return { ...linea, unidad, venta, costo, margen, costoUnitario: costo === null ? null : fila!.costo, zona, porcentaje, comision };
}

export type ComisionEnvio = ReturnType<typeof calcularEnvio>;
export const solicitudSchema = new mongoose.Schema({
  solicitante: { type: String, required: true },
  clienteId: String, asesorId: String, cliente: String, asesor: String, motivo: String, riesgos: [String],
  datos: [mongoose.Schema.Types.Mixed],
  huella: { type: String, select: false },
  estado: { type: String, default: "pendiente" },
  autorizadoPor: String, fechaDecision: Date, motivoDecision: String, facturaId: String,
}, { timestamps: true, versionKey: false });
export const Solicitud = mongoose.model("SolicitudComisionEnvio", solicitudSchema);

export interface ContextoEnvio {
  asesorId?: unknown;
  solicitudId?: unknown;
  motivoAutorizacion?: unknown;
  usuario?: { id: string; role: string };
}

export async function prepararEnvios(
  contexto: ContextoEnvio,
  cliente: { _id: unknown; asesorId?: unknown },
  paquetes: { valorDeclarado?: number; piezas?: { valor: number }[] }[],
  cargos: Cargo[],
  libres: ILineaLibre[],
  descuento: number,
  fechaEmision = new Date(),
) {
  const fecha = hoy(fechaEmision);
  const anterior = fecha < inicio;
  const courier = libres.filter(l => l.tipo === "courier");
  const error = (error: string) => ({ ok: false as const, error });
  const vacio = { ok: true as const, comisiones: [] as ComisionEnvio[], riesgos: [] as string[], huella: "", autorizacion: undefined };
  if (!paquetes.length && !courier.length) return vacio;
  if (anterior && !contexto.asesorId && ![...cargos, ...courier].some(l => l.servicio)) return vacio;
  if (paquetes.length !== cargos.length) return error("Indica el servicio y la tarifa de cada caja.");
  if (!cliente.asesorId) return error("Asigna un asesor al cliente antes de facturar.");
  if (typeof contexto.asesorId !== "string" || !mongoose.isValidObjectId(contexto.asesorId)) return error("Elige el asesor de esta venta.");
  const asesor = await models.users.findOne({ _id: contexto.asesorId, ...filtroAsesores }).select("name").lean();
  if (!asesor) return error("Elige un asesor activo.");
  const { reglas } = await leerReglas(fecha);
  const activa = comisionActiva(reglas, asesor);
  const datos = { asesorId: String(asesor._id), asesor: asesor.name };
  const lineas: LineaEnvio[] = [];
  const riesgos: string[] = [];
  const entradas = [
    ...cargos.map((c, i) => ({
      linea: c, precio: c.fleteLb, cantidad: c.cantidad ?? c.pesoLb, paqueteId: c.paqueteId,
      valor: Math.max(paquetes[i].valorDeclarado ?? 0, ...(paquetes[i].piezas ?? []).map(p => p.valor || 0)),
    })),
    ...libres.flatMap((l, i) => l.tipo === "courier" ? [{
      linea: l, precio: l.precioUnitario, cantidad: l.cantidad, indiceLinea: i, valor: l.valorDeclarado ?? 0,
    }] : []),
  ];
  for (const [i, entrada] of entradas.entries()) {
    const { linea, precio, cantidad, valor } = entrada;
    const servicio = linea.servicio;
    const mercaderia = servicio === "prioritario" ? linea.mercaderia : "";
    const etiqueta = "Envío " + (i + 1);
    if (!["sin_apuro", "estandar", "prioritario"].includes(servicio ?? "")) return error(etiqueta + ". Elige un tipo de servicio.");
    if (typeof mercaderia !== "string" || !mercaderia && servicio === "prioritario") return error(etiqueta + ". Elige la mercadería.");
    const fila = reglas.tarifas.find(t => t.servicio === servicio && t.mercaderia === mercaderia);
    if (!fila && (mercaderia !== "otra" || !linea.detalleMercaderia?.trim())) return error(etiqueta + ". Describe la mercadería fuera del catálogo.");
    if (!Number.isFinite(valor) || valor < 0) return error(etiqueta + ". Revisa el valor declarado.");
    if (fila?.unidad === "unidad" && (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 100000 || !linea.cantidad)) {
      return error(etiqueta + ". Indica la cantidad de unidades completas.");
    }
    if (fila?.unidad !== "unidad" && "paqueteId" in linea && linea.cantidad !== undefined) return error(etiqueta + ". Las cajas por libra usan el peso.");
    const tarifa = Number((precio * (1 - descuento / 100)).toFixed(6));
    if (!anterior) {
      if (!fila) riesgos.push(etiqueta + ". Mercadería fuera del catálogo");
      if (valor > 500) riesgos.push(etiqueta + ". Valor declarado superior a $500");
      if (fila && tarifa < fila.costo) riesgos.push(etiqueta + ". Tarifa bajo costo");
    }
    const referencia = "paqueteId" in entrada ? { paqueteId: entrada.paqueteId } : { indiceLinea: entrada.indiceLinea };
    lineas.push({ ...datos, ...referencia, servicio, mercaderia, tarifa, cantidad, valorDeclarado: valor,
      ...(mercaderia === "otra" && { detalleMercaderia: linea.detalleMercaderia }) });
  }
  const comisiones = lineas.map((l, i) => calcularEnvio(l, reglas, activa, anterior, baseNeta(l.cantidad, entradas[i].precio, descuento)));
  const huella = createHash("sha256").update(JSON.stringify([String(cliente._id), comisiones, cargos, libres, descuento])).digest("hex");
  const motivo = typeof contexto.motivoAutorizacion === "string" ? contexto.motivoAutorizacion.trim() : "";
  const autorizacion: { solicitudId?: string; autorizadoPor: string; motivo: string; fecha: Date; riesgos: string[] } | undefined = riesgos.length && contexto.usuario && rolesGerencia.includes(contexto.usuario.role) && motivo && motivo.length <= 500
    ? { autorizadoPor: contexto.usuario.id, motivo, fecha: new Date(), riesgos } : undefined;
  return { ok: true as const, comisiones, riesgos, huella, autorizacion };
}
