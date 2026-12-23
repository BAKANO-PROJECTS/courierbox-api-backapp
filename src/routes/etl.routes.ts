import { getRecepciones, putCostoRecepcion } from "../controllers/recepciones.controller";
import { Router } from "express";
import multer from "multer";
import {
  uploadExcel,
  getPendientes,
  getPendientesHomologacion,
  postHomologar,
  buscarClientesMaster,
  postRecalcularNombres,
  postIngresoCarga,
  postIngresoManual,
} from "../controllers/etl.controller";
import { requireAuth, requireRole } from "../middleware/auth.middleware";

const upload = multer({ storage: multer.memoryStorage() });

export const etlRouter = Router();

etlRouter.use(requireAuth);
const ingreso = requireRole(["admin", "gerencia", "superadmin", "bodega"]);
etlRouter.post("/ingreso-carga", ingreso, upload.single("file"), postIngresoCarga);
etlRouter.post("/ingreso-carga/manual", ingreso, postIngresoManual);
etlRouter.get("/clientes-master", ingreso, buscarClientesMaster);

etlRouter.use(requireRole(["admin", "gerencia", "superadmin"]));
etlRouter.get("/recepciones", getRecepciones);
etlRouter.put("/recepciones/costo", putCostoRecepcion);
etlRouter.post("/upload", upload.single("file"), uploadExcel);
etlRouter.get("/pendientes", getPendientes);
etlRouter.get("/homologacion", getPendientesHomologacion);
etlRouter.post("/homologar", postHomologar);
etlRouter.post("/recalcular-nombres", postRecalcularNombres);
