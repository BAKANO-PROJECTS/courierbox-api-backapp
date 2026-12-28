import { models } from "../models/index.js";
import { getCurrentAuthUser } from "../middleware/auth.middleware.js";
import { calculateFee } from "./fee.service.js";
import { baseVenta, saldoGestion } from "./gestion_saldo.js";
import type { CreateGestionCompraInput, UpdateGestionCompraInput } from "./gestion_tipos.js";
import { sendNotificacionCliente } from "./gestion_entrega.js";

export { saldoGestion };

export * from "./gestion_tipos.js";
export * from "./gestion_consultas.js";
export * from "./gestion_entrega.js";
export * from "./gestion_pagos.js";
const ADMIN_ROLES = ["admin", "superadmin", "gerencia"];

const round2 = (n: number) => Math.round(n * 100) / 100;
async function resolveAuthIdentity(input: CreateGestionCompraInput) {
  const authUser = getCurrentAuthUser() as {
    userId?: string;
    id?: string;
    _id?: string;
    email?: string;
    name?: string;
    fullName?: string;
  } | undefined;

  const directUserId = String(input.createdByUserId ?? authUser?.userId ?? authUser?.id ?? authUser?._id ?? "").trim();
  const directUserName = String(input.createdByUserName ?? authUser?.name ?? authUser?.fullName ?? authUser?.email ?? "").trim();

  if (!directUserId && !directUserName) return null;

  if (directUserId) {
    const user = await models.users.findById(directUserId).select("name email").lean();
    return {
      userId: String(user?._id ?? directUserId),
      userName: String(user?.name || user?.email || directUserName || "Usuario"),
    };
  }

  if (directUserName) {
    const user = await models.users.findOne({ email: directUserName.toLowerCase() }).select("_id name email").lean();
    if (user) {
      return {
        userId: String(user._id),
        userName: String(user.name || user.email || directUserName),
      };
    }
  }

  return null;
}

export async function createGestionCompra(input: CreateGestionCompraInput) {
  const auth = await resolveAuthIdentity(input);
  if (!auth) {
    throw new Error("Unauthorized: missing creator user");
  }

  const asesorId = String(input.asesorId ?? auth.userId ?? "").trim();
  if (!asesorId) {
    throw new Error("Unauthorized: missing asesor user");
  }

  const gestion = await models.gestionesCompra.create({
    asesorId,
    contactoId: input.contactoId,
    tipoServicio: input.tipoServicio ?? "compra_total",
    prioridad: input.prioridad ?? "normal",
    fechaLimiteCompra: input.fechaLimiteCompra ? new Date(input.fechaLimiteCompra) : undefined,
    productos: input.productos ?? [],
    valorTotal: input.valorTotal,
    cobrarValorTotal: true,
    valorReserva: input.valorReserva,
    reservaConfirmada: input.reservaConfirmada === true && input.valorReserva > 0,
    valorPagado: 0,
    cuentaBancariaId: input.cuentaBancariaId,
    costoVenta: input.costoVenta,
    valorComision: input.valorComision,
    feeConfigId: input.feeConfigId,
    paginaCompra: input.paginaCompra,
    fechaEntregaTentativa: new Date(input.fechaEntregaTentativa),
    imagenCompraUrl: input.imagenCompraUrl,
    fotosRelacionadas: input.fotosRelacionadas?.map((photo) => ({
      url: photo.url,
      title: photo.title,
      createdAt: photo.createdAt ? new Date(photo.createdAt) : new Date(),
    })) ?? (input.imagenCompraUrl ? [{ url: input.imagenCompraUrl, title: "Imagen principal", createdAt: new Date() }] : []),
    stage: input.stage ?? "solicitada",
    estadoPago: "pendiente",
    estadoCompra: "pendiente",
    estadoBodega: "pendiente",
    estadoEntrega: "sin_envio",
    notas: input.notas,
    estado: input.estado ?? "activa",
    auditLog: [
      {
        timestamp: new Date(),
        action: "creado",
        userId: auth.userId,
        userName: auth.userName,
        notes: "Gestión de compra creada",
      },
    ],
  });

  try {
    await sendNotificacionCliente(String(gestion._id));
  } catch (err) {
    console.error("[gestion_compra] notification persistence error:", err);
  }

  return gestion;
}

export async function updateGestion(
  id: string,
  role: string,
  input: UpdateGestionCompraInput,
  userId: string,
  userName: string
) {
  const isAdmin = ADMIN_ROLES.includes(role);

  const allowed: Record<string, any> = {
    paginaCompra: input.paginaCompra,
    fechaEntregaTentativa: input.fechaEntregaTentativa
      ? new Date(input.fechaEntregaTentativa)
      : undefined,
    imagenCompraUrl: input.imagenCompraUrl,
    fotosRelacionadas: input.fotosRelacionadas,
    notas: input.notas,
  };

  if (isAdmin) {
    if (input.valorTotal !== undefined) allowed.valorTotal = input.valorTotal;
    if (input.valorReserva !== undefined) allowed.valorReserva = input.valorReserva;
    if (input.cuentaBancariaId !== undefined) allowed.cuentaBancariaId = input.cuentaBancariaId;
    if (input.costoVenta !== undefined) allowed.costoVenta = input.costoVenta;
    if (input.valorComision !== undefined) allowed.valorComision = input.valorComision;
    if (input.stage !== undefined) allowed.stage = input.stage;
    if (input.estado !== undefined) allowed.estado = input.estado;
  }

  const existing = await models.gestionesCompra.findById(id).select("tipoServicio valorTotal cobrarValorTotal costoVenta valorReserva valorPagado").lean();
  if (!existing) return null;
  const resultingTotal = baseVenta({ ...existing, ...allowed });
  const resultingReservation = Number(allowed.valorReserva ?? existing.valorReserva);
  if (resultingReservation < 0 || round2(resultingReservation + Number(existing.valorPagado || 0)) > resultingTotal && [allowed.valorReserva, allowed.costoVenta, allowed.valorTotal].some(v => v !== undefined)) {
    throw new Error(`Revisa la reserva y los abonos. El importe a cobrar es $${resultingTotal.toFixed(2)}`);
  }

  // Remove undefined fields
  const update: Record<string, any> = {};
  for (const [k, v] of Object.entries(allowed)) {
    if (v !== undefined) update[k] = v;
  }

  const auditEntry = {
    timestamp: new Date(),
    action: "actualizado",
    userId,
    userName,
    notes: `Campos actualizados: ${Object.keys(update).join(", ")}`,
  };

  return models.gestionesCompra
    .findByIdAndUpdate(
      id,
      { $set: update, $push: { auditLog: auditEntry } },
      { new: true, runValidators: true }
    )
    .populate("contactoId", "nombre email telefono")
    .populate("asesorId", "name email")
    .populate("cuentaBancariaId", "banco numeroCuenta titular")
    .lean();
}

/**
 * Sugerencia de comisión para el wizard.
 *
 * Devolvía 0 tanto cuando la regla decía 0 como cuando no había regla o la
 * consulta fallaba, y el wizard guardaba ese 0 sin avisar: de ahí las gestiones
 * que quedaban con comisión en cero. `calculada` separa los dos casos para que
 * la pantalla pida el valor a mano en vez de inventar un cero.
 */
export async function calcularComisionPreview(
  valorTotal: number,
  feeConfigId?: string
): Promise<{ valorComision: number; feeConfigNombre: string; calculada: boolean; motivo?: string }> {
  try {
    const result = await calculateFee({
      productValue: valorTotal,
      shippingValue: 0,
      configId: feeConfigId,
    });

    if (result.ruleType === "none") {
      return {
        valorComision: 0,
        feeConfigNombre: result.configName ?? "Sin configurar",
        calculada: false,
        motivo: "El administrador aún no configura una regla de comisión.",
      };
    }

    return {
      valorComision: result.feeAmount,
      feeConfigNombre: result.configName ?? "Regla por defecto",
      calculada: true,
    };
  } catch {
    return {
      valorComision: 0,
      feeConfigNombre: "Sin regla",
      calculada: false,
      motivo: "No se pudo calcular la comisión sugerida.",
    };
  }
}
