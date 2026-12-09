import { Router } from "express";
import multer from "multer";
import { requireAuth, requireRole } from "../middleware/auth.middleware";
import { getPaquetes, getPaquete, getEtiquetas } from "../controllers/paquetes.controller";
import { buscarClientesMaster } from "../controllers/etl.controller";
import {
  deletePlantilla,
  getAgentes,
  getGastosWarehouse,
  getPlantillas,
  patchPlantilla,
  postPlantilla,
  getWarehouse,
  patchWarehouse,
  postClienteRapido,
  postImagenWarehouse,
  postWarehouse,
  postAnularWarehouse,
  postReactivarWarehouse,
} from "../controllers/warehouse.controller";

export const paquetesRouter = Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// La bodega ingresa la carga e imprime las etiquetas; el counter busca cajas.
paquetesRouter.use(requireAuth, requireRole(["admin", "gerencia", "superadmin", "bodega"]));
paquetesRouter.get("/", getPaquetes);
paquetesRouter.post("/etiquetas", getEtiquetas);

// Nuevo warehouse (reemplaza "Crear Warehouse" de Tracking Premium).
paquetesRouter.get("/warehouse/clientes", buscarClientesMaster);
paquetesRouter.post("/warehouse/clientes", postClienteRapido);
paquetesRouter.get("/warehouse/agentes", getAgentes);
paquetesRouter.post("/warehouse/imagen", upload.single("imagen"), postImagenWarehouse);
// Paquetes predeterminados: medidas que se repiten, para llenar una pieza de un toque.
paquetesRouter.get("/warehouse/plantillas", getPlantillas);
paquetesRouter.post("/warehouse/plantillas", postPlantilla);
paquetesRouter.patch("/warehouse/plantillas/:id", patchPlantilla);
paquetesRouter.delete("/warehouse/plantillas/:id", deletePlantilla);
paquetesRouter.post("/warehouse", postWarehouse);
paquetesRouter.get("/warehouse/:id", getWarehouse);
paquetesRouter.patch("/warehouse/:id", patchWarehouse);
paquetesRouter.get("/warehouse/:id/gastos", getGastosWarehouse);
// Anular saca la caja de facturación y del counter; bodega no anula, sólo administración.
paquetesRouter.post("/warehouse/:id/anular", requireRole(["admin", "gerencia", "superadmin"]), postAnularWarehouse);
paquetesRouter.post("/warehouse/:id/reactivar", requireRole(["admin", "gerencia", "superadmin"]), postReactivarWarehouse);

paquetesRouter.get("/:id", getPaquete);
