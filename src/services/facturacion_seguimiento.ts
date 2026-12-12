import mongoose from "mongoose";
import { models } from "../models/index";
import { contificoService, type EmisionResult } from "./contifico.service";
import { logger } from "../utils/logger";
import type { EstadoFactura, EstadoSri, IFactura } from "../models/factura.model";
export interface FacturaEmitida {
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

/**
 * Vuelve a preguntar a Contifico cómo va la factura en el SRI y, si sigue sin
 * enviarse, la reenvía. Sirve para el botón "Actualizar estado" y para las que
 * quedaron en proceso cuando se emitieron.
 */
export async function sincronizarFacturaSri(facturaId: string): Promise<{ exito: true; factura: FacturaEmitida } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(facturaId)) return { exito: false, error: "Factura inválida" };
  const factura = await models.facturas.findById(facturaId);
  if (!factura) return { exito: false, error: "Factura no encontrada" };
  if (!factura.contificoId) return { exito: false, error: "Esta factura no se emitió en Contifico." };

  try {
    let doc = await contificoService.consultarDocumento(factura.contificoId);
    if (doc.estadoSri === "sin_enviar" || doc.estadoSri === "rechazado") {
      await contificoService.enviarSri(factura.contificoId);
      doc = await contificoService.consultarDocumento(factura.contificoId);
    }
    aplicarDocumento(factura, doc);
    await factura.save();
    const cliente = await models.masterClientes.findById(factura.masterClienteId).select("nombreOficial").lean();
    return { exito: true, factura: resumenFactura(factura, String((cliente as any)?.nombreOficial ?? "")) };
  } catch (err: any) {
    factura.estadoSri = "error";
    factura.mensajeSri = String(err?.message ?? err);
    factura.sriRevisadoEn = new Date();
    await factura.save();
    return { exito: false, error: factura.mensajeSri };
  }
}

function aplicarDocumento(factura: IFactura, doc: Awaited<ReturnType<typeof contificoService.consultarDocumento>>) {
  factura.estadoSri = doc.estadoSri;
  factura.mensajeSri = doc.mensaje;
  factura.autorizacionSri = doc.autorizacion || factura.autorizacionSri;
  factura.pdfUrl = doc.urlRide || factura.pdfUrl;
  factura.xmlUrl = doc.urlXml || factura.xmlUrl;
  if (doc.numero) factura.numeroFactura = doc.numero;
  factura.sriRevisadoEn = new Date();
  if (doc.estadoSri === "autorizado" && !factura.autorizadaEn) factura.autorizadaEn = new Date();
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
