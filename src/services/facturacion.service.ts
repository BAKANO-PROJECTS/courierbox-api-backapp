import { pedidoFactura, descripcionPedido } from "./pedido_factura";
import mongoose from "mongoose";
import { hoy, inicio } from "./comisiones_envio";
import { models } from "../models/index";
import { contificoService, type EmisionResult } from "./contifico.service";
import { enviarWebhookFactura } from "./ghl-webhook.service";
import { notificarFactura } from "./correo_factura";
import { logger } from "../utils/logger";
import { env } from "../config/env";
import type { EstadoFactura, EstadoSri, IFactura } from "../models/factura.model";
export * from "./facturacion_cliente";
export * from "./facturacion_tarifas";
export * from "./facturacion_perfiles";
import { validarClienteParaFactura, soloDigitos, TOPE_CONSUMIDOR_FINAL, RUC_CONSUMIDOR_FINAL, type DatoFaltante, type ClienteFacturable } from "./facturacion_cliente";
import { datosSegunPerfil, perfilesDe, type PerfilFacturacion } from "./facturacion_perfiles";
import { cargarSeleccion, agruparLineas } from "./facturacion_tarifas";
/** Lo que el counter necesita ver antes de emitir: cliente, totales y qué falta. */
export async function validarSeleccion(paqueteIds: string[], perfilId?: string) {
  const sel = await cargarSeleccion(paqueteIds);
  if ("error" in sel) return { exito: false as const, error: String(sel.error) };
  const resuelto = datosSegunPerfil(sel.cliente, perfilId);
  if (!resuelto) return { exito: false as const, error: "Ese perfil de facturación ya no existe" };
  const cliente = resuelto.datos;
  const yaFacturado = sel.paquetes.filter((p) => p.facturaId);
  const validacion = validarClienteParaFactura(cliente, sel.totales.totalGeneral);
  return {
    exito: true as const,
    cliente,
    perfilId: resuelto.perfil.id,
    perfiles: perfilesDe(sel.cliente),
    totales: sel.totales,
    tarifas: sel.tarifas,
    ...validacion,
    listo: validacion.listo && yaFacturado.length === 0,
    yaFacturados: yaFacturado.map((p) => p.wr || p.sh || String(p._id)),
  };
}

export * from "./facturacion_seguimiento";
import { resumenFactura, type FacturaEmitida } from "./facturacion_seguimiento";
/**
 * A quién sale la factura (perfil elegido) y si el SRI la aceptaría: sin
 * identificación sólo cabe consumidor final, y hasta el tope.
 */
export function prepararReceptor(
  cliente: any,
  totalGeneral: number,
  opciones: { consumidorFinal?: boolean; perfilId?: string }
):
  | { exito: true; resuelto: { datos: ClienteFacturable; perfil: PerfilFacturacion }; datos: ClienteFacturable; usaConsumidorFinal: boolean }
  | { exito: false; error: string; faltantes?: DatoFaltante[]; consumidorFinalPosible?: boolean } {
  const resuelto = datosSegunPerfil(cliente, opciones.perfilId);
  if (!resuelto) return { exito: false, error: "Ese perfil de facturación ya no existe. Elige otro." };
  const datos = resuelto.datos;
  const validacion = validarClienteParaFactura(datos, totalGeneral);
  const usaConsumidorFinal = Boolean(opciones.consumidorFinal) && !soloDigitos(datos.cedulaRuc);
  if (usaConsumidorFinal && !validacion.consumidorFinalPosible) {
    return { exito: false, error: `El SRI no admite consumidor final por más de $${TOPE_CONSUMIDOR_FINAL}. Completa la cédula o RUC.` };
  }
  const requeridos = validacion.faltantes.filter((f) => f.requerido && !(usaConsumidorFinal && f.campo === "cedulaRuc"));
  if (requeridos.length) {
    return {
      exito: false,
      error: "Faltan datos del cliente para facturar.",
      faltantes: validacion.faltantes,
      consumidorFinalPosible: validacion.consumidorFinalPosible,
    };
  }
  return { exito: true, resuelto, datos, usaConsumidorFinal };
}

/**
 * Emite la factura electrónica. Antes se guardaba la factura y se marcaban los
 * paquetes como facturados aunque Contifico hubiera fallado, con un número
 * TEMP-…; ahora, si Contifico no la acepta, no queda nada a medias.
 */
export async function facturarPaquetes(
  paqueteIds: string[],
  opciones: { consumidorFinal?: boolean; perfilId?: string } = {}
): Promise<
  | { exito: true; factura: FacturaEmitida }
  | { exito: false; error: string; faltantes?: DatoFaltante[]; consumidorFinalPosible?: boolean }
> {
  const sel = await cargarSeleccion(paqueteIds);
  if ("error" in sel) return { exito: false, error: String(sel.error) };
  if (hoy() >= inicio) return { exito: false, error: "Usa Nueva factura para elegir el asesor, servicio y tarifa de cada envío." };
  const { paquetes, cliente, totales, tarifas, items } = sel;

  if (paquetes.some((p) => p.facturaId)) {
    return { exito: false, error: "Alguno de esos paquetes ya tiene factura. Actualiza la búsqueda." };
  }

  const receptor = prepararReceptor(cliente, totales.totalGeneral, opciones);
  if (!receptor.exito) return receptor;
  const { resuelto, datos, usaConsumidorFinal } = receptor;

  const { pesoTotalLb: pesoTotal, totalFlete, totalArancel, totalIva, totalGeneral } = totales;
  const lineas = agruparLineas(items);
  const referencias = [...new Set(paquetes.map((p) => pedidoFactura(p).referencia).filter(Boolean))];
  const descripcion = descripcionPedido(paquetes, [
    `${pesoTotal.toFixed(2)} lb · ${paquetes.length} paquete(s)`,
    ...(referencias.length ? [referencias.join(", ")] : []),
    `Casillero ${datos.codigoCasillero}`,
  ]);

  const emision: EmisionResult = await contificoService.emitirFactura({
    cliente: {
      identificacion: usaConsumidorFinal ? RUC_CONSUMIDOR_FINAL : datos.cedulaRuc,
      razonSocial: datos.nombreOficial,
      email: datos.email,
      telefono: datos.telefono,
      direccion: datos.direccion,
    },
    lineas: [
      ...lineas.flete.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_FLETE, cantidad: l.libras, precio: l.precio, porcentajeIva: tarifas.ivaPorcentaje })),
      ...lineas.arancel.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_ARANCEL, cantidad: l.libras, precio: l.precio, porcentajeIva: 0 })),
    ],
    descripcion,
  });

  if (emision.exito && emision.estadoSri === "simulado") return { exito: false, error: "Contifico no está configurado para emitir." };
  if (!emision.exito) {
    return { exito: false, error: `Contifico rechazó la factura: ${emision.error}` };
  }

  const factura = await models.facturas.create({
    numeroFactura: emision.numero,
    contificoId: emision.id,
    autorizacionSri: emision.autorizacion,
    estadoSri: emision.estadoSri,
    mensajeSri: emision.mensaje,
    autorizadaEn: emision.estadoSri === "autorizado" ? new Date() : null,
    sriRevisadoEn: new Date(),
    masterClienteId: cliente._id,
    facturadoA: {
      perfilId: resuelto.perfil.id,
      identificacion: usaConsumidorFinal ? RUC_CONSUMIDOR_FINAL : datos.cedulaRuc,
      razonSocial: usaConsumidorFinal ? "Consumidor Final" : datos.nombreOficial,
      email: datos.email,
    },
    paquetes: paqueteIds,
    cargos: items.map((item, i) => ({ ...item, paqueteId: String(paquetes[i]._id), nombre: "Tarifa de agencia" })),
    pesoTotalLb: pesoTotal,
    totalFlete,
    totalArancel,
    totalGeneral,
    iva: totalIva,
    pdfUrl: emision.urlRide,
    xmlUrl: emision.urlXml,
    contificoResponse: emision.raw || {},
    estado: "pendiente",
  });

  await models.paquetes.updateMany(
    { _id: { $in: paqueteIds } },
    { $set: { estado: "facturado", facturaId: factura._id } }
  );

  // Legacy CRM webhook: no-ops when its URL is unset, which it now is.
  enviarWebhookFactura({
    facturaId: factura._id.toString(),
    numeroFactura: factura.numeroFactura,
    totalAmount: factura.totalGeneral,
    pdfUrl: factura.pdfUrl,
    clienteNombre: datos.nombreOficial,
    clienteTelefono: datos.telefono,
    clienteEmail: datos.email,
    codigoCasillero: datos.codigoCasillero,
  }).catch((err) => logger.error("[facturacion] webhook error:", err));

  // The real channel: the shared ledger, so the invoice reaches the client by
  // email and leaves a ready-to-send WhatsApp message like every other event.
  const estadoCorreo = await notificarFactura({
    evento: "factura_emitida",
    destinatario: datos.email,
    destinatarioTelefono: datos.telefono,
    destinatarioNombre: datos.nombreOficial,
    operacionTipo: "factura",
    operacionId: factura._id.toString(),
    payload: {
      to: datos.email,
      clienteNombre: datos.nombreOficial,
      numeroFactura: factura.numeroFactura,
      codigoCasillero: datos.codigoCasillero,
      pesoTotalLb: pesoTotal,
      totalFlete,
      totalArancel,
      totalIva,
      totalGeneral: factura.totalGeneral,
      pdfUrl: factura.pdfUrl,
      paquetes: paquetes.map(pedidoFactura),
      portalUrl: `${env.FRONTEND_ORIGIN[0] ?? "https://courierboxlogistics.com"}/pagos`,
    },
  });

  return { exito: true, factura: { ...resumenFactura(factura, datos.nombreOficial), estadoCorreo } };
}
