/**
 * Pagos de factura (como "Pagos" en Tracking Premium): se registran por
 * verificar, se verifican, se devuelven o se anulan. Cada cambio recalcula las
 * facturas que toca; verificar asienta el ingreso una sola vez y deshacer un
 * pago verificado lo reversa.
 */
import mongoose from "mongoose";
import { models } from "../models/index";
import type { IPagoFactura, TipoPagoFactura } from "../models/pago_factura.model";
import { TIPOS_PAGO } from "../models/pago_factura.model";
import { postFinancialMovement, reverseFinancialMovements } from "./financial-movement.service";
import { registrarCobroContifico } from "./facturacion.service";
import { redondear, resumenFactura, validarReparto } from "./pago_factura.calculo";
import { todayAsCalendarDate, toCalendarDate } from "../utils/calendar-date";
import { logger } from "../utils/logger";

export class PagoError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const oid = (id: unknown) => (id && mongoose.isValidObjectId(id) ? new mongoose.Types.ObjectId(String(id)) : null);

/** PAGO-000001, PAGO-000002…: contador atómico en la colección de configuración. */
export async function siguienteNumero(): Promise<string> {
  const doc = await models.configuraciones
    .findOneAndUpdate(
      { clave: "secuencia:pago_factura" },
      { $inc: { valor: 1 } },
      { upsert: true, new: true, setDefaultsOnInsert: false }
    )
    .lean();
  return `PAGO-${String(Number(doc?.valor) || 1).padStart(6, "0")}`;
}

export interface NuevoPago {
  facturas: { facturaId: string; monto: number }[];
  tipo?: string;
  fecha?: unknown;
  moneda?: string;
  tasa?: number;
  cuentaBancariaId?: string;
  referencia?: string;
  comprobanteUrl?: string;
  nota?: string;
  agenteId?: string;
  origen: "portal" | "staff";
}

export async function crearPago(input: NuevoPago, userId: string | null): Promise<IPagoFactura> {
  const solicitadas = input.facturas.map((f) => ({ facturaId: String(f.facturaId), monto: redondear(Number(f.monto)) }));
  if (solicitadas.some((s) => !mongoose.isValidObjectId(s.facturaId))) throw new PagoError("Factura inválida");
  const facturas = await models.facturas.find({ _id: { $in: solicitadas.map((s) => s.facturaId) } }).lean();
  const error = validarReparto(solicitadas, facturas as any);
  if (error) throw new PagoError(error, 409);
  const tipo = TIPOS_PAGO.includes(input.tipo as TipoPagoFactura) ? (input.tipo as TipoPagoFactura) : "transferencia";
  const tasa = Number(input.tasa);

  const pago = await models.pagosFactura.create({
    numero: await siguienteNumero(),
    // shortcut: el monto se toma en USD (Ecuador); moneda y tasa son informativas, convertir si algún día se cobra en otra moneda.
    facturas: solicitadas.map((s) => ({
      facturaId: s.facturaId,
      numeroFactura: facturas.find((f) => String(f._id) === s.facturaId)?.numeroFactura ?? "",
      monto: s.monto,
    })),
    clienteId: facturas[0]!.masterClienteId,
    fecha: toCalendarDate(input.fecha) ?? todayAsCalendarDate(),
    tipo,
    monto: redondear(solicitadas.reduce((s, f) => s + f.monto, 0)),
    moneda: String(input.moneda || "USD").toUpperCase().slice(0, 5),
    tasa: Number.isFinite(tasa) && tasa > 0 ? tasa : 1,
    cuentaBancariaId: oid(input.cuentaBancariaId),
    referencia: String(input.referencia ?? "").trim().slice(0, 120),
    comprobanteUrl: input.comprobanteUrl ?? "",
    nota: String(input.nota ?? "").trim().slice(0, 500),
    agenteId: oid(input.agenteId) ?? oid(userId),
    creadoPor: oid(userId),
    origen: input.origen,
  });

  const resumenes = await Promise.all(solicitadas.map((s) => recalcularFactura(s.facturaId, userId)));
  // Dos pagos simultáneos pudieron pasar la validación a la vez: el que desborda el total se deshace.
  const totalDe = (id: string) => redondear(facturas.find((f) => String(f._id) === id)?.totalGeneral ?? 0);
  const desbordada = resumenes.some((r, i) => r && r.pagado + r.porVerificar > totalDe(solicitadas[i]!.facturaId) + 0.005);
  if (desbordada) {
    await models.pagosFactura.deleteOne({ _id: pago._id });
    await Promise.all(solicitadas.map((s) => recalcularFactura(s.facturaId, userId)));
    throw new PagoError("Otro pago acaba de cubrir ese saldo. Actualiza y vuelve a intentar.", 409);
  }

  // Campos de antes: otras pantallas y el cobro en Contifico todavía los leen.
  await models.facturas.updateMany(
    { _id: { $in: solicitadas.map((s) => s.facturaId) } },
    { $set: { referenciaPago: pago.referencia || pago.numero, ...(pago.comprobanteUrl ? { comprobanteUrl: pago.comprobanteUrl } : {}) } }
  );
  return pago;
}

/** Recalcula pagado, por verificar y estado de una factura desde sus pagos. */
export async function recalcularFactura(facturaId: string, userId: string | null) {
  const factura = await models.facturas.findById(facturaId);
  if (!factura) return null;
  const pagos = await models.pagosFactura.find({ "facturas.facturaId": factura._id }, { facturas: 1, estado: 1 }).lean();
  const aplicaciones = pagos.flatMap((p) =>
    p.facturas.filter((a) => String(a.facturaId) === String(factura._id)).map((a) => ({ monto: a.monto, estado: p.estado }))
  );
  const r = resumenFactura(factura, aplicaciones);
  if (!aplicaciones.length) return r;

  const antes = factura.estado;
  factura.pagado = r.pagado;
  factura.porVerificar = r.porVerificar;
  factura.estado = r.estado;
  if (r.estado === "pagada" && antes !== "pagada") factura.pagadaEn = new Date();
  if (r.estado !== "pagada" && antes === "pagada") {
    factura.pagadaEn = null as unknown as Date;
    // Al pagarse se registró el cobro en Contifico, y su API documenta crear y listar cobros pero no anularlos:
    // queda anotado para hacerlo a mano en Contifico, en vez de fingir que se reversó.
    if (factura.contificoId) {
      factura.contificoPendiente =
        `El cobro de $${redondear(factura.totalGeneral).toFixed(2)} registrado en Contifico al pagarse no se reversa por API. ` +
        `Anúlalo a mano en Contifico (factura ${factura.numeroFactura}) y marca esto como resuelto.`;
    }
  }
  await factura.save();

  if (r.estado === "pagada" && antes !== "pagada") {
    await models.paquetes.updateMany({ facturaId: factura._id, estado: "facturado" }, { $set: { estado: "pagado" } });
    registrarCobroContifico(factura).catch((err) => logger.error("[pagos] cobro contifico:", err?.message));
    import("./ghl-webhook.service")
      .then(({ enviarWebhookDespacho }) =>
        enviarWebhookDespacho({ facturaId: String(factura._id), numeroFactura: factura.numeroFactura, codigoCasillero: "", evento: "package_dispatched" })
      )
      .catch(() => {});
  } else if (antes === "pagada" && r.estado !== "pagada") {
    // Se devolvió o anuló lo cobrado: las cajas que no salieron vuelven a "por cobrar".
    await models.paquetes.updateMany({ facturaId: factura._id, estado: "pagado" }, { $set: { estado: "facturado" } });
  }
  return r;
}

const recalcularTodas = (pago: IPagoFactura, userId: string | null) =>
  Promise.all(pago.facturas.map((a) => recalcularFactura(String(a.facturaId), userId)));

export async function verificarPago(id: string, userId: string): Promise<IPagoFactura> {
  if (!mongoose.isValidObjectId(id)) throw new PagoError("Pago inválido");
  const pago = await models.pagosFactura.findOneAndUpdate(
    { _id: id, estado: "por_verificar" },
    { $set: { estado: "verificado", verificadoPor: oid(userId), verificadoEn: new Date() } },
    { new: true }
  );
  if (!pago) throw new PagoError("Ese pago ya no está por verificar. Actualiza la lista.", 409);
  try {
    // Idempotente por pago: (origen "pago", id, concepto) es único.
    await postFinancialMovement({
      direccion: "ingreso",
      base: "caja",
      origen: "pago",
      origenId: String(pago._id),
      concepto: "cobro_factura",
      categoria: "cobro_factura",
      monto: pago.monto,
      estado: "confirmado",
      fechaOperacion: pago.fecha,
      fechaPago: pago.fecha,
      clienteId: pago.clienteId,
      creadoPor: userId,
      metadata: { numero: pago.numero, facturas: pago.facturas.map((f) => f.numeroFactura), tipo: pago.tipo, referencia: pago.referencia },
    });
  } catch (err) {
    await models.pagosFactura.updateOne({ _id: pago._id }, { $set: { estado: "por_verificar", verificadoPor: null, verificadoEn: null } });
    throw err;
  }
  await recalcularTodas(pago, userId);
  return pago;
}

/** Devolver (se le regresa al cliente) o anular (fue un error). Si estaba verificado, reversa el ingreso. */
export async function cerrarPago(id: string, accion: "devolver" | "anular", motivo: string, userId: string): Promise<IPagoFactura> {
  if (!mongoose.isValidObjectId(id)) throw new PagoError("Pago inválido");
  const razon = String(motivo ?? "").trim();
  if (razon.length < 3) throw new PagoError("Escribe el motivo");
  const previo = await models.pagosFactura.findById(id).lean();
  if (!previo) throw new PagoError("Pago no encontrado", 404);
  if (previo.estado !== "por_verificar" && previo.estado !== "verificado") throw new PagoError(`Ese pago ya está ${previo.estado}.`, 409);
  const campos =
    accion === "devolver"
      ? { estado: "devuelto", devueltoPor: oid(userId), devueltoEn: new Date(), devueltoMotivo: razon.slice(0, 300) }
      : { estado: "anulado", anuladoPor: oid(userId), anuladoEn: new Date(), anuladoMotivo: razon.slice(0, 300) };
  // Condicionado al estado leído: si alguien lo verificó mientras tanto, no se pierde el reverso.
  const pago = await models.pagosFactura.findOneAndUpdate({ _id: id, estado: previo.estado }, { $set: campos }, { new: true });
  if (!pago) throw new PagoError("Ese pago cambió de estado. Actualiza la lista.", 409);
  if (previo.estado === "verificado") await reverseFinancialMovements("pago", String(pago._id), userId);
  await recalcularTodas(pago, userId);
  return pago;
}

export async function verificarVarios(ids: string[], userId: string) {
  const verificados: string[] = [];
  const errores: { id: string; error: string }[] = [];
  for (const id of ids) {
    try {
      verificados.push((await verificarPago(id, userId)).numero);
    } catch (err) {
      errores.push({ id, error: (err as Error).message });
    }
  }
  return { verificados, errores };
}
