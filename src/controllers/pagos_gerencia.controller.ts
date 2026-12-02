import type { Request, Response, NextFunction } from "express";
import * as svc from "../services/pagos_gerencia.service";

type Handler = (req: Request) => Promise<unknown>;

/** Igual que en asistencia: llama al servicio y responde; los 4xx del servicio traen su status. */
const responder = (status: number, handler: Handler) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await handler(req);
      if (data === undefined) res.status(204).end();
      else res.status(status).json(data);
    } catch (err: any) {
      if (err?.status && err.status < 500) return void res.status(err.status).json({ error: err.message });
      next(err);
    }
  };

export const getObligaciones = responder(200, async (req) => ({ pagos: await svc.listarObligaciones(String(req.query.mes ?? "")) }));
export const postObligacion = responder(201, async (req) => ({ obligacion: await svc.crearObligacion(req.body ?? {}) }));
export const putObligacion = responder(200, async (req) => ({ obligacion: await svc.actualizarObligacion(String(req.params.id), req.body ?? {}) }));
export const deleteObligacion = responder(204, async (req) => void (await svc.eliminarObligacion(String(req.params.id))));
export const putObligacionMes = responder(200, async (req) => ({ pago: await svc.marcarMes(String(req.params.id), String(req.params.mes), req.body ?? {}) }));

export const postAbonoMes = responder(201, async (req) => ({ pago: await svc.abonarMes(String(req.params.id), String(req.params.mes), req.body ?? {}) }));
export const deleteAbonoMes = responder(200, async (req) => ({
  pago: await svc.quitarAbonoMes(String(req.params.id), String(req.params.mes), String(req.params.abonoId)),
}));

export const getEstadoResultados = responder(200, async (req) => ({ estado: await svc.leerEstado(String(req.params.mes)) }));
export const putEstadoResultados = responder(200, async (req) => ({ estado: await svc.guardarEstado(String(req.params.mes), req.body ?? {}) }));

export const postRolPublico = responder(201, (req) => svc.recibirRol(req.body ?? {}));
export const getRoles = responder(200, async (req) => ({ roles: await svc.listarRoles(req.query.periodo ? String(req.query.periodo) : undefined) }));
export const putRolEstado = responder(200, async (req) => ({ rol: await svc.cambiarEstadoRol(String(req.params.id), req.body?.estado) }));
export const deleteRol = responder(204, async (req) => void (await svc.eliminarRol(String(req.params.id))));
