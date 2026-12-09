import mongoose from "mongoose";
import { env } from "../config/env";
import { models } from "../models/index";
import { generarCasillero } from "./casillero.service";
import { nombreOficialDesde } from "./ingreso_carga.service";
import { createAndSendNotification } from "./notification.service";
import { uploadFirmaDataUrl } from "./upload.service";
import { siguienteWr } from "./warehouse_numero.service";
import { registrarGastos } from "./warehouse_extras.service";
import { camposDePiezas, clienteRapidoSchema, validar, warehouseEdicionSchema, warehouseSchema, type WarehouseInput } from "./warehouse.calculos";
import { todayAsCalendarDate } from "../utils/calendar-date";
import { logger } from "../utils/logger";

/**
 * Crear warehouse en CourierBox, como "Crear Warehouse" de Tracking Premium:
 * shipper, destinatario (el cliente máster dueño de la caja), básicos, firma y
 * la tabla de piezas. Guarda una caja más en `paquetes` con los campos de
 * siempre llenos, así Warehouses, etiquetas y facturación la tratan igual que
 * a una importada del Excel.
 */

const error = (status: number, message: string) => Object.assign(new Error(message), { status });

type Cliente = { _id: mongoose.Types.ObjectId; nombreOficial: string; email: string; direccion: string };

async function cliente(id: string, rol: string): Promise<Cliente> {
  const c = await models.masterClientes.findById(id).select("nombreOficial email direccion").lean<Cliente>();
  if (!c) throw error(400, `El ${rol} elegido ya no existe`);
  return c;
}

async function validarAgente(id: string) {
  if (id && !(await models.users.exists({ _id: id }))) throw error(400, "El agente elegido ya no existe");
}

/** Los campos a guardar a partir de lo validado; sólo los que vinieron (sirve para crear y para editar). */
async function armarCampos(d: Partial<WarehouseInput>) {
  const set: Record<string, unknown> = {};
  if (d.shipperId) {
    const s = await cliente(d.shipperId, "shipper");
    Object.assign(set, { shipperId: s._id, shipperNombre: s.nombreOficial });
  }
  if (d.destinatarioId) {
    const c = await cliente(d.destinatarioId, "destinatario");
    Object.assign(set, { masterClienteId: c._id, consigneeNombre: c.nombreOficial, consigneeLimpio: c.nombreOficial, direccion: c.direccion });
  }
  if (d.agenteId !== undefined) {
    await validarAgente(d.agenteId);
    set.agenteId = d.agenteId || null;
  }
  if (d.agencia !== undefined) Object.assign(set, { agencia: d.agencia, subagencyId: d.agencia });
  for (const k of ["instrucciones", "tipo", "notas", "imagenUrl", "firmaNombre"] as const) {
    if (d[k] !== undefined) set[k] = d[k];
  }
  if (d.firmaDataUrl) set.firmaUrl = (await uploadFirmaDataUrl(d.firmaDataUrl)).url;
  if (d.piezas) Object.assign(set, camposDePiezas(d.piezas));
  return set;
}

const POPULATE = [
  { path: "masterClienteId", select: "nombreOficial codigoCasillero cedulaRuc telefono email direccion" },
  { path: "shipperId", select: "nombreOficial codigoCasillero cedulaRuc telefono email direccion" },
  { path: "agenteId", select: "name email" },
  { path: "facturaId", select: "numeroFactura estado estadoSri totalGeneral createdAt" },
];

export async function detalleWarehouse(id: string) {
  if (!mongoose.isValidObjectId(id)) return null;
  return models.paquetes.findById(id).populate(POPULATE).lean();
}

/**
 * Los gastos se guardan después de la caja (necesitan su id). Si fallan, la caja
 * ya existe: se avisa en `gastosError` en vez de responder error, para que no la
 * vuelvan a crear repetida.
 */
async function conGastos(paquete: { _id: mongoose.Types.ObjectId; wr: string }, gastos: WarehouseInput["gastos"] | undefined, userId: string) {
  if (!gastos?.length) return "";
  try {
    await registrarGastos(paquete, gastos, userId);
    return "";
  } catch (err: any) {
    logger.error(`[warehouse] gastos ${paquete.wr}: ${err?.message ?? err}`);
    return `El warehouse se guardó, pero sus gastos no: ${err?.message ?? "error desconocido"}`;
  }
}

export async function crearWarehouse(raw: unknown, userId: string) {
  const d = validar(warehouseSchema, raw);
  const campos = await armarCampos(d);
  const wr = await siguienteWr();
  const creado = await models.paquetes.create({
    ...campos,
    wr,
    fechaIngreso: todayAsCalendarDate(),
    estado: "importado",
    facturaId: null,
  });
  // No frena el guardado: el correo queda en Notificaciones para reintentar.
  void notificar(creado, d).catch((err) => logger.error(`[warehouse] aviso ${wr}: ${err?.message ?? err}`));
  const gastosError = await conGastos(creado, d.gastos, userId);
  return { paquete: await detalleWarehouse(String(creado._id)), gastosError };
}

export async function editarWarehouse(id: string, raw: unknown, userId: string) {
  if (!mongoose.isValidObjectId(id)) throw error(404, "Warehouse no encontrado");
  const d = validar(warehouseEdicionSchema, raw);
  const actual = await models.paquetes.findById(id).select("facturaId wr").lean();
  if (!actual) throw error(404, "Warehouse no encontrado");
  // Facturado: cambiar piezas o dueño descuadra la factura emitida.
  if (actual.facturaId && (d.piezas || d.destinatarioId)) throw error(409, "Ya está facturado: no se pueden cambiar las piezas ni el destinatario");
  const set = await armarCampos(d);
  if (Object.keys(set).length) await models.paquetes.updateOne({ _id: id }, { $set: set });
  const gastosError = await conGastos(actual, d.gastos, userId);
  return { paquete: await detalleWarehouse(id), gastosError };
}

async function notificar(p: { _id: unknown; wr: string; pesoLb: number; imagenUrl?: string; piezas?: { cantidad: number }[] }, d: WarehouseInput) {
  const piezas = (p.piezas ?? []).reduce((s, x) => s + x.cantidad, 0);
  const destinos = [
    d.notificarShipper && { rol: "shipper", id: d.shipperId },
    d.notificarDestinatario && { rol: "destinatario", id: d.destinatarioId },
  ].filter(Boolean) as { rol: string; id: string }[];
  for (const { rol, id } of destinos) {
    const c = await models.masterClientes.findById(id).select("nombreOficial email telefono").lean();
    if (!c?.email) continue;
    await createAndSendNotification({
      evento: "recepcion_bodega",
      destinatario: c.email,
      destinatarioNombre: c.nombreOficial,
      operacionTipo: "paquete",
      operacionId: String(p._id),
      idempotencyKey: `paquete:${p._id}:recepcion_bodega:${rol}`,
      canales: ["email"],
      payload: {
        to: c.email,
        clientName: c.nombreOficial,
        fotos: p.imagenUrl ? [p.imagenUrl] : [],
        viewUrl: `${env.FRONTEND_ORIGIN[0] ?? "https://courierboxlogistics.com"}/rastrear`,
        notas: `Warehouse ${p.wr} · ${piezas} pieza(s) · ${p.pesoLb.toFixed(2)} lb`,
      },
    });
  }
}

/** Alta rápida desde el buscador de shipper/destinatario, como el modal de TP. */
export async function crearClienteRapido(raw: unknown) {
  const d = validar(clienteRapidoSchema, raw);
  const existente = await models.masterClientes.findOne({ cedulaRuc: d.documento }).select("nombreOficial codigoCasillero").lean();
  if (existente) throw error(409, `Ya existe un cliente con ese documento: ${existente.nombreOficial} (${existente.codigoCasillero})`);
  const c = await models.masterClientes.create({
    codigoCasillero: await generarCasillero(),
    nombreOficial: nombreOficialDesde(`${d.nombre} ${d.apellido}`).toUpperCase(),
    cedulaRuc: d.documento,
    email: d.email,
    telefono: d.telefono,
    direccion: d.direccion,
    notas: "Creado desde Nuevo warehouse",
  });
  return { _id: c._id, nombreOficial: c.nombreOficial, codigoCasillero: c.codigoCasillero, cedulaRuc: c.cedulaRuc, email: c.email, telefono: c.telefono, direccion: c.direccion };
}

/** Los asesores activos, para el campo Agente. */
export async function listarAgentes() {
  return models.users.find({ role: "asesor", activo: true }).select("name email").sort({ name: 1 }).lean();
}
