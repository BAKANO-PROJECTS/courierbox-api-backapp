import { Types } from "mongoose";
import { models } from "../models/index.js";
import { SALDO_GESTION_EXPR, COBRADO_GESTION_EXPR } from "./gestion_saldo.js";

const ADMIN_ROLES = ["admin", "superadmin", "gerencia"];

const round2 = (n: number) => Math.round(n * 100) / 100;
const ALL_RECORDS_ROLES = [...ADMIN_ROLES, "bodega"];

/** Búsqueda libre por cliente (nombre, email, teléfono o cédula). Devuelve el filtro a mezclar en `contactoId`. */
export async function buildContactoSearchFilter(q?: string): Promise<Record<string, any>> {
  const term = (q ?? "").trim();
  if (!term) return {};
  const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const contactos = await models.contactos
    .find({ $or: [{ nombre: regex }, { email: regex }, { telefono: regex }, { cedula: regex }] })
    .select("_id")
    .lean();
  return { contactoId: { $in: contactos.map((c) => c._id) } };
}

export async function listGestiones(
  role: string,
  userId: string,
  opts: {
    page?: number;
    limit?: number;
    estado?: string;
    asesorId?: string;
    mes?: number;
    año?: number;
    q?: string;
  } = {}
) {
  const filter: Record<string, any> = { ...(await buildContactoSearchFilter(opts.q)) };

  // Role-based filtering
  if (!ALL_RECORDS_ROLES.includes(role)) {
    filter.asesorId = userId;
  } else if (opts.asesorId) {
    filter.asesorId = opts.asesorId;
  }

  if (opts.estado) filter.estado = opts.estado;

  // Date filter for monthly view
  if (opts.año !== undefined) {
    const start = opts.mes !== undefined ? new Date(opts.año, opts.mes - 1, 1) : new Date(opts.año, 0, 1);
    const end = opts.mes !== undefined ? new Date(opts.año, opts.mes, 1) : new Date(opts.año + 1, 0, 1);
    filter.createdAt = { $gte: start, $lt: end };
  }

  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(opts.limit ?? 20, 100);
  const skip = (page - 1) * limit;

  const [gestiones, total] = await Promise.all([
    models.gestionesCompra
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("contactoId", "nombre email telefono")
      .populate("asesorId", "name email")
      .populate("cuentaBancariaId", "banco numeroCuenta titular")
      .lean(),
    models.gestionesCompra.countDocuments(filter),
  ]);

  return { gestiones, total, page, limit, pages: Math.ceil(total / limit) };
}

export async function listAllGestionesForExport(
  role: string,
  userId: string,
  opts: {
    estado?: string;
    asesorId?: string;
    mes?: number;
    año?: number;
    q?: string;
  } = {}
) {
  const filter: Record<string, any> = { ...(await buildContactoSearchFilter(opts.q)) };

  if (!ALL_RECORDS_ROLES.includes(role)) {
    filter.asesorId = userId;
  } else if (opts.asesorId) {
    filter.asesorId = opts.asesorId;
  }

  if (opts.estado) filter.estado = opts.estado;

  if (opts.año !== undefined) {
    const start = opts.mes !== undefined ? new Date(opts.año, opts.mes - 1, 1) : new Date(opts.año, 0, 1);
    const end = opts.mes !== undefined ? new Date(opts.año, opts.mes, 1) : new Date(opts.año + 1, 0, 1);
    filter.createdAt = { $gte: start, $lt: end };
  }

  return models.gestionesCompra
    .find(filter)
    .sort({ createdAt: -1 })
    .populate("contactoId", "nombre email telefono")
    .populate("asesorId", "name email")
    .populate("cuentaBancariaId", "banco numeroCuenta titular")
    .lean();
}

export async function getGestionById(id: string) {
  return models.gestionesCompra
    .findById(id)
    .populate("contactoId", "nombre email telefono notas")
    .populate("asesorId", "name email")
    .populate("cuentaBancariaId", "banco numeroCuenta titular tipoCuenta")
    .populate("feeConfigId", "name ruleType fixedAmount percentage")
    .lean();
}

export async function getGestionByViewToken(token: string) {
  const gestion = await models.gestionesCompra
    .findOne({ viewToken: token })
    .populate("contactoId", "nombre email telefono")
    .populate("asesorId", "name email")
    .populate("cuentaBancariaId", "banco titular")
    .lean();
  if (!gestion) return null;
  if (gestion.viewTokenExpiresAt && new Date(gestion.viewTokenExpiresAt) <= new Date()) return null;
  if (!gestion.viewTokenExpiresAt) {
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await models.gestionesCompra.findByIdAndUpdate(gestion._id, { $set: { viewTokenExpiresAt: expiresAt } });
    gestion.viewTokenExpiresAt = expiresAt;
  }
  return gestion;
}

export async function getEstadisticasMensuales(
  año: number,
  mes?: number,
  asesorId?: string,
  q?: string
): Promise<{
  totalGestiones: number;
  sumaValorTotal: number;
  sumaComision: number;
  sumaCostoVenta: number;
  sumaMargenNeto: number;
  sumaValorPagado: number;
  sumaSaldoPendiente: number;
  ventasConfirmadas: number;
  comisionGanada: number;
  porEstado: Record<string, number>;
  porEstadoPago: Record<string, number>;
}> {
  const start = mes !== undefined ? new Date(año, mes - 1, 1) : new Date(año, 0, 1);
  const end = mes !== undefined ? new Date(año, mes, 1) : new Date(año + 1, 0, 1);

  // aggregate() no castea strings a ObjectId como lo hace find(); sin esto el
  // $match nunca coincide y los KPIs salen en 0 aunque el listado sí traiga filas.
  const asesorObjectId =
    asesorId && Types.ObjectId.isValid(asesorId) ? new Types.ObjectId(asesorId) : undefined;
  const asesorMatch = {
    ...(asesorObjectId ? { asesorId: asesorObjectId } : {}),
    ...(await buildContactoSearchFilter(q)),
  };

  const matchStage: Record<string, any> = {
    createdAt: { $gte: start, $lt: end },
    estado: { $ne: "cancelado" },
    ...asesorMatch,
  };

  const [stats, porEstado, porEstadoPago, confirmed] = await Promise.all([
    models.gestionesCompra.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: null,
          totalGestiones: { $sum: 1 },
          sumaValorTotal: { $sum: "$valorTotal" },
          sumaComision: { $sum: "$valorComision" },
          sumaCostoVenta: { $sum: "$costoVenta" },
          sumaValorPagado: { $sum: COBRADO_GESTION_EXPR },
          // What is still owed on purchase management, reserva already discounted.
          sumaSaldoPendiente: { $sum: SALDO_GESTION_EXPR },
          sumaMargenNeto: {
            $sum: {
              $subtract: [
                { $subtract: ["$valorTotal", "$valorComision"] },
                "$costoVenta",
              ],
            },
          },
        },
      },
    ]),
    models.gestionesCompra.aggregate([
      { $match: { createdAt: { $gte: start, $lt: end }, ...asesorMatch } },
      { $group: { _id: "$estado", count: { $sum: 1 } } },
    ]),
    models.gestionesCompra.aggregate([
      { $match: matchStage },
      { $group: { _id: "$estadoPago", count: { $sum: 1 } } },
    ]),
    models.gestionesCompra.aggregate([
      { $match: { pagoConfirmadoEn: { $gte: start, $lt: end }, estadoPago: "confirmado", ...asesorMatch } },
      { $group: { _id: null, ventasConfirmadas: { $sum: "$valorTotal" }, comisionGanada: { $sum: "$valorComision" } } },
    ]),
  ]);

  const estadoMap: Record<string, number> = {};
  for (const item of porEstado) {
    estadoMap[item._id] = item.count;
  }
  const pagoMap: Record<string, number> = {};
  for (const item of porEstadoPago) pagoMap[item._id || "pendiente"] = item.count;

  const result = stats[0] ?? {
    totalGestiones: 0,
    sumaValorTotal: 0,
    sumaComision: 0,
    sumaCostoVenta: 0,
    sumaValorPagado: 0,
    sumaSaldoPendiente: 0,
    sumaMargenNeto: 0,
  };

  return {
    totalGestiones: result.totalGestiones,
    sumaValorTotal: result.sumaValorTotal,
    sumaComision: result.sumaComision,
    sumaCostoVenta: result.sumaCostoVenta,
    sumaMargenNeto: result.sumaMargenNeto,
    // Money actually received, instalments included. This was aliased to
    // `ventasConfirmadas`, which counts only gestiones paid in full — with
    // partial payments that reports every deposit taken as nothing received.
    // `ventasConfirmadas` still carries the settled-sales figure on its own key.
    sumaValorPagado: Number(result.sumaValorPagado || 0),
    sumaSaldoPendiente: Math.round(Number(result.sumaSaldoPendiente || 0) * 100) / 100,
    ventasConfirmadas: Number(confirmed[0]?.ventasConfirmadas || 0),
    comisionGanada: Number(confirmed[0]?.comisionGanada || 0),
    porEstado: estadoMap,
    porEstadoPago: pagoMap,
  };
}
