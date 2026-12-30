import { pedidoFactura, descripcionPedido } from "./pedido_factura";
import { enlaceTransferencia } from "./enlace_transferencia";
/**
 * Factura libre (como "Crear factura" en Tracking Premium): un cliente, sus
 * warehouses pendientes si se quiere, más líneas escritas a mano de servicio,
 * ítem o seguro, con descuento y fecha de vencimiento. Las cuentas son las
 * mismas que arma el payload de Contifico, así lo guardado es lo facturado.
 */
import mongoose from "mongoose";
import { models } from "../models/index";
import { env } from "../config/env";
import { armarDetalles, contificoService, type LineaFactura } from "./contifico.service";
import { notificarFactura } from "./correo_factura";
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
import type { ILineaLibre } from "../models/factura.model";
import { prepararEnvios, Solicitud, type ContextoEnvio } from "./comisiones_envio";
import { resolverCargos } from "./tarifas_invoice";
import { productoDelivery, normalizarLineas, normalizarDescuento, resolverVencimiento } from "./factura_validaciones";
export { normalizarLineas, normalizarDescuento, resolverVencimiento };
const money = (n: number) => Number(n.toFixed(2));

/**
 * Todas las líneas que van a Contifico: las de cajas agrupadas por tarifa
 * (flete con IVA, arancel sin IVA, como siempre) y luego las libres, todas con
 * el mismo porcentaje de descuento.
 */
export function lineasParaContifico(
  items: (ItemTarifado & { nombre?: string })[],
  libres: ILineaLibre[],
  ivaPorcentaje: number,
  descuentoPorcentaje: number
): LineaFactura[] {
  // Separar antes de agrupar: hay tarifas con el mismo precio y distinto IVA.
  const categoriaB = (i: { nombre?: string }) => i.nombre === "Courier Categoría B";
  const fletes = (cajas: typeof items) => cajas.some(i => "servicio" in i)
    ? cajas.map(i => ({ libras: i.cantidad ?? i.pesoLb, precio: i.fleteLb }))
    : agruparLineas(cajas).flete;
  const flete = fletes(items.filter(i => !categoriaB(i)));
  const fleteB = fletes(items.filter(categoriaB));
  const { arancel } = agruparLineas(items);
  function producto(l: ILineaLibre) {
    switch (l.tipo) {
      case "courier": return env.CONTIFICO_PRODUCTO_FLETE;
      case "reembolso": return env.CONTIFICO_PRODUCTO_ARANCEL;
      case "gestion": return "GCOMP01";
      case "aduana": return "TADU01";
      case "delivery": return productoDelivery(l.descripcion)!;
      default: return env.CONTIFICO_PRODUCTO_SERVICIO;
    }
  }
  const conDescuento = (l: LineaFactura): LineaFactura => (descuentoPorcentaje > 0 ? { ...l, porcentajeDescuento: descuentoPorcentaje } : l);
  return [
    ...flete.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_FLETE, cantidad: l.libras, precio: l.precio, porcentajeIva: ivaPorcentaje })),
    ...fleteB.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_FLETE, cantidad: l.libras, precio: l.precio, porcentajeIva: 0 })),
    ...arancel.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_ARANCEL, cantidad: 1, precio: l.total, porcentajeIva: 0 })),
    ...libres.map((l) => ({ codigoProducto: producto(l), cantidad: l.cantidad, precio: l.precioUnitario, porcentajeIva: l.gravaIva ? ivaPorcentaje : 0 })),
  ].filter(l => l.precio > 0 && l.cantidad > 0).map(conDescuento);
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

export interface EntradaLibre extends ContextoEnvio {
  clienteId: string;
  paqueteIds?: unknown;
  cargos?: unknown;
  totalRevisado?: unknown;
  lineas?: unknown;
  descuentoPorcentaje?: unknown;
  fechaVencimiento?: unknown;
  perfilId?: string;
  consumidorFinal?: boolean;
  /** false = no avisar al cliente al emitir ("enviar email" desmarcado en TP). */
  notificar?: boolean;
}

export async function prepararLibre(e: EntradaLibre, solicitar = false) {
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

  const ajuste = resolverCargos(e.cargos, paquetes, items);
  if (!ajuste.ok) return ajuste;
  const fechaEmision = new Date();
  const envio = await prepararEnvios(e, cliente, paquetes, ajuste.cargos, norm.lineas, desc.porcentaje, fechaEmision);
  if (!envio.ok) return envio;
  if (envio.riesgos.length && !solicitar && !envio.autorizacion) {
    const solicitud = typeof e.solicitudId === "string" && mongoose.isValidObjectId(e.solicitudId)
      ? await Solicitud.findOne({ _id: e.solicitudId, huella: envio.huella, solicitante: e.usuario?.id, estado: "aprobada" }).lean()
      : null;
    if (!solicitud) return { ok: false as const, error: "Se requiere autorización de gerencia. " + envio.riesgos.join(". "), requiereAutorizacion: true };
    envio.autorizacion = { solicitudId: String(solicitud._id), autorizadoPor: solicitud.autorizadoPor!, motivo: solicitud.motivoDecision!, fecha: solicitud.fechaDecision!, riesgos: envio.riesgos };
  }
  items = ajuste.items;
  const lineas = lineasParaContifico(items, norm.lineas, ivaPorcentaje, desc.porcentaje);
  const totales = totalesLibre(lineas);
  if (totales.total <= 0) return { ok: false as const, error: "El total debe ser mayor a $0." };
  return { ok: true as const, fechaEmision, envio, cliente, paquetes, items, cargos: ajuste.cargos, libres: norm.lineas, descuentoPorcentaje: desc.porcentaje, fechaVencimiento: venc.fecha, lineas, totales, ivaPorcentaje };
}

/** Lo que el counter ve antes de emitir: totales del servidor y qué le falta al cliente. */
export async function previewLibre(e: EntradaLibre) {
  const p = await prepararLibre(e);
  if (!p.ok) return { exito: false as const, error: p.error, requiereAutorizacion: "requiereAutorizacion" in p };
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
  if (!p.ok) return { exito: false as const, error: p.error, requiereAutorizacion: "requiereAutorizacion" in p };
  if (p.cargos.length && e.totalRevisado !== p.totales.total) {
    return { exito: false as const, error: "El total cambió. Revisa la factura otra vez." };
  }
  const receptor = prepararReceptor(p.cliente, p.totales.total, { consumidorFinal: e.consumidorFinal, perfilId: e.perfilId });
  if (!receptor.exito) return receptor;
  const { resuelto, datos, usaConsumidorFinal } = receptor;

  const pesoTotalLb = p.paquetes.reduce((s, i) => s + (Number(i.pesoLb) || 0), 0);
  const grupos = p.items.length ? agruparLineas(p.items) : { flete: [], arancel: [] };
  const totalFlete = p.envio.comisiones.length
    ? money(p.items.reduce((s, i) => s + money((i.cantidad ?? i.pesoLb) * i.fleteLb), 0))
    : money(grupos.flete.reduce((s, l) => s + l.total, 0));
  const totalArancel = money(grupos.arancel.reduce((s, l) => s + l.total, 0));
  const referencias = p.paquetes.map((x) => pedidoFactura(x).referencia);
  const resumenRefs = p.cargos.length ? "" : [...new Set(referencias.filter(Boolean))].join(", ");
  // Los detalles de Contifico no llevan texto: lo escrito por el counter va en la descripción.
  const descripcion = descripcionPedido(p.paquetes, [
    ...p.cargos.map((c, i) => `${referencias[i] || `Paquete ${i + 1}`} · ${c.nombre} · ${c.cantidad ? c.cantidad + " un." : c.pesoLb + " lb"} × $${c.fleteLb} + arancel $${c.arancelLb}/lb`),
    ...p.libres.map((l) => `${l.cantidad} × ${l.descripcion} ($${l.precioUnitario.toFixed(2)})${l.gravaIva ? "" : " sin IVA"}`),
    ...(p.paquetes.length ? [`${pesoTotalLb.toFixed(2)} lb · ${p.paquetes.length} paquete(s)${resumenRefs ? ": " + resumenRefs : ""}`] : []),
    ...(p.descuentoPorcentaje > 0 ? [`Descuento ${p.descuentoPorcentaje}%`] : []),
    `Casillero ${datos.codigoCasillero}`,
  ]);

  const identificacion = usaConsumidorFinal ? RUC_CONSUMIDOR_FINAL : datos.cedulaRuc;
  const solicitudId = p.envio.autorizacion?.solicitudId;
  if (solicitudId) {
    const reserva = await Solicitud.updateOne({ _id: solicitudId, estado: "aprobada", huella: p.envio.huella }, { $set: { estado: "usada" } });
    if (!reserva.modifiedCount) return { exito: false as const, error: "La autorización ya se utilizó." };
  }
  const emision = await contificoService.emitirFactura({
    fecha: p.fechaEmision,
    cliente: { identificacion, razonSocial: datos.nombreOficial, email: datos.email, telefono: datos.telefono, direccion: datos.direccion },
    lineas: p.lineas,
    descripcion,
  });
  if (solicitudId && (!emision.exito || emision.estadoSri === "simulado")) {
    await Solicitud.updateOne({ _id: solicitudId }, { $set: { estado: "aprobada" } });
  }
  if (emision.exito && emision.estadoSri === "simulado") return { exito: false as const, error: "Contifico no está configurado para emitir." };
  if (!emision.exito) return { exito: false as const, error: `Contifico rechazó la factura: ${emision.error}` };

  const factura = await models.facturas.create({
    numeroFactura: emision.numero,
    createdAt: p.fechaEmision,
    ...(p.envio.comisiones.length && {
      asesorId: p.envio.comisiones[0].asesorId,
      asesorNombre: p.envio.comisiones[0].asesor,
      comisionesEnvio: p.envio.comisiones,
      autorizacionEnvio: p.envio.autorizacion,
    }),
    notificacionOmitida: e.notificar === false,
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
    cargos: p.cargos.length ? p.cargos : p.items.map((item, i) => ({ ...item, paqueteId: String(p.paquetes[i]._id), nombre: "Tarifa de agencia" })),
    lineas: p.libres,
    subtotal: p.totales.subtotal,
    descuentoPorcentaje: p.descuentoPorcentaje,
    descuento: p.totales.descuento,
    baseIva: p.totales.baseIva,
    iva: p.totales.iva,
    ivaPaquetes: totalesLibre(lineasParaContifico(p.items, [], p.ivaPorcentaje, p.descuentoPorcentaje)).iva,
    totalGeneral: p.totales.total,
    fechaVencimiento: p.fechaVencimiento,
    pdfUrl: emision.urlRide,
    xmlUrl: emision.urlXml,
    contificoResponse: emision.raw || {},
    estado: "pendiente",
  });

  if (solicitudId) await Solicitud.updateOne({ _id: solicitudId }, { $set: { facturaId: String(factura._id) } });
  if (p.paquetes.length) {
    await models.paquetes.updateMany({ _id: { $in: p.paquetes.map((x) => x._id) } }, { $set: { estado: "facturado", facturaId: factura._id } });
  }

  const estadoCorreo = await notificarFactura({
    evento: "factura_emitida",
    destinatario: datos.email,
    destinatarioTelefono: datos.telefono,
    destinatarioNombre: datos.nombreOficial,
    operacionTipo: "factura",
    operacionId: factura._id.toString(),
    payload: { to: datos.email, ...payloadEmail(factura, datos.nombreOficial, datos.codigoCasillero, p.paquetes) },
  }, e.notificar !== false);

  return { exito: true as const, factura: { ...resumenFactura(factura, datos.nombreOficial), estadoCorreo } };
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
    paquetes: paquetes.map(pedidoFactura),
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
    .populate("paquetes", "wr sh trackingOriginal piezas.tracking contenido pesoLb")
    .populate("masterClienteId", "nombreOficial codigoCasillero email")
    .lean();
  if (!f) return { exito: false, error: "Factura no encontrada", status: 404 };
  const to = String(para || f.facturadoA?.email || f.masterClienteId?.email || "").trim().toLowerCase();
  if (!EMAIL_RX.test(to)) return { exito: false, error: "Escribe un correo válido para enviar la factura.", status: 400 };
  const nombre = f.facturadoA?.razonSocial || f.masterClienteId?.nombreOficial || "";
  const r = await sendFacturaEmitida({ to, ...payloadEmail(f, nombre, f.masterClienteId?.codigoCasillero ?? "", f.paquetes ?? []), portalUrl: enlaceTransferencia(facturaId) });
  if (!r.success) return { exito: false, error: `No se pudo enviar: ${r.error ?? "error del proveedor de correo"}`, status: 502 };
  // El proveedor ya aceptó el correo. No inducir otro envío si falla el registro.
  await models.facturas.updateOne({ _id: facturaId }, { $set: { correoReenviadoEn: new Date() } }, { timestamps: false })
    .catch(() => console.warn("[facturacion] No se pudo registrar la fecha del reenvío"));
  return { exito: true, para: to };
}
