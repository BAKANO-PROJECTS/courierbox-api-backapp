import type { RequestHandler } from "express";
import mongoose from "mongoose";
import { models } from "../models";
import { entrada } from "./facturacion_libre.controller";
import { prepararLibre } from "../services/factura_libre.service";
import {
  claveReglas, comisionActiva, hoy, inicial, inicio, leerReglas, rolesAsesor, rolesGerencia, Solicitud, type Reglas,
} from "../services/comisiones_envio";

const activos = () => models.users.find({ activo: true, role: { $in: rolesAsesor } }).select("name").sort({ name: 1 }).lean();
export const listarAsesores: RequestHandler = async (_req, res, next) => {
  try { res.json({ asesores: await activos() }); } catch (error) { next(error); }
};

export const asesorCliente: RequestHandler = async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!mongoose.isValidObjectId(id)) return void res.status(400).json({ error: "Cliente inválido." });
    const cliente = await models.masterClientes.findById(id).select("asesorId asesorAsignadoEn").lean();
    if (!cliente) return void res.status(404).json({ error: "Cliente no encontrado." });
    if (req.method === "GET") return void res.json({ asesorId: cliente.asesorId ?? null, asesorAsignadoEn: cliente.asesorAsignadoEn });
    const asesorId = req.body?.asesorId;
    if (typeof asesorId !== "string" || !mongoose.isValidObjectId(asesorId) ||
        !await models.users.exists({ _id: asesorId, activo: true, role: { $in: rolesAsesor } })) {
      return void res.status(400).json({ error: "Elige un asesor activo." });
    }
    if (String(cliente.asesorId) === asesorId) return void res.json({ asesorId, asesorAsignadoEn: cliente.asesorAsignadoEn });
    const asesorAsignadoEn = new Date();
    const cambio = await models.masterClientes.updateOne({ _id: id, asesorId: cliente.asesorId ?? null }, { $set: { asesorId, asesorAsignadoEn } });
    if (!cambio.matchedCount) return void res.status(409).json({ error: "El asesor cambió. Actualiza el cliente." });
    res.json({ asesorId, asesorAsignadoEn });
  } catch (error) { next(error); }
};

export function fechaValida(fecha: unknown): fecha is string {
  return typeof fecha === "string" && /^\d{4}-\d{2}-\d{2}$/.test(fecha)
    && Number.isFinite(Date.parse(fecha)) && new Date(fecha).toISOString().startsWith(fecha);
}

const importe = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1000000 && Number(n.toFixed(2)) === n;
const porcentaje = (n: unknown) => importe(n) && Number(n) <= 100;

export const reglasEnvio: RequestHandler = async (req, res, next) => {
  try {
    const minimo = hoy() < inicio ? inicio : hoy();
    const fecha = req.method === "GET" ? req.query.desde ?? minimo : req.body?.desde;
    if (!fechaValida(fecha) || fecha < inicio || (req.method === "PUT" && fecha < minimo)) {
      return void res.status(400).json({ error: "Revisa la fecha de vigencia." });
    }
    const [{ reglas, historial, version }, usuarios] = await Promise.all([leerReglas(fecha), activos()]);
    const asesores = usuarios.map(u => ({ ...u, comisionEnvios: comisionActiva(reglas, u) }));
    const respuesta = (r: Reglas, version: string) => ({ ...r, version, asesores: usuarios.map(u => ({ ...u, comisionEnvios: comisionActiva(r, u) })) });
    if (req.method === "GET") return void res.json(respuesta(reglas, version));
    const conflicto = () => res.status(409).json({ error: "Las reglas cambiaron. Vuelve a cargarlas." });
    if (req.body.version !== version) return void conflicto();
    const { tarifas, porcentajes, asesores: cambios } = req.body;
    const invalido = () => res.status(400).json({ error: "Revisa costos, tarifas, porcentajes y asesores." });
    if (!Array.isArray(tarifas) || tarifas.length !== inicial.tarifas.length || !Array.isArray(cambios) || cambios.length !== asesores.length ||
        !porcentaje(porcentajes?.verde) || !porcentaje(porcentajes?.amarilla) || !porcentaje(porcentajes?.sin_zonas)) return void invalido();
    const nuevas: Reglas = {
      desde: fecha, tarifas: [], asesores: { ...reglas.asesores },
      porcentajes: { verde: porcentajes.verde, amarilla: porcentajes.amarilla, sin_zonas: porcentajes.sin_zonas },
    };
    for (const t of inicial.tarifas) {
      const fila = tarifas.find(f => f?.servicio === t.servicio && f?.mercaderia === t.mercaderia);
      if (!fila || !importe(fila.costo) || !importe(fila.lista) || fila.lista < fila.costo ||
          (t.unidad === "lb" && (!importe(fila.verde) || !importe(fila.amarilla) || fila.verde < fila.amarilla || fila.amarilla < fila.costo))) {
        return void invalido();
      }
      nuevas.tarifas.push({ ...t, costo: fila.costo, lista: fila.lista,
        verde: t.unidad === "lb" ? fila.verde : null, amarilla: t.unidad === "lb" ? fila.amarilla : null });
    }
    for (const u of usuarios) {
      const cambio = cambios.find(a => a?._id === String(u._id));
      if (typeof cambio?.comisionEnvios !== "boolean") return void invalido();
      nuevas.asesores[String(u._id)] = cambio.comisionEnvios;
    }
    const valor = [...historial.filter(r => r.desde !== fecha), nuevas].sort((a, b) => a.desde.localeCompare(b.desde));
    const guardado = await models.configuraciones.findOneAndUpdate(
      { clave: claveReglas, updatedAt: version ? new Date(version) : { $exists: false } },
      { $set: { valor, actualizadoPor: req.user!.email } }, { new: true, upsert: !version },
    );
    if (!guardado) return void conflicto();
    res.json(respuesta(nuevas, guardado.updatedAt.toISOString()));
  } catch (error: any) {
    if (error.code === 11000) return void res.status(409).json({ error: "Las reglas cambiaron. Vuelve a cargarlas." });
    next(error);
  }
};

const motivoDe = (valor: unknown) => typeof valor === "string" && valor.trim().length <= 500 ? valor.trim() : "";
export const solicitudes: RequestHandler = async (req, res, next) => {
  try {
    if (req.method === "GET") {
      const filtro = rolesGerencia.includes(req.user!.role) ? {} : { solicitante: req.user!.id };
      res.json({ solicitudes: await Solicitud.find(filtro).sort({ createdAt: -1 }).limit(200).lean() });
      return;
    }
    const motivo = motivoDe(req.body?.motivo);
    if (!motivo) return void res.status(400).json({ error: "Escribe el motivo de la solicitud." });
    const p = await prepararLibre(entrada(req), true);
    if (!p.ok) return void res.status(400).json({ error: p.error });
    if (!p.envio.riesgos.length) return void res.status(400).json({ error: "Este envío no requiere autorización." });
    const { huella, riesgos, comisiones } = p.envio;
    const solicitante = req.user!.id;
    const anterior = await Solicitud.findOne({ huella, solicitante, estado: { $in: ["pendiente", "aprobada"] } }).lean();
    if (anterior) return void res.json({ solicitudId: anterior._id });
    const datos = comisiones.map(({ servicio, mercaderia, detalleMercaderia, cantidad, tarifa, valorDeclarado }) =>
      ({ servicio, mercaderia, detalleMercaderia, cantidad, tarifa, valorDeclarado }));
    const solicitud = await Solicitud.create({ solicitante, motivo, huella, riesgos, datos, clienteId: String(p.cliente._id), asesorId: comisiones[0].asesorId, cliente: p.cliente.nombreOficial, asesor: comisiones[0].asesor });
    res.status(201).json({ solicitudId: solicitud._id });
  } catch (error) { next(error); }
};

export const resolverSolicitud: RequestHandler = async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const estado = req.body?.estado;
    const motivoDecision = motivoDe(req.body?.motivo);
    if (!mongoose.isValidObjectId(id) || !["aprobada", "rechazada"].includes(estado) || !motivoDecision) {
      return void res.status(400).json({ error: "Revisa la decisión y el motivo." });
    }
    const cambio = await Solicitud.updateOne({ _id: id, estado: "pendiente" }, {
      $set: { estado, motivoDecision, fechaDecision: new Date(), autorizadoPor: req.user!.id },
    });
    if (!cambio.matchedCount) return void res.status(409).json({ error: "La solicitud ya fue resuelta o no existe." });
    res.json({ estado });
  } catch (error) { next(error); }
};
