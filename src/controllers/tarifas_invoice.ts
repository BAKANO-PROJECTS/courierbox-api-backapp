import type { RequestHandler } from "express";
import { models } from "../models/index";
import { iniciales, tarifaValida, type Tarifa } from "../services/tarifas_invoice";

const clave = "facturacion.tarifasInvoice";
async function leer() {
  const doc = await models.configuraciones.findOne({ clave }).lean();
  return { tarifas: (doc?.valor ?? iniciales) as Tarifa[], version: doc?.updatedAt?.toISOString() ?? "" };
}

export const listarTarifas: RequestHandler = async (_req, res, next) => {
  try { res.json(await leer()); } catch (error) { next(error); }
};

export const guardarTarifa: RequestHandler = async (req, res, next) => {
  try {
    const { tarifa, anterior, version } = req.body ?? {};
    if (!tarifaValida(tarifa)) return void res.status(400).json({ error: "Revisa el nombre y los precios." });
    const actual = await leer();
    const conflicto = () => res.status(409).json({ error: "El catálogo cambió. Vuelve a abrir la factura." });
    if (version !== actual.version) return void conflicto();
    const lista = actual.tarifas.slice();
    const i = anterior ? lista.findIndex(t => t.nombre === anterior) : lista.length;
    if (i < 0) return void conflicto();
    const nombre = tarifa.nombre.trim();
    if (lista.some((t, j) => i !== j && t.nombre.toLowerCase() === nombre.toLowerCase())) {
      return void res.status(409).json({ error: "Ya existe una tarifa con ese nombre." });
    }
    lista[i] = { nombre, fleteLb: tarifa.fleteLb, arancelLb: tarifa.arancelLb };
    const guardado = await models.configuraciones.findOneAndUpdate(
      { clave, updatedAt: version ? new Date(version) : { $exists: false } },
      { $set: { valor: lista, actualizadoPor: req.user?.email } },
      { new: true, upsert: !version },
    );
    if (!guardado) return void conflicto();
    res.json({ tarifas: lista, version: guardado.updatedAt.toISOString() });
  } catch (error: any) {
    if (error.code === 11000) return void res.status(409).json({ error: "Actualiza el catálogo antes de guardar." });
    next(error);
  }
};
