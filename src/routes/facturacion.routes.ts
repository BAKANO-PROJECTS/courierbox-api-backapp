import { env } from "../config/env";
import { seguimientoSri } from "../services/facturacion_seguimiento";
import { obtenerEnlace, consultarTransferencia } from "../controllers/facturacion_pagos.controller";
import { listarTarifas, guardarTarifa } from "../controllers/tarifas_invoice";
import { Router } from "express";
import multer from "multer";
import { requireAuth, requireRole } from "../middleware/auth.middleware";
import {
  generarFactura,
  getFacturables,
  previewFactura,
  getFacturasPendientes,
  registrarPago,
  confirmarPago,
  getHistorialFacturas,
  validarFactura,
  completarCliente,
  sincronizarSri,
  diagnosticoContifico,
  getConfiguracionFacturacion,
  putConfiguracionFacturacion,
  getFacturaDetalle,
  getPerfilesCliente,
  postPerfilCliente,
  putPerfilCliente,
  deletePerfilCliente,
  anular,
} from "../controllers/facturacion.controller";
import { emitirFacturaLibre, enviarEmailFactura, previewFacturaLibre, resolverPendienteContifico } from "../controllers/facturacion_libre.controller";

const upload = multer({ storage: multer.memoryStorage() });

export const facturacionRouter = Router();
facturacionRouter.get("/cron/sri", async (req, res, next) => {
  if (!env.CRON_SECRET || req.headers.authorization !== `Bearer ${env.CRON_SECRET}`) {
    return res.sendStatus(401);
  }
  try { await seguimientoSri(); } catch (err) { return next(err); }
  return res.sendStatus(200);
});

const financeOnly = requireRole(["admin", "gerencia", "superadmin"]);
// Invoicing happens at the counter, which is staffed by the bodega role — the
// same role already trusted to release packages against a signature.
const counterAccess = requireRole(["admin", "gerencia", "superadmin", "bodega"]);

facturacionRouter.get("/tarifas-invoice", requireAuth, counterAccess, listarTarifas);
facturacionRouter.put("/tarifas-invoice", requireAuth, financeOnly, guardarTarifa);
facturacionRouter.get("/facturables", requireAuth, counterAccess, getFacturables);
facturacionRouter.post("/preview", requireAuth, counterAccess, previewFactura);
facturacionRouter.post("/validar", requireAuth, counterAccess, validarFactura);
facturacionRouter.get("/configuracion", requireAuth, counterAccess, getConfiguracionFacturacion);
facturacionRouter.put("/configuracion", requireAuth, financeOnly, putConfiguracionFacturacion);
facturacionRouter.get("/contifico/diagnostico", requireAuth, financeOnly, diagnosticoContifico);
facturacionRouter.patch("/cliente/:id", requireAuth, counterAccess, completarCliente);
facturacionRouter.get("/cliente/:id/perfiles", requireAuth, counterAccess, getPerfilesCliente);
facturacionRouter.post("/cliente/:id/perfiles", requireAuth, counterAccess, postPerfilCliente);
facturacionRouter.put("/cliente/:id/perfiles/:perfilId", requireAuth, counterAccess, putPerfilCliente);
facturacionRouter.delete("/cliente/:id/perfiles/:perfilId", requireAuth, counterAccess, deletePerfilCliente);
facturacionRouter.post("/:facturaId/sri", requireAuth, counterAccess, sincronizarSri);
facturacionRouter.get("/detalle/:facturaId", requireAuth, counterAccess, getFacturaDetalle);
facturacionRouter.post("/generar", requireAuth, counterAccess, generarFactura);
// Factura libre: cliente + warehouses y/o servicios, ítems, seguro, descuento y vencimiento.
facturacionRouter.post("/libre/preview", requireAuth, counterAccess, previewFacturaLibre);
facturacionRouter.post("/libre", requireAuth, counterAccess, emitirFacturaLibre);
facturacionRouter.post("/:facturaId/email", requireAuth, counterAccess, enviarEmailFactura);
facturacionRouter.post("/:facturaId/contifico-pendiente/resuelto", requireAuth, financeOnly, resolverPendienteContifico);
facturacionRouter.get("/pendientes/:casillero", getFacturasPendientes);
facturacionRouter.post("/:facturaId/enlace-transferencia", requireAuth, counterAccess, obtenerEnlace);
facturacionRouter.post("/transferencia", consultarTransferencia);
facturacionRouter.post("/pagar", upload.single("comprobante"), registrarPago);
facturacionRouter.post("/confirmar/:facturaId", requireAuth, financeOnly, confirmarPago);
// Anular deja las cajas otra vez por facturar: sólo quien administra las finanzas.
facturacionRouter.post("/:facturaId/anular", requireAuth, financeOnly, anular);
// El counter también necesita ver qué se facturó (número, estado SRI, PDF).
facturacionRouter.get("/historial", requireAuth, counterAccess, getHistorialFacturas);
