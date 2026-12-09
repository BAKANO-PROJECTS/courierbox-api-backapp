import type { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import { models } from "../models/index";
import { ESTADOS_PAGO, TIPOS_PAGO } from "../models/pago_factura.model";
import type { EstadoFactura } from "../models/factura.model";
import { PagoError, cerrarPago, crearPago, verificarPago, verificarVarios } from "../services/pago_factura.service";
import { saldoDisponible } from "../services/pago_factura.calculo";
import { sendComprobantePago } from "../services/pago_comprobante.email";
import { uploadComprobante } from "../services/upload.service";
import { endOfCalendarDate, toCalendarDate } from "../utils/calendar-date";

const escapar = (q: string) => q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const userId = (req: Request) => String(req.user?.userId ?? "");

function responderError(err: unknown, res: Response, next: NextFunction) {
  if (err instanceof PagoError) return void res.status(err.status).json({ error: err.message });
  next(err);
}

/** Filtros de la lista de pagos (los de "Pagos por verificar" de Tracking Premium). */
async function construirFiltro(query: Request["query"]) {
  const filtro: Record<string, unknown> = {};
  const estado = String(query.estado ?? "por_verificar");
  if (ESTADOS_PAGO.includes(estado as never)) filtro.estado = estado;
  if (TIPOS_PAGO.includes(String(query.tipo) as never)) filtro.tipo = String(query.tipo);
  for (const campo of ["cuentaBancariaId", "agenteId"] as const) {
    if (mongoose.isValidObjectId(query[campo])) filtro[campo] = new mongoose.Types.ObjectId(String(query[campo]));
  }
  const desde = toCalendarDate(query.desde);
  const hasta = endOfCalendarDate(query.hasta);
  if (desde || hasta) filtro.fecha = { ...(desde ? { $gte: desde } : {}), ...(hasta ? { $lte: hasta } : {}) };
  const q = String(query.q ?? "").trim();
  if (q.length >= 2) {
    const rx = new RegExp(escapar(q), "i");
    const clientes = await models.masterClientes
      .find({ $or: [{ nombreOficial: rx }, { codigoCasillero: rx }, { cedulaRuc: rx }] })
      .select("_id")
      .limit(200)
      .lean();
    filtro.$or = [{ numero: rx }, { referencia: rx }, { "facturas.numeroFactura": rx }, { clienteId: { $in: clientes.map((c) => c._id) } }];
  }
  return filtro;
}

export async function listarPagos(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const filtro = await construirFiltro(req.query);
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const [pagos, totales] = await Promise.all([
      models.pagosFactura
        .find(filtro)
        .populate("clienteId", "nombreOficial codigoCasillero email")
        .populate("cuentaBancariaId", "banco numeroCuenta")
        .populate("agenteId creadoPor verificadoPor devueltoPor anuladoPor", "name")
        .sort({ fecha: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      models.pagosFactura.aggregate([{ $match: filtro }, { $group: { _id: null, count: { $sum: 1 }, monto: { $sum: "$monto" } } }]),
    ]);
    const t = totales[0] ?? { count: 0, monto: 0 };
    res.status(200).json({ pagos, page, limit, totales: { count: t.count, monto: Math.round(t.monto * 100) / 100 } });
  } catch (err) {
    next(err);
  }
}

/**
 * Para "Nuevo pago": con `q` busca clientes que deben algo (por nombre,
 * casillero, cédula o número de factura); con `clienteId` da sus facturas con saldo.
 */
export async function porPagar(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const abiertas = { estado: { $in: ["pendiente", "verificando"] as EstadoFactura[] } };
    const clienteId = String(req.query.clienteId ?? "");
    if (mongoose.isValidObjectId(clienteId)) {
      const facturas = await models.facturas
        .find({ ...abiertas, masterClienteId: clienteId }, { numeroFactura: 1, totalGeneral: 1, pagado: 1, porVerificar: 1, estado: 1, createdAt: 1, masterClienteId: 1 })
        .sort({ createdAt: 1 })
        .lean();
      const conSaldo = facturas.map((f) => ({ ...f, saldo: saldoDisponible(f) })).filter((f) => f.saldo > 0);
      return void res.status(200).json({ facturas: conSaldo });
    }
    const q = String(req.query.q ?? "").trim();
    if (q.length < 2) return void res.status(200).json({ clientes: [] });
    const rx = new RegExp(escapar(q), "i");
    const porNombre = await models.masterClientes.find({ $or: [{ nombreOficial: rx }, { codigoCasillero: rx }, { cedulaRuc: rx }] }).select("_id").limit(50).lean();
    const ids = await models.facturas.distinct("masterClienteId", {
      ...abiertas,
      $or: [{ numeroFactura: rx }, { masterClienteId: { $in: porNombre.map((c) => c._id) } }],
    });
    const clientes = await models.masterClientes.find({ _id: { $in: ids.slice(0, 20) } }).select("nombreOficial codigoCasillero cedulaRuc").lean();
    res.status(200).json({ clientes });
  } catch (err) {
    next(err);
  }
}

/** El portal y los formularios mandan las aplicaciones como JSON dentro de un FormData. */
function parseFacturas(valor: unknown): { facturaId: string; monto: number }[] {
  let lista = valor;
  if (typeof valor === "string") {
    try {
      lista = JSON.parse(valor);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(lista)) return [];
  return lista.map((x: any) => ({ facturaId: String(x?.facturaId ?? ""), monto: Number(x?.monto) }));
}

export async function postPago(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const b = req.body ?? {};
    const facturas = parseFacturas(b.facturas);
    if (!facturas.length) return void res.status(400).json({ error: "Elige al menos una factura y su monto" });
    const comprobanteUrl = req.file ? (await uploadComprobante(req.file.buffer)).url : String(b.comprobanteUrl ?? "");
    const pago = await crearPago(
      {
        facturas,
        tipo: b.tipo,
        fecha: b.fecha,
        moneda: b.moneda,
        tasa: Number(b.tasa),
        cuentaBancariaId: b.cuentaBancariaId,
        referencia: b.referencia,
        comprobanteUrl,
        nota: b.nota,
        agenteId: b.agenteId,
        origen: "staff",
      },
      userId(req)
    );
    res.status(201).json({ pago });
  } catch (err) {
    responderError(err, res, next);
  }
}

export async function postVerificar(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.status(200).json({ pago: await verificarPago(String(req.params.id), userId(req)) });
  } catch (err) {
    responderError(err, res, next);
  }
}

export async function postVerificarVarios(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String).slice(0, 200) : [];
    if (!ids.length) return void res.status(400).json({ error: "Selecciona al menos un pago" });
    res.status(200).json(await verificarVarios(ids, userId(req)));
  } catch (err) {
    next(err);
  }
}

export function postCerrar(accion: "devolver" | "anular") {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(200).json({ pago: await cerrarPago(String(req.params.id), accion, String(req.body?.motivo ?? ""), userId(req)) });
    } catch (err) {
      responderError(err, res, next);
    }
  };
}

/** Un pago con su cliente completo: para el comprobante impreso y el email. */
function buscarPago(id: string) {
  if (!mongoose.isValidObjectId(id)) return null;
  return models.pagosFactura
    .findById(id)
    .populate("clienteId", "nombreOficial codigoCasillero cedulaRuc email telefono direccion")
    .populate("cuentaBancariaId", "banco numeroCuenta")
    .populate("agenteId creadoPor verificadoPor", "name")
    .lean();
}

export async function getPago(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const pago = await buscarPago(String(req.params.id));
    if (!pago) return void res.status(404).json({ error: "Pago no encontrado" });
    res.status(200).json({ pago });
  } catch (err) {
    next(err);
  }
}

export async function postEmailPago(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const pago = await buscarPago(String(req.params.id));
    if (!pago) return void res.status(404).json({ error: "Pago no encontrado" });
    const cliente = pago.clienteId as unknown as { nombreOficial: string; codigoCasillero?: string; email?: string } | null;
    if (!cliente?.email) return void res.status(400).json({ error: "El cliente no tiene email registrado" });
    const r = await sendComprobantePago(cliente.email, { ...pago, cliente });
    if (!r.success) return void res.status(502).json({ error: r.error || "No se pudo enviar el email" });
    res.status(200).json({ enviadoA: cliente.email });
  } catch (err) {
    next(err);
  }
}
