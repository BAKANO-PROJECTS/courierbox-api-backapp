import { consultarCorreo } from "../services/correo_factura";
import type { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import { models } from "../models/index";
import { guardarIvaPorcentaje, guardarTarifasBase, obtenerIvaPorcentaje, IVA_PORCENTAJES_PERMITIDOS } from "../services/configuracion_facturacion.service";
import {
  completarDatosCliente,
  previewTotales,
  obtenerTarifas,
  listarPerfiles,
  guardarPerfil,
  eliminarPerfil,
  facturarPaquetes,
  listarFacturables,
  sincronizarFacturaSri,
  validarSeleccion,
  anularFactura,
} from "../services/facturacion.service";
import { contificoService } from "../services/contifico.service";
import { resumenFactura } from "../services/pago_factura.calculo";

export async function generarFactura(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { paqueteIds, consumidorFinal, perfilId } = req.body;
    if (!Array.isArray(paqueteIds) || paqueteIds.length === 0) {
      res.status(400).json({ error: "Se requiere un array de paqueteIds" });
      return;
    }
    const result = await facturarPaquetes(paqueteIds, { consumidorFinal: Boolean(consumidorFinal), perfilId: perfilId ? String(perfilId) : undefined });
    if (!result.exito) {
      // 422: faltan datos del cliente, el counter puede completarlos. 502: Contifico no la aceptó.
      const status = result.faltantes ? 422 : /Contifico/.test(result.error) ? 502 : 400;
      res.status(status).json({ error: result.error, faltantes: result.faltantes, consumidorFinalPosible: result.consumidorFinalPosible });
      return;
    }
    res.status(201).json({ message: "Factura generada", facturaId: result.factura.facturaId, factura: result.factura });
  } catch (err: any) {
    console.error("[facturacion] error:", err.message);
    next(err);
  }
}

/** Antes de emitir: cliente, totales y qué le falta para que el SRI la autorice. */
export async function validarFactura(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { paqueteIds, perfilId } = req.body;
    if (!Array.isArray(paqueteIds) || paqueteIds.length === 0) {
      res.status(400).json({ error: "Se requiere un array de paqueteIds" });
      return;
    }
    const result = await validarSeleccion(paqueteIds, perfilId ? String(perfilId) : undefined);
    if (!result.exito) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

/** El counter completa cédula/RUC, correo, teléfono o dirección sin salir de la pantalla. */
export async function completarCliente(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { nombreOficial, cedulaRuc, email, telefono, direccion } = req.body ?? {};
    const result = await completarDatosCliente(String(req.params.id), { nombreOficial, cedulaRuc, email, telefono, direccion });
    if (!result.exito) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(200).json({ cliente: result.cliente });
  } catch (err) {
    next(err);
  }
}

/** El IVA vigente para el flete y las opciones que se pueden elegir. */
export async function getConfiguracionFacturacion(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.status(200).json({ ivaPorcentaje: await obtenerIvaPorcentaje(), ivaOpciones: IVA_PORCENTAJES_PERMITIDOS, tarifas: await obtenerTarifas() });
  } catch (err) {
    next(err);
  }
}

/**
 * Cambia el IVA global y/o la tarifa base por libra (flete y arancel). Aplica a
 * los totales de todos y a la próxima factura; se manda sólo lo que cambia.
 */
export async function putConfiguracionFacturacion(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = req.user as { email?: string } | undefined;
    const body = req.body ?? {};
    if (body.fleteLb !== undefined || body.arancelLb !== undefined) {
      await guardarTarifasBase({ fleteLb: body.fleteLb, arancelLb: body.arancelLb }, user?.email ?? "");
    }
    const ivaPorcentaje =
      body.ivaPorcentaje !== undefined ? await guardarIvaPorcentaje(body.ivaPorcentaje, user?.email ?? "") : await obtenerIvaPorcentaje();
    res.status(200).json({ ivaPorcentaje, tarifas: await obtenerTarifas() });
  } catch (err: any) {
    if (err?.status === 400) {
      res.status(400).json({ error: err.message });
      return;
    }
    next(err);
  }
}

/** Los datos de facturación de un cliente: los suyos y los alternos (empresa, familiar…). */
export async function getPerfilesCliente(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const r = await listarPerfiles(String(req.params.id));
    if (!r.exito) return void res.status(400).json({ error: r.error });
    res.status(200).json({ perfiles: r.perfiles });
  } catch (err) {
    next(err);
  }
}

export async function postPerfilCliente(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const r = await guardarPerfil(String(req.params.id), null, req.body ?? {});
    if (!r.exito) return void res.status(400).json({ error: r.error });
    res.status(201).json({ perfil: r.perfil, perfiles: r.perfiles });
  } catch (err) {
    next(err);
  }
}

export async function putPerfilCliente(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const r = await guardarPerfil(String(req.params.id), String(req.params.perfilId), req.body ?? {});
    if (!r.exito) return void res.status(400).json({ error: r.error });
    res.status(200).json({ perfil: r.perfil, perfiles: r.perfiles });
  } catch (err) {
    next(err);
  }
}

export async function deletePerfilCliente(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const r = await eliminarPerfil(String(req.params.id), String(req.params.perfilId));
    if (!r.exito) return void res.status(400).json({ error: r.error });
    res.status(200).json({ perfiles: r.perfiles });
  } catch (err) {
    next(err);
  }
}

/** Una factura con todo: cliente, cajas completas, desglose, SRI, pagos. */
export async function getFacturaDetalle(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const id = String(req.params.facturaId);
    if (!mongoose.isValidObjectId(id)) return void res.status(400).json({ error: "Factura inválida" });
    const factura = await models.facturas
      .findById(id)
      .select("-contificoResponse")
      .populate("paquetes")
      .populate("masterClienteId", "nombreOficial codigoCasillero cedulaRuc email telefono direccion")
      .lean();
    if (!factura) return void res.status(404).json({ error: "Factura no encontrada" });
    const pagos = await models.pagosFactura
      .find({ "facturas.facturaId": factura._id })
      .populate("cuentaBancariaId", "banco numeroCuenta")
      .populate("creadoPor verificadoPor", "name")
      .sort({ fecha: 1, createdAt: 1 })
      .lean();
    const aplicaciones = pagos.map((p) => ({
      estado: p.estado,
      monto: p.facturas.find((a) => String(a.facturaId) === String(factura._id))?.monto ?? 0,
    }));
    const r = resumenFactura(factura, aplicaciones);
    const estadoCorreo = factura.correoReenviadoEn ? "enviado"
      : factura.notificacionOmitida ? "omitido"
      : await consultarCorreo(id).catch(() => undefined);
    res.status(200).json({
      factura: { ...factura, estadoCorreo },
      pagos: pagos.map((p, i) => ({ ...p, montoAplicado: aplicaciones[i]!.monto })),
      resumenPagos: { numeroPagos: pagos.length, pagado: r.pagado, porVerificar: r.porVerificar, pendiente: r.pendiente },
    });
  } catch (err) {
    next(err);
  }
}

/** Vuelve a consultar el estado de la factura en el SRI. */
export async function sincronizarSri(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await sincronizarFacturaSri(String(req.params.facturaId));
    if (!result.exito) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(200).json({ factura: result.factura });
  } catch (err) {
    next(err);
  }
}

/** Packages the counter can still invoice, plus the tariffs the UI previews with. */
export async function getFacturables(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { paquetes, tarifas } = await listarFacturables(String(req.query.q ?? ""));
    res.status(200).json({ paquetes, tarifas });
  } catch (err) {
    next(err);
  }
}

/** Server-side total for a selection, so the counter never bills a stale figure. */
export async function previewFactura(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { paqueteIds } = req.body;
    if (!Array.isArray(paqueteIds) || paqueteIds.length === 0) {
      res.status(400).json({ error: "Se requiere un array de paqueteIds" });
      return;
    }
    res.status(200).json(await previewTotales(paqueteIds));
  } catch (err) {
    next(err);
  }
}

// Portal de pago del cliente y confirmación: viven aparte para no pasar de 300 líneas.
export { getFacturasPendientes, registrarPago, confirmarPago } from "./facturacion_pagos.controller";

export async function anular(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = (req as any).user;
    const result = await anularFactura(String(req.params.facturaId), String(req.body?.motivo ?? ""), user?.userId ?? user?.id);
    if (!result.exito) return void res.status(result.status).json({ error: result.error });
    res.status(200).json({ message: "Factura anulada", factura: result.factura, paquetesLiberados: result.paquetesLiberados });
  } catch (err) {
    next(err);
  }
}

export async function getHistorialFacturas(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const q = String(req.query.q ?? "").trim();
    const filtro: Record<string, unknown> = {};
    // "anuladas" lista sólo las anuladas; por defecto el historial no las mezcla con las vigentes.
    const estado = String(req.query.estado ?? "").trim();
    if (estado === "anuladas") filtro.estado = "anulada";
    else if (estado === "todas") { /* sin filtro */ }
    else filtro.estado = { $ne: "anulada" };
    if (q.length >= 2) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      const clientes = await models.masterClientes.find({ $or: [{ nombreOficial: rx }, { codigoCasillero: rx }, { cedulaRuc: rx }] }).select("_id").lean();
      const cajas = await models.paquetes.find({ $or: [{ wr: rx }, { sh: rx }, { trackingOriginal: rx }, { "piezas.tracking": rx }] })
        .select("_id").lean();
      filtro.$or = [{ paquetes: { $in: cajas.map(c => c._id) } }, { numeroFactura: rx }, { "facturadoA.razonSocial": rx }, { "facturadoA.identificacion": rx }, { masterClienteId: { $in: clientes.map((c) => c._id) } }];
    }
    const facturas = await models.facturas
      .find(filtro)
      .select("-contificoResponse")
      .populate("paquetes", "wr sh contenido pesoLb")
      .populate("masterClienteId", "nombreOficial codigoCasillero cedulaRuc")
      .populate("anuladaPor", "name email")
      .sort({ createdAt: -1 })
      .limit(Math.min(Number(req.query.limit) || 50, 200))
      .lean();
    res.status(200).json({ facturas });
  } catch (err: any) {
    next(err);
  }
}

/** Salud de la integración con Contifico, sin emitir nada. Para verificar un despliegue. */
export async function diagnosticoContifico(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const d = await contificoService.diagnostico();
    res.status(d.error ? 503 : 200).json(d);
  } catch (err) {
    next(err);
  }
}
