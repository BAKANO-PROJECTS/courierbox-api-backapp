import type { RequestHandler } from "express";
import { numeroRecepcion } from "../services/numero_recepcion";
import { detalleRecepcion, listarRecepciones, registrarCosto } from "../services/recepciones.service";

function manejar(accion: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    try {
      await accion(req, res, next);
    } catch (e) {
      if ((e as { status?: number }).status === 400) res.status(400).json({ error: (e as Error).message });
      else next(e);
    }
  };
}

export const getRecepciones = manejar(async (req, res) => {
  if (req.query.numero !== undefined) {
    const numero = numeroRecepcion(req.query.numero);
    if (!numero) return void res.status(400).json({ error: "Indica el número de recepción." });
    const detalle = await detalleRecepcion(numero);
    if (!detalle) return void res.status(404).json({ error: "No existe esa recepción." });
    res.json(detalle);
    return;
  }
  const pagina = Number(req.query.pagina ?? 1);
  if (!Number.isSafeInteger(pagina) || pagina < 1 || pagina > 1000000) return void res.status(400).json({ error: "Página inválida." });
  res.json(await listarRecepciones(numeroRecepcion(req.query.buscar), pagina));
});

function importe(n: unknown) {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 1e10 && Number(n.toFixed(2)) === n;
}

export const putCostoRecepcion = manejar(async (req, res) => {
  const { numero, costo, anterior } = req.body ?? {};
  const clave = numeroRecepcion(numero);
  if (!clave || !importe(costo) || (anterior !== null && !importe(anterior))) {
    return void res.status(400).json({ error: "Revisa la recepción y su costo en dólares, con hasta dos decimales." });
  }
  const resultado = await registrarCosto(clave, costo, anterior, req.user!.id);
  if (resultado === "inexistente") return void res.status(404).json({ error: "No existe esa recepción." });
  if (resultado === "conflicto") return void res.status(409).json({ error: "Otro usuario cambió el costo. Actualiza la recepción antes de guardar." });
  res.json({ numero: clave, costo });
});
