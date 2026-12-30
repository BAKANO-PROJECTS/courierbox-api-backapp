import type { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import { models } from "../models/index";
import { enviarFacturaPorEmail, facturarLibre, previewLibre, type EntradaLibre } from "../services/factura_libre.service";

export const entrada = (req: Request, b = req.body): EntradaLibre => ({
  usuario: req.user,
  asesorId: b?.asesorId,
  solicitudId: b?.solicitudId,
  motivoAutorizacion: b?.motivoAutorizacion,
  clienteId: String(b?.clienteId ?? ""),
  paqueteIds: b?.paqueteIds,
  cargos: b?.cargos,
  totalRevisado: b?.totalRevisado,
  lineas: b?.lineas,
  descuentoPorcentaje: b?.descuentoPorcentaje,
  fechaVencimiento: b?.fechaVencimiento,
  perfilId: b?.perfilId ? String(b.perfilId) : undefined,
  consumidorFinal: Boolean(b?.consumidorFinal),
  notificar: b?.notificar !== false,
});

/** Totales del servidor y validación del cliente antes de emitir la factura libre. */
export async function previewFacturaLibre(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const r = await previewLibre(entrada(req));
    if (!r.exito) return void res.status(400).json({ error: r.error, requiereAutorizacion: "requiereAutorizacion" in r && r.requiereAutorizacion });
    res.status(200).json(r);
  } catch (err) {
    next(err);
  }
}

export async function emitirFacturaLibre(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const r = await facturarLibre(entrada(req));
    if (!r.exito) {
      const faltantes = "faltantes" in r ? r.faltantes : undefined;
      const status = faltantes ? 422 : /Contifico/.test(r.error) ? 502 : 400;
      return void res.status(status).json({ error: r.error, requiereAutorizacion: "requiereAutorizacion" in r && r.requiereAutorizacion, faltantes, consumidorFinalPosible: "consumidorFinalPosible" in r ? r.consumidorFinalPosible : undefined });
    }
    res.status(201).json({ message: "Factura generada", facturaId: r.factura.facturaId, factura: r.factura });
  } catch (err) {
    next(err);
  }
}

export async function enviarEmailFactura(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const r = await enviarFacturaPorEmail(String(req.params.facturaId), req.body?.para ? String(req.body.para) : undefined);
    if (!r.exito) return void res.status(r.status).json({ error: r.error, requiereAutorizacion: "requiereAutorizacion" in r && r.requiereAutorizacion });
    res.status(200).json({ message: `Factura enviada a ${r.para}`, para: r.para });
  } catch (err) {
    next(err);
  }
}

/** Quien ya hizo a mano en Contifico lo que la API no permite, lo marca resuelto. */
export async function resolverPendienteContifico(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = String(req.params.facturaId);
    if (!mongoose.isValidObjectId(id)) return void res.status(400).json({ error: "Factura inválida" });
    const f = await models.facturas.findByIdAndUpdate(id, { $set: { contificoPendiente: "" } }, { new: true }).lean();
    if (!f) return void res.status(404).json({ error: "Factura no encontrada" });
    res.status(200).json({ message: "Marcado como resuelto" });
  } catch (err) {
    next(err);
  }
}
