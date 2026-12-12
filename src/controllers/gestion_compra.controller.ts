import * as GestionCompraService from "../services/gestion_compra.service.js";
import type { Request, Response, NextFunction } from "express";
import { baseVenta } from "../services/gestion_saldo.js";
import { models } from "../models/index.js";
import { getObjectIdString, ADMIN_ROLES, withoutFinancials, resolveUserIdentity, getRole } from "./gestion_permisos.js";

export * from "./gestion_reportes.js";
export * from "./gestion_acciones.js";
export * from "./gestion_publica.js";
export async function listGestiones(req: Request, res: Response, next: NextFunction) {
  try {
    const role = getRole(req.user);
    const auth = await resolveUserIdentity(req.user);
    if (!auth || !role) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const page = parseInt(String(req.query.page ?? "1"));
    const limit = parseInt(String(req.query.limit ?? "20"));
    const estado = req.query.estado ? String(req.query.estado) : undefined;
    const asesorId = req.query.asesorId ? String(req.query.asesorId) : undefined;
    const mes = req.query.mes ? parseInt(String(req.query.mes)) : undefined;
    const año = req.query.año ? parseInt(String(req.query.año)) : undefined;
    const q = req.query.q ? String(req.query.q) : undefined;

    const result = await GestionCompraService.listGestiones(role, auth.userId, {
      page,
      limit,
      estado,
      asesorId: ADMIN_ROLES.includes(role) ? asesorId : undefined,
      mes,
      año,
      q,
    });

    res.json(role === "bodega"
      ? { ...result, gestiones: result.gestiones.map(withoutFinancials) }
      : result);
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/gestiones-compra/export/excel
export async function createGestion(req: Request, res: Response, next: NextFunction) {
  try {
    const role = getRole(req.user);
    const auth = await resolveUserIdentity(req.user);
    if (!auth || !role) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const body = req.body;
    const valorTotal = Number(body.valorTotal);
    const valorReserva = Number(body.valorReserva ?? 0);
    const costoVenta = ADMIN_ROLES.includes(role) ? Number(body.costoVenta ?? 0) : 0;
    if (!Number.isFinite(costoVenta) || costoVenta < 0 || valorReserva > baseVenta({ costoVenta, valorTotal, tipoServicio: body.serviceType ?? body.tipoServicio })) {
      return res.status(400).json({ error: "Verifica el costo de venta y la reserva" });
    }
    if (!Number.isFinite(valorTotal) || valorTotal < 0 || !Number.isFinite(valorReserva) || valorReserva < 0) {
      res.status(400).json({ error: "La reserva debe estar entre cero y el valor total" });
      return;
    }

    // If asesor, force asesorId to self
    const asesorId = ADMIN_ROLES.includes(role)
      ? (body.asesorId ?? auth.userId)
      : auth.userId;

    if (!asesorId || !auth.userId || !auth.userName) {
      res.status(401).json({ error: "Unauthorized: missing user identity" });
      return;
    }

    // La comisión nunca puede quedar en cero por descarte. Antes pasaba por dos
    // lados: `?? 0` convertía el campo vacío de un admin en cero, y para un
    // asesor el preview pisaba lo que había escrito — devolviendo cero cuando no
    // había ninguna regla configurada. La regla sigue mandando cuando existe;
    // cuando no existe, vale lo que se escribió en el wizard, y si no hay ni lo
    // uno ni lo otro se rechaza en vez de guardar un cero que nadie eligió.
    const comisionEnviada = body.valorComision;
    const hayComisionEnviada = comisionEnviada !== undefined && comisionEnviada !== null && comisionEnviada !== "";

    let calculatedFee: number;
    if (ADMIN_ROLES.includes(role)) {
      if (!hayComisionEnviada) {
        res.status(400).json({ error: "valorComision es requerido (puede ser 0)" });
        return;
      }
      calculatedFee = Number(comisionEnviada);
    } else {
      const preview = await GestionCompraService.calcularComisionPreview(valorTotal, body.feeConfigId);
      if (preview.calculada) {
        calculatedFee = preview.valorComision;
      } else if (hayComisionEnviada) {
        calculatedFee = Number(comisionEnviada);
      } else {
        res.status(400).json({ error: "valorComision es requerido: no hay una regla de comisión configurada" });
        return;
      }
    }

    if (!Number.isFinite(calculatedFee) || calculatedFee < 0) {
      res.status(400).json({ error: "valorComision inválido" });
      return;
    }

    const gestion = await GestionCompraService.createGestionCompra({
      asesorId,
      contactoId: body.contactoId,
      valorTotal,
      valorReserva,
      reservaConfirmada: ADMIN_ROLES.includes(role) && body.reservaConfirmada === true,
      cuentaBancariaId: body.cuentaBancariaId,
      costoVenta,
      valorComision: calculatedFee,
      feeConfigId: body.feeConfigId,
      paginaCompra: body.paginaCompra,
      fechaEntregaTentativa: body.fechaEntregaTentativa,
      imagenCompraUrl: body.imagenCompraUrl,
      notas: body.notas,
      tipoServicio: body.serviceType ?? body.tipoServicio,
      prioridad: body.prioridad,
      fechaLimiteCompra: body.fechaLimiteCompra,
      productos: body.productos,
      createdByUserId: auth.userId,
      createdByUserName: auth.userName,
    });

    res.status(201).json({ gestion });
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/gestiones-compra/stats/mensual
export async function getStatsMensuales(req: Request, res: Response, next: NextFunction) {
  try {
    const role = getRole(req.user);
    const auth = await resolveUserIdentity(req.user);
    if (!auth || !role) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const now = new Date();
    const año = parseInt(String(req.query.año ?? now.getFullYear()));
    const mes = req.query.mes ? parseInt(String(req.query.mes)) : undefined;
    const asesorId = req.query.asesorId ? String(req.query.asesorId) : undefined;
    const q = req.query.q ? String(req.query.q) : undefined;

    const targetAsesorId = ADMIN_ROLES.includes(role) ? (asesorId || undefined) : auth.userId;

    const stats = await GestionCompraService.getEstadisticasMensuales(
      año,
      mes,
      targetAsesorId,
      q
    );

    res.json(stats);
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/gestiones-compra/view/:token (public — no auth)
export async function getGestion(req: Request, res: Response, next: NextFunction) {
  try {
    const role = getRole(req.user);
    const auth = await resolveUserIdentity(req.user);
    if (!auth || !role) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const gestion = await GestionCompraService.getGestionById(String(req.params.id));
    if (!gestion) return res.status(404).json({ error: "Gestión no encontrada" });

    // Bodega can inspect operational data; advisors can only inspect their own records.
    if (role !== "bodega" && !ADMIN_ROLES.includes(role) && getObjectIdString(gestion.asesorId) !== auth.userId) {
      return res.status(403).json({ error: "Sin acceso a esta gestión" });
    }
    const envio = await models.enviosDomicilio.findOne({ gestionCompraId: gestion._id })
      .select("modo estado guiaUrl fotoEntregaUrl firmaUrl entregadoEn recibidoPorNombre recibidoPorApellido recibidoPorCedula bitacora")
      .lean();
    const operationIds = [gestion._id, ...(envio?._id ? [envio._id] : [])];
    const notificaciones = await models.notificaciones.find({ operacionId: { $in: operationIds } })
      .select("evento destinatario estado intentos providerId ultimoError enviadaEn createdAt")
      .sort({ createdAt: -1 })
      .lean();
    const normalizedEnvio = envio ? {
      ...envio,
      recibidoPor: [envio.recibidoPorNombre, envio.recibidoPorApellido].filter(Boolean).join(" "),
    } : null;
    const detail = { ...gestion, envio: normalizedEnvio, notificaciones };
    res.json({ gestion: role === "bodega" ? withoutFinancials(detail) : detail });
  } catch (err) {
    next(err);
  }
}

// PATCH /api/v1/gestiones-compra/:id
