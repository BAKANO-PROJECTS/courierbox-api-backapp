import { Router } from "express";
import { requireAuth, requireRole } from "../middleware/auth.middleware";
import { rateLimit } from "../middleware/rate-limit";
import {
  deleteAbonoMes,
  deleteObligacion,
  deleteRol,
  getEstadoResultados,
  getObligaciones,
  getRoles,
  postAbonoMes,
  postObligacion,
  postRolPublico,
  putObligacion,
  putEstadoResultados,
  putObligacionMes,
  putRolEstado,
} from "../controllers/pagos_gerencia.controller";
import { deleteJornada, getJornada, getJornadas, getPlantilla, postJornada, putJornada, putPlantilla } from "../controllers/gerencia.controller";

export const gerenciaRouter = Router();
// Control gerencial: solo la vista de Oscar (superadmin), ni siquiera administración.
const soloGerente = [requireAuth, requireRole(["superadmin"])];

gerenciaRouter.get("/plantilla", ...soloGerente, getPlantilla);
gerenciaRouter.put("/plantilla", ...soloGerente, putPlantilla);
gerenciaRouter.get("/jornadas", ...soloGerente, getJornadas);
gerenciaRouter.get("/jornadas/:id", ...soloGerente, getJornada);
gerenciaRouter.post("/jornadas", ...soloGerente, postJornada);
gerenciaRouter.put("/jornadas/:id", ...soloGerente, putJornada);
gerenciaRouter.delete("/jornadas/:id", ...soloGerente, deleteJornada);

// Pagos mensuales/quincenales de Oscar, con su check por mes.
gerenciaRouter.get("/pagos", ...soloGerente, getObligaciones);
gerenciaRouter.post("/pagos", ...soloGerente, postObligacion);
gerenciaRouter.put("/pagos/:id", ...soloGerente, putObligacion);
gerenciaRouter.delete("/pagos/:id", ...soloGerente, deleteObligacion);
gerenciaRouter.put("/pagos/:id/meses/:mes", ...soloGerente, putObligacionMes);
gerenciaRouter.post("/pagos/:id/meses/:mes/abonos", ...soloGerente, postAbonoMes);
gerenciaRouter.delete("/pagos/:id/meses/:mes/abonos/:abonoId", ...soloGerente, deleteAbonoMes);

// Estado de resultados mensual (el que Oscar llenaba en Excel).
gerenciaRouter.get("/estado-resultados/:mes", ...soloGerente, getEstadoResultados);
gerenciaRouter.put("/estado-resultados/:mes", ...soloGerente, putEstadoResultados);

// Roles de pago: el colaborador lo llena desde un link público; Oscar los ve aquí.
gerenciaRouter.post("/roles-pago/publico", rateLimit, postRolPublico);
gerenciaRouter.get("/roles-pago", ...soloGerente, getRoles);
gerenciaRouter.put("/roles-pago/:id", ...soloGerente, putRolEstado);
gerenciaRouter.delete("/roles-pago/:id", ...soloGerente, deleteRol);
