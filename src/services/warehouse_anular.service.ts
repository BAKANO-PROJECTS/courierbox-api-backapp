import mongoose from "mongoose";
import { models } from "../models/index";
import type { EstadoPaquete } from "../models/paquete.model";

/**
 * Anular y reactivar un warehouse, como el botón «Anular» del listado de
 * Tracking Premium. Anulado sale de «Por facturar» y del counter (que buscan
 * por estado), y se puede reactivar volviendo al estado que tenía.
 */

const error = (status: number, message: string) => Object.assign(new Error(message), { status });

type Actual = {
  _id: mongoose.Types.ObjectId;
  wr: string;
  estado: EstadoPaquete;
  facturaId: { numeroFactura?: string; estado?: string } | null;
  masterClienteId: mongoose.Types.ObjectId | null;
  anulacion?: { estadoPrevio: EstadoPaquete } | null;
};

async function buscar(id: string): Promise<Actual> {
  if (!mongoose.isValidObjectId(id)) throw error(404, "Warehouse no encontrado");
  const p = await models.paquetes
    .findById(id)
    .select("wr estado facturaId masterClienteId anulacion")
    .populate("facturaId", "numeroFactura estado")
    .lean<Actual>();
  if (!p) throw error(404, "Warehouse no encontrado");
  return p;
}

/** Por qué no se puede anular, o null si se puede. Separado para probarlo sin base. */
export function motivoParaNoAnular(p: Pick<Actual, "estado" | "facturaId">): string | null {
  if (p.estado === "anulado") return "Ya está anulado";
  if (p.estado === "despachado") return "Ya se entregó: no se puede anular";
  if (p.facturaId && p.facturaId.estado !== "anulada") {
    const n = p.facturaId.numeroFactura ? ` ${p.facturaId.numeroFactura}` : "";
    return `Tiene la factura${n}: anula la factura primero`;
  }
  return null;
}

export async function anularWarehouse(id: string, motivoRaw: unknown, userId: string) {
  const p = await buscar(id);
  const motivo = typeof motivoRaw === "string" ? motivoRaw.trim().slice(0, 300) : "";
  if (motivo.length < 3) throw error(400, "Escribe el motivo de la anulación");
  const impide = motivoParaNoAnular(p);
  if (impide) throw error(409, impide);
  const anulacion = {
    fecha: new Date(),
    usuarioId: mongoose.isValidObjectId(userId) ? new mongoose.Types.ObjectId(userId) : null,
    motivo,
    estadoPrevio: p.estado,
  };
  await models.paquetes.updateOne({ _id: p._id, estado: p.estado }, { $set: { estado: "anulado", anulacion } });
  return { ok: true, wr: p.wr };
}

/** El estado al reactivar: el que tenía, o el que le toca según tenga dueño (anulaciones viejas sin registro). */
export function estadoAlReactivar(p: Pick<Actual, "anulacion" | "masterClienteId">): EstadoPaquete {
  const previo = p.anulacion?.estadoPrevio;
  if (previo && !["anulado", "facturado", "pagado", "despachado"].includes(previo)) return previo;
  return p.masterClienteId ? "validado" : "pendiente_validacion";
}

export async function reactivarWarehouse(id: string) {
  const p = await buscar(id);
  if (p.estado !== "anulado") throw error(409, "Este warehouse no está anulado");
  const estado = estadoAlReactivar(p);
  await models.paquetes.updateOne({ _id: p._id, estado: "anulado" }, { $set: { estado }, $unset: { anulacion: 1 } });
  return { ok: true, wr: p.wr, estado };
}
