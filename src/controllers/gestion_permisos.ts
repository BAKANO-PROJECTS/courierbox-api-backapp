import { models } from "../models/index.js";

export function getObjectIdString(value: unknown) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) {
    const maybeId = (value as { _id?: unknown; id?: unknown })._id ?? (value as { _id?: unknown; id?: unknown }).id;
    return String(maybeId ?? "");
  }
  return String(value);
}

export const ADMIN_ROLES = ["admin", "superadmin", "gerencia"];

export function withoutFinancials(gestion: any) {
  const {
    valorTotal, valorReserva, valorPagado, abonos, costoVenta, valorComision, cuentaBancariaId,
    feeConfigId, comprobantePagoUrl, pagoConfirmadoPor, ...safe
  } = gestion;
  return {
    ...safe,
    productos: Array.isArray(safe.productos)
      ? safe.productos.map(({ valorUnitario, valorEnvio, ...producto }: any) => producto)
      : safe.productos,
  };
}

export async function resolveUserIdentity(user: any) {
  const userId = String(user?.userId ?? user?.id ?? user?._id ?? "").trim();
  const email = String(user?.email ?? "").trim().toLowerCase();
  const directName = String(user?.name ?? user?.fullName ?? "").trim();

  if (userId) {
    const dbUser = await models.users.findById(userId).select("name email").lean();
    if (dbUser) {
      return {
        userId: String(dbUser._id),
        userName: String(dbUser.name || dbUser.email || directName || email || "Usuario"),
      };
    }

    return {
      userId,
      userName: directName || email || "Usuario",
    };
  }

  if (email) {
    const dbUser = await models.users.findOne({ email }).select("name email").lean();
    if (dbUser) {
      return {
        userId: String(dbUser._id),
        userName: String(dbUser.name || dbUser.email || "Usuario"),
      };
    }
  }

  return null;
}

export function getRole(user: any) {
  return String(user?.role ?? "").trim();
}

// GET /api/v1/gestiones-compra
