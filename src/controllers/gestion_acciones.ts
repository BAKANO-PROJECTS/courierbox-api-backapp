import type { Request, Response, NextFunction } from "express";
import * as GestionCompraService from "../services/gestion_compra.service.js";
import { uploadGestionCompraImagen } from "../services/upload.service.js";
import { getObjectIdString, ADMIN_ROLES, resolveUserIdentity, getRole } from "./gestion_permisos.js";

export async function updateGestion(req: Request, res: Response, next: NextFunction) {
  try {
    const role = getRole(req.user);
    const auth = await resolveUserIdentity(req.user);
    if (!auth || !role) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const existing = await GestionCompraService.getGestionById(String(req.params.id));
    if (!existing) return res.status(404).json({ error: "Gestión no encontrada" });

    if (!ADMIN_ROLES.includes(role) && getObjectIdString(existing.asesorId) !== auth.userId) {
      return res.status(403).json({ error: "Sin acceso" });
    }

    const updated = await GestionCompraService.updateGestion(
      String(req.params.id),
      role,
      req.body,
      auth.userId,
      auth.userName
    );

    res.json({ gestion: updated });
  } catch (err) {
    next(err);
  }
}

// POST /api/v1/gestiones-compra/:id/confirmar-reserva (admin only)
export async function confirmarReserva(req: Request, res: Response, next: NextFunction) {
  try {
    const auth = await resolveUserIdentity(req.user);
    if (!auth) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const gestion = await GestionCompraService.confirmarReserva(String(req.params.id), auth.userId, auth.userName);
    if (!gestion) return res.status(404).json({ error: "Gestión no encontrada" });
    res.json({ gestion });
  } catch (err) {
    next(err);
  }
}

export async function confirmarPago(req: Request, res: Response, next: NextFunction) {
  try {
    const auth = await resolveUserIdentity(req.user);
    if (!auth) return void res.status(401).json({ error: "Unauthorized" });
    const gestion = await GestionCompraService.confirmarPago(String(req.params.id), Number(req.body.monto), auth.userId, auth.userName);
    if (!gestion) return void res.status(404).json({ error: "Gestión no encontrada o pago ya confirmado" });
    res.json({ gestion });
  } catch (err) {
    next(err);
  }
}

/** POST /api/v1/gestiones-compra/:id/abonos */
export async function registrarAbono(req: Request, res: Response, next: NextFunction) {
  try {
    const auth = await resolveUserIdentity(req.user);
    if (!auth) return void res.status(401).json({ error: "Unauthorized" });

    const gestion = await GestionCompraService.registrarAbono(
      String(req.params.id),
      {
        monto: Number(req.body.monto),
        fecha: req.body.fecha,
        metodo: req.body.metodo,
        referencia: req.body.referencia,
        notas: req.body.notas,
      },
      auth.userId,
      auth.userName
    );
    if (!gestion) return void res.status(404).json({ error: "Gestión no encontrada" });
    res.json({ gestion });
  } catch (err) {
    // The balance rules are the operator's to fix, not a server fault: an abono
    // over the balance or on a settled gestión has to come back as a 400 with the
    // reason, or the screen can only say "algo salió mal".
    const message = err instanceof Error ? err.message : "";
    if (/abono|saldo|pagada|cancelada/i.test(message)) {
      return void res.status(400).json({ error: message });
    }
    next(err);
  }
}

export async function asignarComprador(req: Request, res: Response, next: NextFunction) {
  try {
    const auth = await resolveUserIdentity(req.user);
    if (!auth) return void res.status(401).json({ error: "Unauthorized" });
    const gestion = await GestionCompraService.asignarComprador(String(req.params.id), String(req.body.compradorId || ""), auth.userId, auth.userName);
    if (!gestion) return void res.status(404).json({ error: "Gestión no encontrada" });
    res.json({ gestion });
  } catch (err) {
    next(err);
  }
}

export async function marcarComprada(req: Request, res: Response, next: NextFunction) {
  try {
    const role = getRole(req.user);
    const auth = await resolveUserIdentity(req.user);
    if (!auth || !role) return void res.status(401).json({ error: "Unauthorized" });
    const existing = await GestionCompraService.getGestionById(String(req.params.id));
    if (!existing) return void res.status(404).json({ error: "Gestión no encontrada" });
    const isOwner = getObjectIdString(existing.asesorId) === auth.userId;
    const isAssignedBuyer = getObjectIdString(existing.compradorAsignadoId) === auth.userId;
    if (!ADMIN_ROLES.includes(role) && !isOwner && !isAssignedBuyer) {
      return void res.status(403).json({ error: "Sin acceso a esta gestión" });
    }
    const gestion = await GestionCompraService.marcarComprada(String(req.params.id), String(req.body.numeroOrden || ""), auth.userId, auth.userName);
    if (!gestion) return void res.status(409).json({ error: "La gestión no puede marcarse comprada en su estado actual" });
    res.json({ gestion });
  } catch (err) {
    next(err);
  }
}

export async function getBitacora(req: Request, res: Response, next: NextFunction) {
  try {
    const role = getRole(req.user);
    const auth = await resolveUserIdentity(req.user);
    if (!auth || !role) return void res.status(401).json({ error: "Unauthorized" });
    const gestion = await GestionCompraService.getGestionById(String(req.params.id));
    if (!gestion) return void res.status(404).json({ error: "Gestión no encontrada" });
    if (role !== "bodega" && !ADMIN_ROLES.includes(role) && getObjectIdString(gestion.asesorId) !== auth.userId) {
      return void res.status(403).json({ error: "Sin acceso a esta gestión" });
    }
    res.json({ bitacora: gestion.auditLog ?? [] });
  } catch (err) {
    next(err);
  }
}

// POST /api/v1/gestiones-compra/:id/notificar (re-enviar)
export async function reNotificar(req: Request, res: Response, next: NextFunction) {
  try {
    await GestionCompraService.sendNotificacionCliente(String(req.params.id), true);
    res.json({ ok: true, message: "Notificación reenviada" });
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/gestiones-compra/comision-preview?valorTotal=&feeConfigId=
export async function comisionPreview(req: Request, res: Response, next: NextFunction) {
  try {
    const valorTotal = Number(String(req.query.valorTotal ?? "0"));
    const feeConfigId = req.query.feeConfigId ? String(req.query.feeConfigId) : undefined;

    if (isNaN(valorTotal) || valorTotal <= 0) {
      return res.status(400).json({ error: "valorTotal inválido" });
    }

    const result = await GestionCompraService.calcularComisionPreview(valorTotal, feeConfigId);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

// POST /api/v1/gestiones-compra/:id/recepcion-bodega
export async function recepcionBodega(req: Request, res: Response, next: NextFunction) {
  try {
    const auth = await resolveUserIdentity(req.user);
    if (!auth) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const fotos = Array.isArray(req.body.fotos)
      ? req.body.fotos
          .map((f: any) => (typeof f === "string" ? { url: f } : { url: f?.url, title: f?.title }))
          .filter((f: any) => f.url)
      : [];

    const gestion = await GestionCompraService.registrarRecepcionBodega(
      String(req.params.id),
      { fotos, notas: req.body.notas, enviarCorreo: req.body.enviarCorreo, entregaEstimada: req.body.entregaEstimada },
      auth.userId,
      auth.userName
    );

    if (!gestion) {
      res.status(404).json({ error: "Gestión no encontrada" });
      return;
    }

    res.json({ gestion });
  } catch (err) {
    next(err);
  }
}

// POST /api/v1/gestiones-compra/upload-imagen (multipart)
export async function uploadImagen(req: Request, res: Response, next: NextFunction) {
  try {
    const file = (req as any).file as Express.Multer.File | undefined;
    if (!file) return res.status(400).json({ error: "No se recibió archivo" });

    const result = await uploadGestionCompraImagen(file.buffer);

    res.json({ url: result.url });
  } catch (err) {
    next(err);
  }
}
