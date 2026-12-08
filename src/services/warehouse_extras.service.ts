import mongoose from "mongoose";
import { models } from "../models/index";
import { postFinancialMovement } from "./financial-movement.service";
import { resolveProveedor } from "./proveedor-normalize";
import { gastoWarehouseSchema, plantillaSchema, validar, type GastoWarehouseInput } from "./warehouse.calculos";
import { todayAsCalendarDate } from "../utils/calendar-date";

/**
 * Lo que acompaña al warehouse en Tracking Premium: los paquetes predeterminados
 * (plantillas de medidas) y los gastos que se le cargan a una caja. Los gastos
 * no tienen modelo propio: van al Centro de costos con `paqueteId`.
 */

const error = (status: number, message: string) => Object.assign(new Error(message), { status });
const idValido = (id: string, mensaje: string) => {
  if (!mongoose.isValidObjectId(id)) throw error(404, mensaje);
};

// ── Plantillas ────────────────────────────────────────────────────────────────

export const listarPlantillas = () => models.plantillasPaquete.find().sort({ nombre: 1 }).lean();

const nombreRepetido = (err: any) => {
  if (err?.code === 11000) throw error(409, "Ya existe una plantilla con ese nombre");
  throw err;
};

export async function crearPlantilla(raw: unknown) {
  const d = validar(plantillaSchema, raw);
  return (await models.plantillasPaquete.create(d).catch(nombreRepetido)).toObject();
}

export async function editarPlantilla(id: string, raw: unknown) {
  idValido(id, "Plantilla no encontrada");
  const d = validar(plantillaSchema, raw);
  const p = await models.plantillasPaquete.findByIdAndUpdate(id, { $set: d }, { new: true, runValidators: true }).lean().catch(nombreRepetido);
  if (!p) throw error(404, "Plantilla no encontrada");
  return p;
}

export async function borrarPlantilla(id: string) {
  idValido(id, "Plantilla no encontrada");
  const p = await models.plantillasPaquete.findByIdAndDelete(id).lean();
  if (!p) throw error(404, "Plantilla no encontrada");
}

// ── Gastos del warehouse ──────────────────────────────────────────────────────

export function listarGastos(paqueteId: string) {
  idValido(paqueteId, "Warehouse no encontrado");
  return models.gastos
    .find({ paqueteId })
    .select("proveedor categoria descripcion monto valorTotal fecha creadoPor createdAt")
    .populate("creadoPor", "name")
    .sort({ createdAt: 1 })
    .lean();
}

/**
 * Cada gasto entra al Centro de costos igual que uno cargado a mano: tipo
 * operacional, proveedor del catálogo y su egreso en el libro financiero. Si el
 * egreso falla se borra el gasto, como hace `createGasto`.
 */
export async function registrarGastos(paquete: { _id: mongoose.Types.ObjectId; wr: string }, gastos: GastoWarehouseInput[], userId: string) {
  const creados: string[] = [];
  for (const raw of gastos) {
    const g = validar(gastoWarehouseSchema, raw);
    const proveedor = await resolveProveedor(g.proveedor);
    const gasto = await models.gastos.create({
      tipo: "operacional",
      categoria: g.categoria,
      monto: g.monto,
      valorTotal: g.monto,
      descripcion: g.descripcion,
      fecha: todayAsCalendarDate(),
      proveedor: proveedor?.nombre || g.proveedor,
      proveedorId: proveedor?._id,
      referencia: `Warehouse ${paquete.wr}`,
      paqueteId: paquete._id,
      creadoPor: userId,
      updatedBy: userId,
    });
    try {
      await postFinancialMovement({
        direccion: "egreso",
        base: "devengado",
        origen: "gasto",
        origenId: String(gasto._id),
        concepto: "gasto_operativo",
        categoria: g.categoria,
        monto: g.monto,
        estado: "confirmado",
        fechaOperacion: gasto.fecha,
        proveedorId: gasto.proveedorId,
        creadoPor: userId,
        metadata: { tipo: "operacional", paqueteId: String(paquete._id), wr: paquete.wr },
      });
    } catch (err) {
      await models.gastos.findByIdAndDelete(gasto._id);
      throw err;
    }
    creados.push(String(gasto._id));
  }
  return creados;
}
