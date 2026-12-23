import mongoose from "mongoose";
import { models } from "../models/index";
import { contificoService } from "./contifico.service";
import { logger } from "../utils/logger";
import type { EstadoFactura, EstadoSri, IFactura } from "../models/factura.model";
export interface FacturaEmitida {
  estadoCorreo?: import("./correo_factura").EstadoCorreo;
  facturaId: string;
  numeroFactura: string;
  estadoSri: EstadoSri;
  autorizacionSri: string;
  pdfUrl: string;
  xmlUrl: string;
  mensajeSri: string;
  totalGeneral: number;
  clienteNombre: string;
}

export function resumenFactura(f: any, clienteNombre: string): FacturaEmitida {
  return {
    facturaId: String(f._id),
    numeroFactura: f.numeroFactura,
    estadoSri: f.estadoSri,
    autorizacionSri: f.autorizacionSri,
    pdfUrl: f.pdfUrl,
    xmlUrl: f.xmlUrl,
    mensajeSri: f.mensajeSri,
    totalGeneral: f.totalGeneral,
    clienteNombre,
  };
}

// Tanto el botón como la tarea programada solo consultan documentos existentes.
export async function revisarSri(factura: IFactura) {
  const filtro = {
    _id: factura._id, contificoId: factura.contificoId, estadoSri: factura.estadoSri,
    sriRevisadoEn: factura.sriRevisadoEn ?? null, estado: { $nin: ["anulada", "cancelada"] as EstadoFactura[] },
  };
  const ahora = new Date();
  try {
    const doc = await contificoService.consultarDocumento(factura.contificoId);
    if (doc.id !== factura.contificoId || doc.estadoSri === "error") throw new Error("Estado desconocido");
    if (factura.estadoSri === "autorizado" && doc.estadoSri !== "autorizado") throw new Error("Consulta inconcluyente");
    const cambios = {
      estadoSri: doc.estadoSri, mensajeSri: doc.mensaje, sriRevisadoEn: ahora,
      ...(doc.autorizacion && { autorizacionSri: doc.autorizacion }),
      ...(doc.urlRide && { pdfUrl: doc.urlRide }),
      ...(doc.urlXml && { xmlUrl: doc.urlXml }),
      ...(doc.numero && { numeroFactura: doc.numero }),
      ...(doc.estadoSri === "autorizado" && !factura.autorizadaEn && { autorizadaEn: ahora }),
    };
    const result = await models.facturas.updateOne(filtro, { $set: cambios }, { timestamps: false });
    if (!result.matchedCount) return null;
    Object.assign(factura, cambios);
    return doc.estadoSri;
  } catch {
    await models.facturas.updateOne(filtro, { $set: { sriRevisadoEn: ahora } }, { timestamps: false });
    return null;
  }
}

export async function sincronizarFacturaSri(facturaId: string): Promise<{ exito: true; factura: FacturaEmitida } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(facturaId)) return { exito: false, error: "Factura inválida" };
  let factura = await models.facturas.findById(facturaId);
  if (!factura) return { exito: false, error: "Factura no encontrada" };
  if (!factura.contificoId || factura.estado === "anulada" || factura.estado === "cancelada" || factura.estadoSri === "simulado") {
    return { exito: false, error: "Factura sin documento activo en Contífico." };
  }
  const incompleta = !factura.pdfUrl || !factura.xmlUrl || !factura.autorizacionSri;
  if ((factura.estadoSri !== "autorizado" || incompleta) && !await revisarSri(factura)) {
    // Si ganó el cron u otro operador, mostrar la revisión guardada. No reintentar la emisión.
    const vigente = await models.facturas.findById(facturaId);
    if (!vigente || vigente.contificoId !== factura.contificoId || ["anulada", "cancelada"].includes(vigente.estado)
        || (vigente.estadoSri === factura.estadoSri && vigente.pdfUrl === factura.pdfUrl
            && vigente.xmlUrl === factura.xmlUrl && vigente.autorizacionSri === factura.autorizacionSri)) {
      return { exito: false, error: "No se pudo confirmar el estado del SRI. Actualiza el historial e intenta de nuevo." };
    }
    factura = vigente;
  }
  const cliente = await models.masterClientes.findById(factura.masterClienteId).select("nombreOficial").lean();
  return { exito: true, factura: resumenFactura(factura, String(cliente?.nombreOficial ?? "")) };
}

export async function seguimientoSri() {
  const activas = { estado: { $nin: ["anulada", "cancelada"] as const }, contificoId: { $type: "string" as const, $ne: "" } };
  const desde = (minutos: number) => new Date(Date.now() - minutos * 60000);
  // Reservar espacio en cada ciclo para las firmas, incluso si hay muchos adjuntos por recuperar.
  const firmadas = await models.facturas.find({
    ...activas, estadoSri: { $in: ["firmado", "enviado"] },
    $or: [
      { sriRevisadoEn: null },
      { sriRevisadoEn: { $lt: desde(1) }, createdAt: { $gte: desde(60) } },
      { sriRevisadoEn: { $lt: desde(10) }, createdAt: { $gte: desde(1440) } },
      { sriRevisadoEn: { $lt: desde(60) } },
    ],
  }).sort({ sriRevisadoEn: 1 }).limit(15);
  const otras = await models.facturas.find({
    ...activas,
    $or: [
      {
        estadoSri: "autorizado",
        $and: [
          { $or: [{ pdfUrl: { $in: ["", null] } }, { xmlUrl: { $in: ["", null] } }, { autorizacionSri: { $in: ["", null] } }] },
          { $or: [
            { sriRevisadoEn: null },
            { sriRevisadoEn: { $lt: desde(2) }, createdAt: { $gte: desde(60) } },
            { sriRevisadoEn: { $lt: desde(60) }, createdAt: { $gte: desde(1440) } },
            { sriRevisadoEn: { $lt: desde(1440) }, createdAt: { $gte: desde(30 * 1440) } },
          ] },
        ],
      },
      { sriRevisadoEn: null, estadoSri: { $in: ["sin_enviar", "error", "rechazado"] } },
      { sriRevisadoEn: { $lt: desde(1) }, createdAt: { $gte: desde(60) }, estadoSri: { $in: ["sin_enviar", "error"] } },
      { sriRevisadoEn: { $lt: desde(60) }, estadoSri: { $in: ["sin_enviar", "error"] } },
      { sriRevisadoEn: { $lt: desde(1440) }, estadoSri: "rechazado" },
    ],
  }).sort({ sriRevisadoEn: 1 }).limit(20 - firmadas.length);
  const pendientes = [...firmadas, ...otras];
  const resultados: (EstadoSri | null)[] = [];
  for (let i = 0; i < pendientes.length; i += 4) {
    resultados.push(...await Promise.all(pendientes.slice(i, i + 4).map(revisarSri)));
  }
  // Incluye las anteriores a 30 días y las que carecen de un ID para consultar.
  const enProceso = await models.facturas.aggregate([
    { $match: { estado: { $nin: ["anulada", "cancelada"] }, estadoSri: { $in: ["firmado", "enviado", "sin_enviar", "error", "rechazado"] } } },
    { $group: {
      _id: "$estadoSri", total: { $sum: 1 },
      sinId: { $sum: { $cond: [{ $gt: ["$contificoId", ""] }, 0, 1] } },
      masDeUnaHora: { $sum: { $cond: [{ $lt: ["$createdAt", desde(60)] }, 1, 0] } },
    } },
  ]);
  const estados = await models.facturas.aggregate([
    { $match: { estado: { $nin: ["anulada", "cancelada"] }, createdAt: { $gte: desde(30 * 1440) } } },
    { $group: { _id: "$estadoSri", total: { $sum: 1 },
      conCorreo: { $sum: { $cond: [{ $gt: ["$facturadoA.email", ""] }, 1, 0] } },
      conPDF: { $sum: { $cond: [{ $gt: ["$pdfUrl", ""] }, 1, 0] } },
      conXML: { $sum: { $cond: [{ $gt: ["$xmlUrl", ""] }, 1, 0] } },
      conClave: { $sum: { $cond: [
      { $regexMatch: { input: { $ifNull: ["$autorizacionSri", ""] }, regex: /^[0-9]{49}$/ } }, 1, 0,
    ] } } } },
  ]);
  const correos = await models.notificaciones.aggregate([
    { $match: { evento: "factura_emitida", createdAt: { $gte: desde(30 * 1440) } } },
    { $unwind: { path: "$entregas", preserveNullAndEmptyArrays: true } },
    { $match: { "entregas.canal": { $in: ["email", null] } } },
    { $group: { _id: { $ifNull: ["$entregas.estado", { $cond: [
      { $and: [{ $eq: ["$canal", "email"] }, { $eq: ["$estado", "enviada"] }, { $gt: ["$providerId", ""] }] },
      "enviada", "sin_confirmar",
    ] }] }, total: { $sum: 1 } } },
  ]);
  logger.info("[sri] seguimiento", {
    enProceso, correos,
    consultadas: resultados.length, autorizadas: resultados.filter(x => x === "autorizado").length,
    sinConfirmar: resultados.filter(x => !x).length, ultimos30Dias: estados,
  });
}

/** Al confirmar el pago, el cobro también queda en Contifico; si falla no bloquea. */
export async function registrarCobroContifico(factura: IFactura): Promise<void> {
  if (!factura.contificoId) return;
  const forma = /efectivo|cash/i.test(factura.referenciaPago) ? "EF" : "TRA";
  await contificoService.registrarCobro(factura.contificoId, {
    forma,
    monto: factura.totalGeneral,
    comprobante: factura.referenciaPago,
  });
}

/** Estados desde los que se puede anular: lo cobrado se devuelve primero, no se anula. */
const ANULABLES = new Set(["pendiente", "verificando"]);

/**
 * Anula una factura dentro del sistema y deja sus cajas otra vez pendientes de
 * facturar, como "Anular" en la plataforma anterior. No toca el SRI: una
 * factura autorizada se anula en el portal del SRI (o en Contifico), y el
 * counter lo ve advertido en la pantalla antes de confirmar.
 */
export async function anularFactura(
  facturaId: string,
  motivo: string,
  userId?: string
): Promise<{ exito: true; factura: IFactura; paquetesLiberados: number } | { exito: false; error: string; status: number }> {
  if (!mongoose.isValidObjectId(facturaId)) return { exito: false, error: "Factura inválida", status: 400 };
  const razon = String(motivo ?? "").trim();
  if (razon.length < 5) return { exito: false, error: "Escribe el motivo de la anulación.", status: 400 };

  const factura = await models.facturas.findById(facturaId);
  if (!factura) return { exito: false, error: "Factura no encontrada", status: 404 };
  if (factura.estado === "anulada") return { exito: false, error: "Esa factura ya está anulada.", status: 409 };
  if (!ANULABLES.has(factura.estado)) {
    return { exito: false, error: "La factura ya está pagada. Registra la devolución del pago antes de anularla.", status: 409 };
  }

  if ((factura.pagado || 0) > 0 || (factura.porVerificar || 0) > 0) {
    return { exito: false, error: "La factura tiene pagos registrados. Devuelve o anula esos pagos antes de anularla.", status: 409 };
  }

  const entregadas = await models.paquetes.countDocuments({ facturaId: factura._id, estado: "despachado" });
  if (entregadas > 0) {
    return { exito: false, error: `${entregadas} caja(s) de esta factura ya se entregaron. Anula primero el retiro en el counter.`, status: 409 };
  }

  // Condición en el update: si dos personas anulan a la vez, sólo una gana.
  const anulada = await models.facturas.findOneAndUpdate(
    { _id: factura._id, estado: { $in: ["pendiente", "verificando"] as EstadoFactura[] } },
    {
      $set: {
        estado: "anulada",
        anuladaMotivo: razon.slice(0, 300),
        anuladaPor: userId && mongoose.isValidObjectId(userId) ? new mongoose.Types.ObjectId(userId) : null,
        anuladaEn: new Date(),
      },
    },
    { new: true }
  );
  if (!anulada) return { exito: false, error: "La factura cambió de estado. Actualiza y vuelve a intentar.", status: 409 };

  const liberados = await models.paquetes.updateMany(
    { facturaId: factura._id },
    { $set: { estado: "validado", facturaId: null } }
  );

  logger.info("[facturacion] factura anulada", { factura: anulada.numeroFactura, motivo: razon, paquetes: liberados.modifiedCount });
  return { exito: true, factura: anulada, paquetesLiberados: liberados.modifiedCount };
}
