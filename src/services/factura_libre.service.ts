/**
 * Factura libre (como "Crear factura" en Tracking Premium): un cliente, sus
 * warehouses pendientes si se quiere, más líneas escritas a mano de servicio,
 * ítem o seguro, con descuento y fecha de vencimiento. Las cuentas son las
 * mismas que arma el payload de Contifico, así lo guardado es lo facturado.
 */
import mongoose from "mongoose";
import { models } from "../models/index";
import { env } from "../config/env";
import { logger } from "../utils/logger";
import { armarDetalles, contificoService, type LineaFactura } from "./contifico.service";
import { createAndSendNotification } from "./notification.service";
import { sendFacturaEmitida } from "./email.service";
import { obtenerIvaPorcentaje } from "./configuracion_facturacion.service";
import {
  agruparLineas,
  cargarSeleccion,
  datosSegunPerfil,
  perfilesDe,
  prepararReceptor,
  resumenFactura,
  validarClienteParaFactura,
  RUC_CONSUMIDOR_FINAL,
  type ItemTarifado,
} from "./facturacion.service";
import { TIPOS_LINEA_LIBRE, type ILineaLibre } from "../models/factura.model";
import { todayAsCalendarDate, toCalendarDate } from "../utils/calendar-date";

/** Igual que contifico.service: dos decimales con toFixed, para que ambos lados redondeen idéntico. */
const money = (n: number) => Number(n.toFixed(2));
const MAX_LINEAS = 50;
const DIA_MS = 24 * 60 * 60 * 1000;

type Resultado<T> = ({ ok: true } & T) | { ok: false; error: string };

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
    const cantidad = Number(l?.cantidad);
    if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 100000) return { ok: false, error: `Línea ${n}: la cantidad debe ser mayor a 0.` };
    const precio = Number(l?.precioUnitario);
    if (!Number.isFinite(precio) || precio <= 0 || precio > 1000000) return { ok: false, error: `Línea ${n}: el precio debe ser mayor a 0.` };
    const linea = { tipo: tipo as ILineaLibre["tipo"], descripcion, cantidad: money(cantidad), precioUnitario: money(precio), gravaIva: l?.gravaIva !== false };
    if (linea.cantidad <= 0 || linea.precioUnitario <= 0) return { ok: false, error: `Línea ${n}: cantidad y precio deben ser de al menos 0.01.` };
    lineas.push(linea);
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

/**
 * Todas las líneas que van a Contifico: las de cajas agrupadas por tarifa
 * (flete con IVA, arancel sin IVA, como siempre) y luego las libres, todas con
 * el mismo porcentaje de descuento.
 */
export function lineasParaContifico(
  items: ItemTarifado[],
  libres: ILineaLibre[],
  ivaPorcentaje: number,
  descuentoPorcentaje: number
): LineaFactura[] {
  const { flete, arancel } = items.length ? agruparLineas(items) : { flete: [], arancel: [] };
  const conDescuento = (l: LineaFactura): LineaFactura => (descuentoPorcentaje > 0 ? { ...l, porcentajeDescuento: descuentoPorcentaje } : l);
  return [
    ...flete.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_FLETE, cantidad: l.libras, precio: l.precio, porcentajeIva: ivaPorcentaje })),
    ...arancel.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_ARANCEL, cantidad: l.libras, precio: l.precio, porcentajeIva: 0 })),
    ...libres.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_SERVICIO, cantidad: l.cantidad, precio: l.precioUnitario, porcentajeIva: l.gravaIva ? ivaPorcentaje : 0 })),
  ].map(conDescuento);
}

export interface TotalesLibre {
  subtotal: number;
  descuento: number;
  baseIva: number;
  baseCero: number;
  iva: number;
  total: number;
}

/** Los totales salen de armarDetalles, el mismo cálculo que viaja a Contifico. */
export function totalesLibre(lineas: LineaFactura[]): TotalesLibre {
  const t = armarDetalles(lineas.map((l) => ({ ...l, productoId: "" })));
  const subtotal = money(lineas.reduce((s, l) => s + money(l.cantidad * l.precio), 0));
  const descuento = money(subtotal - t.subtotal_0 - t.subtotal_12);
  return { subtotal, descuento, baseIva: t.subtotal_12, baseCero: t.subtotal_0, iva: t.iva, total: t.total };
}

export interface EntradaLibre {
  clienteId: string;
  paqueteIds?: unknown;
  lineas?: unknown;
  descuentoPorcentaje?: unknown;
  fechaVencimiento?: unknown;
  perfilId?: string;
  consumidorFinal?: boolean;
  /** false = no avisar al cliente al emitir ("enviar email" desmarcado en TP). */
  notificar?: boolean;
}

async function prepararLibre(e: EntradaLibre) {
  if (!mongoose.isValidObjectId(e.clienteId)) return { ok: false as const, error: "Elige un cliente." };
  const norm = normalizarLineas(e.lineas);
  if (!norm.ok) return norm;
  const desc = normalizarDescuento(e.descuentoPorcentaje);
  if (!desc.ok) return desc;
  const venc = resolverVencimiento(e.fechaVencimiento);
  if (!venc.ok) return venc;
  const paqueteIds = [...new Set((Array.isArray(e.paqueteIds) ? e.paqueteIds : []).map(String))];
  if (paqueteIds.some((id) => !mongoose.isValidObjectId(id))) return { ok: false as const, error: "Warehouse inválido." };
  if (!paqueteIds.length && !norm.lineas.length) return { ok: false as const, error: "Agrega al menos un warehouse o una línea." };

  let paquetes: any[] = [];
  let items: ItemTarifado[] = [];
  let cliente: any;
  let ivaPorcentaje: number;
  if (paqueteIds.length) {
    const sel = await cargarSeleccion(paqueteIds);
    if ("error" in sel) return { ok: false as const, error: String(sel.error) };
    if (String(sel.cliente._id) !== e.clienteId) return { ok: false as const, error: "Esos warehouses son de otro cliente." };
    if (sel.paquetes.length !== paqueteIds.length) return { ok: false as const, error: "Alguno de los warehouses ya no existe. Actualiza." };
    if (sel.paquetes.some((p) => p.facturaId)) return { ok: false as const, error: "Alguno de esos paquetes ya tiene factura. Actualiza la búsqueda." };
    ({ paquetes, items, cliente } = sel);
    ivaPorcentaje = sel.tarifas.ivaPorcentaje;
  } else {
    cliente = await models.masterClientes.findById(e.clienteId).lean();
    if (!cliente) return { ok: false as const, error: "Cliente no encontrado" };
    ivaPorcentaje = await obtenerIvaPorcentaje();
  }

  const lineas = lineasParaContifico(items, norm.lineas, ivaPorcentaje, desc.porcentaje);
  const totales = totalesLibre(lineas);
  if (totales.total <= 0) return { ok: false as const, error: "El total debe ser mayor a $0." };
  return { ok: true as const, cliente, paquetes, items, libres: norm.lineas, descuentoPorcentaje: desc.porcentaje, fechaVencimiento: venc.fecha, lineas, totales, ivaPorcentaje };
}

/** Lo que el counter ve antes de emitir: totales del servidor y qué le falta al cliente. */
export async function previewLibre(e: EntradaLibre) {
  const p = await prepararLibre(e);
  if (!p.ok) return { exito: false as const, error: p.error };
  const resuelto = datosSegunPerfil(p.cliente, e.perfilId);
  if (!resuelto) return { exito: false as const, error: "Ese perfil de facturación ya no existe" };
  return {
    exito: true as const,
    totales: p.totales,
    ivaPorcentaje: p.ivaPorcentaje,
    fechaVencimiento: p.fechaVencimiento,
    cliente: resuelto.datos,
    perfilId: resuelto.perfil.id,
    perfiles: perfilesDe(p.cliente),
    ...validarClienteParaFactura(resuelto.datos, p.totales.total),
  };
}

const fechaCorta = (d: Date) => d.toISOString().slice(0, 10).split("-").reverse().join("/");

export async function facturarLibre(e: EntradaLibre) {
  const p = await prepararLibre(e);
  if (!p.ok) return { exito: false as const, error: p.error };
  const receptor = prepararReceptor(p.cliente, p.totales.total, { consumidorFinal: e.consumidorFinal, perfilId: e.perfilId });
  if (!receptor.exito) return receptor;
  const { resuelto, datos, usaConsumidorFinal } = receptor;

  const pesoTotalLb = p.items.reduce((s, i) => s + (Number(i.pesoLb) || 0), 0);
  const grupos = p.items.length ? agruparLineas(p.items) : { flete: [], arancel: [] };
  const totalFlete = money(grupos.flete.reduce((s, l) => s + l.total, 0));
  const totalArancel = money(grupos.arancel.reduce((s, l) => s + l.total, 0));
  const referencias = p.paquetes.map((x) => x.wr || x.sh || x.trackingOriginal).filter(Boolean);
  // Los detalles de Contifico no llevan texto: lo escrito por el counter va en la descripción.
  const descripcion = [
    ...p.libres.map((l) => `${l.cantidad} × ${l.descripcion} ($${l.precioUnitario.toFixed(2)})${l.gravaIva ? "" : " sin IVA"}`),
    ...(p.paquetes.length ? [`${pesoTotalLb.toFixed(2)} lb · ${p.paquetes.length} paquete(s): ${referencias.join(", ")}`] : []),
    ...(p.descuentoPorcentaje > 0 ? [`Descuento ${p.descuentoPorcentaje}%`] : []),
    `Casillero ${datos.codigoCasillero}`,
    `Vence ${fechaCorta(p.fechaVencimiento)}`,
  ].join("\n");

  const identificacion = usaConsumidorFinal ? RUC_CONSUMIDOR_FINAL : datos.cedulaRuc;
  const emision = await contificoService.emitirFactura({
    cliente: { identificacion, razonSocial: datos.nombreOficial, email: datos.email, telefono: datos.telefono, direccion: datos.direccion },
    lineas: p.lineas,
    descripcion,
  });
  if (!emision.exito) return { exito: false as const, error: `Contifico rechazó la factura: ${emision.error}` };

  const factura = await models.facturas.create({
    numeroFactura: emision.numero,
    contificoId: emision.id,
    autorizacionSri: emision.autorizacion,
    estadoSri: emision.estadoSri,
    mensajeSri: emision.mensaje,
    autorizadaEn: emision.estadoSri === "autorizado" ? new Date() : null,
    sriRevisadoEn: new Date(),
    masterClienteId: p.cliente._id,
    facturadoA: { perfilId: resuelto.perfil.id, identificacion, razonSocial: usaConsumidorFinal ? "Consumidor Final" : datos.nombreOficial, email: datos.email },
    paquetes: p.paquetes.map((x) => x._id),
    pesoTotalLb,
    totalFlete,
    totalArancel,
    lineas: p.libres,
    subtotal: p.totales.subtotal,
    descuentoPorcentaje: p.descuentoPorcentaje,
    descuento: p.totales.descuento,
    baseIva: p.totales.baseIva,
    iva: p.totales.iva,
    totalGeneral: p.totales.total,
    fechaVencimiento: p.fechaVencimiento,
    pdfUrl: emision.urlRide,
    xmlUrl: emision.urlXml,
    contificoResponse: emision.raw || {},
    estado: "pendiente",
  });

  if (p.paquetes.length) {
    await models.paquetes.updateMany({ _id: { $in: p.paquetes.map((x) => x._id) } }, { $set: { estado: "facturado", facturaId: factura._id } });
  }

  if (e.notificar !== false && (datos.email || datos.telefono)) {
    createAndSendNotification({
      evento: "factura_emitida",
      destinatario: datos.email,
      destinatarioTelefono: datos.telefono,
      destinatarioNombre: datos.nombreOficial,
      operacionTipo: "factura",
      operacionId: factura._id.toString(),
      payload: { to: datos.email, ...payloadEmail(factura, datos.nombreOficial, datos.codigoCasillero, p.paquetes) },
    }).catch((err) => logger.error("[factura-libre] notificación error:", err));
  }

  return { exito: true as const, factura: resumenFactura(factura, datos.nombreOficial) };
}

/** Lo que la plantilla de correo de factura necesita, para la emisión y para reenviarla. */
export function payloadEmail(f: any, clienteNombre: string, codigoCasillero: string, paquetes: any[]) {
  return {
    clienteNombre,
    numeroFactura: f.numeroFactura,
    codigoCasillero,
    pesoTotalLb: f.pesoTotalLb,
    totalFlete: f.totalFlete,
    totalArancel: f.totalArancel,
    totalIva: f.iva,
    totalGeneral: f.totalGeneral,
    pdfUrl: f.pdfUrl,
    paquetes: paquetes.map((x) => ({ referencia: x.wr || x.sh || x.trackingOriginal, descripcion: x.contenido, pesoLb: x.pesoLb })),
    ...(f.lineas?.length ? { lineas: f.lineas.map((l: ILineaLibre) => ({ descripcion: l.descripcion, cantidad: l.cantidad, total: money(l.cantidad * l.precioUnitario) })) } : {}),
    ...(f.descuento > 0 ? { descuento: f.descuento } : {}),
    ...(f.fechaVencimiento ? { fechaVencimiento: fechaCorta(new Date(f.fechaVencimiento)) } : {}),
    portalUrl: `${env.FRONTEND_ORIGIN[0] ?? "https://courierboxlogistics.com"}/pagos`,
  };
}

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** "Enviar por email" desde el detalle: la misma plantilla de la emisión, con el RIDE si Contifico lo dio. */
export async function enviarFacturaPorEmail(facturaId: string, para?: string): Promise<{ exito: true; para: string } | { exito: false; error: string; status: number }> {
  if (!mongoose.isValidObjectId(facturaId)) return { exito: false, error: "Factura inválida", status: 400 };
  const f: any = await models.facturas
    .findById(facturaId)
    .populate("paquetes", "wr sh trackingOriginal contenido pesoLb")
    .populate("masterClienteId", "nombreOficial codigoCasillero email")
    .lean();
  if (!f) return { exito: false, error: "Factura no encontrada", status: 404 };
  const to = String(para || f.facturadoA?.email || f.masterClienteId?.email || "").trim().toLowerCase();
  if (!EMAIL_RX.test(to)) return { exito: false, error: "Escribe un correo válido para enviar la factura.", status: 400 };
  const nombre = f.facturadoA?.razonSocial || f.masterClienteId?.nombreOficial || "";
  const r = await sendFacturaEmitida({ to, ...payloadEmail(f, nombre, f.masterClienteId?.codigoCasillero ?? "", f.paquetes ?? []) });
  if (!r.success) return { exito: false, error: `No se pudo enviar: ${r.error ?? "error del proveedor de correo"}`, status: 502 };
  return { exito: true, para: to };
}
