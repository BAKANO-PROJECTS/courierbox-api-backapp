import { Router } from "express";
import multer from "multer";
import { requireAuth, requireRole } from "../middleware/auth.middleware";
import {
  createInventario,
  createVenta,
  eliminarAbono,
  exportInventario,
  exportVentas,
  reiniciarInventario,
  vaciarInventario,
  getVenta,
  listInventario,
  listVentas,
  recordatoriosCobro,
  registrarAbono,
  buscarClientesVenta,
  crearClienteVenta,
  updateInventario,
  updateVenta,
} from "../controllers/ventas_producto.controller";

const router = Router();

router.use(requireAuth);
router.use(requireRole(["admin", "gerencia", "superadmin", "asesor"]));

/** Correcting a sale or its payments moves money, so it stays with admin. */
const adminOnly = requireRole(["admin", "gerencia", "superadmin"]);

// Inventory
router.get("/inventario", listInventario);
router.post("/inventario", createInventario);
router.patch("/inventario/:id", updateInventario);
router.get("/inventario/export", exportInventario);
// Reemplaza todo el stock con un Excel: solo admin.
const subirExcel = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
router.post("/inventario/reiniciar", adminOnly, subirExcel.single("archivo"), reiniciarInventario);
router.delete("/inventario", adminOnly, vaciarInventario);

// Sales — fixed segments first, so "/recordatorios" is not read as an id.
router.get("/", listVentas);
router.post("/", createVenta);
router.get("/export", exportVentas);
router.get("/recordatorios", recordatoriosCobro);
router.get("/clientes", buscarClientesVenta);
router.post("/clientes", crearClienteVenta);

router.get("/:id", getVenta);
router.patch("/:id", adminOnly, updateVenta);
router.post("/:id/abonos", adminOnly, registrarAbono);
router.delete("/:id/abonos/:abonoId", adminOnly, eliminarAbono);

export default router;
