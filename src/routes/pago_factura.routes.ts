import { Router } from "express";
import multer from "multer";
import { requireAuth, requireRole } from "../middleware/auth.middleware";
import { getPago, listarPagos, porPagar, postCerrar, postEmailPago, postPago, postVerificar, postVerificarVarios } from "../controllers/pago_factura.controller";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

export const pagosFacturaRouter = Router();
const finanzas = requireRole(["admin", "gerencia", "superadmin"]);
// El counter (bodega) cobra en ventanilla: registra pagos, pero no los verifica.
const counter = requireRole(["admin", "gerencia", "superadmin", "bodega"]);

pagosFacturaRouter.use(requireAuth);
pagosFacturaRouter.get("/", finanzas, listarPagos);
pagosFacturaRouter.get("/por-pagar", counter, porPagar);
pagosFacturaRouter.post("/", counter, upload.single("comprobante"), postPago);
pagosFacturaRouter.post("/verificar", finanzas, postVerificarVarios);
// Comprobante: el counter lo imprime o lo manda por email justo después de cobrar.
pagosFacturaRouter.get("/:id", counter, getPago);
pagosFacturaRouter.post("/:id/email", counter, postEmailPago);
pagosFacturaRouter.post("/:id/verificar", finanzas, postVerificar);
pagosFacturaRouter.post("/:id/devolver", finanzas, postCerrar("devolver"));
pagosFacturaRouter.post("/:id/anular", finanzas, postCerrar("anular"));
