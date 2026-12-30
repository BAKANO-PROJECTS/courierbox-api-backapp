import type { RequestHandler } from "express";
import mongoose from "mongoose";
import * as XLSX from "xlsx";
import { models } from "../models";
import { todayAsCalendarDate } from "../utils/calendar-date";
import { hoy } from "../services/comisiones_envio";
import { money } from "../services/contifico_payload";
import { claveCierre, reporteComisiones, revertirEnvio } from "../services/reporte_comisiones_envio";
import { fechaValida } from "./comisiones_envio.controller";

export const comisiones: RequestHandler = async (req, res, next) => {
  try {
    const { desde, hasta, servicio, excel } = req.query;
    const propio = req.user!.role === "asesor";
    const asesorId = propio ? req.user!.id : String(req.query.asesorId ?? "");
    if (!fechaValida(desde) || !fechaValida(hasta) || hasta < desde || (asesorId && !mongoose.isValidObjectId(asesorId))) {
      return void res.status(400).json({ error: "Revisa las fechas y el asesor." });
    }
    const reporte = await reporteComisiones({ desde, hasta, asesorId, servicio: String(servicio ?? "") });
    const filas = reporte.filas.map(f => {
      if (!propio) return f;
      const { costo, margen, venta, ...visible } = f;
      return visible;
    });
    const porPagar = money(filas.reduce((t, f) => t + f.porPagar, 0));
    const pendiente = money(filas.reduce((t, f) => t + f.pendiente, 0));
    if (excel !== "1") return void res.json({ filas, porPagar, pendiente, cerrado: reporte.cerrado });
    const libro = XLSX.utils.book_new();
    const columnas = ["Asesor", "Servicio", "Mercadería", "Unidad", "Tarifa", "Cantidad", ...(propio ? [] : ["Venta", "Costo", "Margen"]), "Zona", "Nota de crédito", "Comisión", "Por pagar", "Pendiente"];
    const datos = reporte.filas.map(f => [
      f.asesor, f.servicio, f.mercaderia, f.unidad, f.tarifa, f.cantidad,
      ...(propio ? [] : [f.venta, f.costo, f.margen]), f.zona, f.notaCredito, f.comision, f.porPagar, f.pendiente,
    ]);
    const totales = ["Total", ...Array(columnas.length - 3).fill(""), porPagar, pendiente];
    const hoja = XLSX.utils.aoa_to_sheet([columnas, ...datos, totales]);
    hoja["!cols"] = columnas.map(c => ({ wch: Math.max(16, c.length + 4) }));
    XLSX.utils.book_append_sheet(libro, hoja, "Comisiones");
    res.attachment("comisiones-" + desde + "-" + hasta + ".xlsx").send(XLSX.write(libro, { type: "buffer", bookType: "xlsx" }));
  } catch (error) { next(error); }
};

export const cerrar: RequestHandler = async (req, res, next) => {
  try {
    const mes = req.body?.mes;
    const desde = mes + "-01";
    if (!fechaValida(desde) || mes >= hoy().slice(0, 7)) return void res.status(400).json({ error: "Elige un mes anterior al actual." });
    const fin = new Date(desde);
    fin.setUTCMonth(fin.getUTCMonth() + 1, 0);
    const reporte = await reporteComisiones({ desde, hasta: fin.toISOString().slice(0, 10) });
    if (reporte.cerrado) return void res.status(409).json({ error: "El mes ya está cerrado." });
    await models.configuraciones.create({ clave: claveCierre(mes), valor: reporte.filas, actualizadoPor: req.user!.email });
    res.status(201).json({ cerrado: true });
  } catch (error: any) {
    if (error.code === 11000) return void res.status(409).json({ error: "El mes ya está cerrado." });
    next(error);
  }
};

export const registrarNota: RequestHandler = async (req, res, next) => {
  try {
    const { facturaId, fecha, proporcion } = req.body ?? {};
    const numero = typeof req.body?.numero === "string" ? req.body.numero.trim().toUpperCase() : "";
    if (typeof facturaId !== "string" || !mongoose.isValidObjectId(facturaId) || !fechaValida(fecha) || fecha > hoy() ||
        !numero || numero.length > 60 || typeof proporcion !== "number" || !(proporcion > 0 && proporcion <= 100) || Number(proporcion.toFixed(2)) !== proporcion) {
      return void res.status(400).json({ error: "Revisa factura, fecha, número y porcentaje de la nota." });
    }
    const [f, cierre] = await Promise.all([
      models.facturas.findById(facturaId).select("estado pagadaEn +comisionesEnvio +notasComision").lean(),
      models.configuraciones.exists({ clave: claveCierre(fecha.slice(0, 7)) }),
    ]);
    if (cierre) return void res.status(409).json({ error: "El mes de la nota está cerrado." });
    if (!f?.comisionesEnvio?.length || f.estado !== "pagada" || !f.pagadaEn || fecha < todayAsCalendarDate(f.pagadaEn).toISOString().slice(0, 10)) {
      return void res.status(400).json({ error: "La factura debe estar pagada y tener comisiones de envío." });
    }
    const anterior = f.notasComision ?? [];
    if (money(anterior.reduce((t, n) => t + n.proporcion, proporcion)) > 100) {
      return void res.status(400).json({ error: "La suma de notas supera el 100 %." });
    }
    const nota = { numero, fecha, proporcion, registradoPor: req.user!.id, lineas: f.comisionesEnvio.map(l => revertirEnvio(l, proporcion)) };
    const cambio = await models.facturas.updateOne({
      _id: facturaId, estado: "pagada", "notasComision.numero": { $ne: numero },
      $expr: { $eq: [{ $size: { $ifNull: ["$notasComision", []] } }, anterior.length] },
    }, { $push: { notasComision: nota } });
    if (!cambio.modifiedCount) return void res.status(409).json({ error: "La nota ya existe o cambió la factura." });
    res.status(201).json({ numero, fecha, proporcion });
  } catch (error: any) {
    if (error.code === 11000) return void res.status(409).json({ error: "La nota de crédito ya existe." });
    next(error);
  }
};
