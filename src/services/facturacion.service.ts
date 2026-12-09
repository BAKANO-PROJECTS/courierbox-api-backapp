import mongoose from "mongoose";
import { models } from "../models/index";
import { contificoService, type EmisionResult } from "./contifico.service";
import { enviarWebhookFactura } from "./ghl-webhook.service";
import { createAndSendNotification } from "./notification.service";
import { logger } from "../utils/logger";
import { env } from "../config/env";
import type { EstadoFactura, EstadoSri, IFactura } from "../models/factura.model";
import { IVA_PORCENTAJE_DEFECTO, obtenerIvaPorcentaje, obtenerTarifasBase, TARIFAS_BASE_DEFECTO } from "./configuracion_facturacion.service";
import { aliadoDeAgencia, aliadosParaTarifas, type AliadoDatos } from "./aliados.service";

/** Sólo como respaldo; el vigente sale de la configuración global. */
const IVA = IVA_PORCENTAJE_DEFECTO / 100;

/** Hasta este total el SRI admite facturar a consumidor final sin identificación. */
export const TOPE_CONSUMIDOR_FINAL = 50;
export const RUC_CONSUMIDOR_FINAL = "9999999999999";

export interface Tarifas {
  /** Tarifa base de Courier Box; los aliados con precio propio la reemplazan. */
  fleteLb: number;
  arancelLb: number;
  /** Fracción (0.15) para las cuentas. */
  iva: number;
  /** Porcentaje (15) para mostrarlo y para la línea de Contifico. */
  ivaPorcentaje: number;
}

/** Las tarifas vigentes: flete y arancel base e IVA, todos de la configuración global. */
export async function obtenerTarifas(): Promise<Tarifas> {
  const [ivaPorcentaje, base] = await Promise.all([obtenerIvaPorcentaje(), obtenerTarifasBase()]);
  return { fleteLb: base.fleteLb, arancelLb: base.arancelLb, iva: ivaPorcentaje / 100, ivaPorcentaje };
}

/** Lo que se cobra por libra a una caja y por qué (el aliado, si tiene precio propio). */
export interface TarifaPaquete {
  fleteLb: number;
  arancelLb: number;
  aliado: string;
  /** true si sale con precio especial del aliado y no con el base. */
  especial: boolean;
}

export function tarifaDePaquete(
  agencia: unknown,
  base: Pick<Tarifas, "fleteLb" | "arancelLb">,
  aliados: AliadoDatos[]
): TarifaPaquete {
  const al = aliadoDeAgencia(agencia, aliados);
  const fleteLb = al?.tarifaFleteLb ?? base.fleteLb;
  const arancelLb = al?.tarifaArancelLb ?? base.arancelLb;
  return {
    fleteLb,
    arancelLb,
    aliado: al?.nombre ?? "",
    especial: al?.tarifaFleteLb != null || al?.tarifaArancelLb != null,
  };
}

/** Cada caja con su tarifa, según el aliado de su agencia. */
export async function tarifasDePaquetes<P extends { agencia?: unknown }>(paquetes: P[]) {
  const [tarifas, aliados] = await Promise.all([obtenerTarifas(), aliadosParaTarifas()]);
  return { tarifas, conTarifa: paquetes.map((p) => ({ ...p, tarifa: tarifaDePaquete(p.agencia, tarifas, aliados) })) };
}

export interface TotalesFactura {
  pesoTotalLb: number;
  totalFlete: number;
  totalArancel: number;
  subtotal: number;
  totalIva: number;
  totalGeneral: number;
}

export interface ItemTarifado {
  pesoLb: number;
  fleteLb: number;
  arancelLb: number;
}

const r2 = (n: number) => parseFloat(n.toFixed(2));

/**
 * Las líneas por libra que van a Contifico: una de flete y una de arancel por
 * cada precio distinto. Con todas las cajas a la misma tarifa son dos líneas,
 * como siempre; si se mezcla un aliado con precio especial, se separan.
 */
export function agruparLineas(items: ItemTarifado[]) {
  const sumar = (precioDe: (i: ItemTarifado) => number) => {
    const grupos = new Map<number, number>();
    for (const i of items) {
      const precio = precioDe(i);
      grupos.set(precio, (grupos.get(precio) ?? 0) + (Number(i.pesoLb) || 0));
    }
    return [...grupos].map(([precio, libras]) => ({ precio, libras: r2(libras), total: r2(libras * precio) }));
  };
  return { flete: sumar((i) => i.fleteLb), arancel: sumar((i) => i.arancelLb) };
}

/** Single source of truth for the tariff maths, shared by preview and emission. */
export function calcularTotalesItems(items: ItemTarifado[], iva: number = IVA): TotalesFactura {
  const pesoTotalLb = items.reduce((sum, i) => sum + (Number(i.pesoLb) || 0), 0);
  const { flete, arancel } = agruparLineas(items);
  const totalFlete = r2(flete.reduce((s, l) => s + l.total, 0));
  const totalArancel = r2(arancel.reduce((s, l) => s + l.total, 0));
  const subtotal = r2(totalFlete + totalArancel);
  // Only the freight line carries IVA, matching the Contifico item breakdown.
  const totalIva = r2(totalFlete * iva);
  const totalGeneral = r2(subtotal + totalIva);
  return { pesoTotalLb, totalFlete, totalArancel, subtotal, totalIva, totalGeneral };
}

/** Todas las cajas a una misma tarifa (la base, si no se indica otra). */
export function calcularTotales(
  pesos: number[],
  iva: number = IVA,
  tarifa: { fleteLb: number; arancelLb: number } = TARIFAS_BASE_DEFECTO
): TotalesFactura {
  return calcularTotalesItems(pesos.map((pesoLb) => ({ pesoLb, ...tarifa })), iva);
}

/** Totales de una selección con la tarifa de cada caja, para la vista previa del counter. */
export async function previewTotales(paqueteIds: string[]) {
  const paquetes = await models.paquetes.find({ _id: { $in: paqueteIds } }).select("pesoLb agencia").lean();
  const { tarifas, conTarifa } = await tarifasDePaquetes(paquetes);
  const totales = calcularTotalesItems(conTarifa.map((p) => ({ pesoLb: p.pesoLb || 0, ...p.tarifa })), tarifas.iva);
  return { totales, tarifas };
}

// ---------------------------------------------------------------------------
// Identificación ecuatoriana
// ---------------------------------------------------------------------------

const soloDigitos = (s: unknown) => String(s ?? "").replace(/\D+/g, "");

function provinciaValida(id: string) {
  const p = Number(id.slice(0, 2));
  return (p >= 1 && p <= 24) || p === 30;
}

/** Cédula: módulo 10 con pesos 2,1,2,1… sobre los 9 primeros dígitos. */
export function cedulaValida(raw: string): boolean {
  const id = soloDigitos(raw);
  if (id.length !== 10 || !provinciaValida(id) || Number(id[2]) > 5) return false;
  let suma = 0;
  for (let i = 0; i < 9; i++) {
    let v = Number(id[i]) * (i % 2 === 0 ? 2 : 1);
    if (v > 9) v -= 9;
    suma += v;
  }
  const verificador = (10 - (suma % 10)) % 10;
  return verificador === Number(id[9]);
}

/**
 * RUC: persona natural (cédula válida + 001), sociedad pública (3er dígito 6,
 * sufijo 0001) o privada (9, sufijo 001). A las sociedades no se les aplica el
 * módulo 11 clásico: el SRI dejó de asignar RUCs con ese dígito verificador y
 * el propio RUC de Courier Box (0993388549001) no lo cumple. Formato y sufijo
 * bastan; si el número no existe, el SRI lo rechaza al autorizar.
 */
export function rucValido(raw: string): boolean {
  const id = soloDigitos(raw);
  if (id === RUC_CONSUMIDOR_FINAL) return true;
  if (id.length !== 13 || !provinciaValida(id)) return false;
  const tercer = Number(id[2]);
  if (tercer < 6) return cedulaValida(id.slice(0, 10)) && id.slice(10) === "001";
  if (tercer === 6) return id.slice(9) === "0001";
  if (tercer === 9) return id.slice(10) === "001";
  return false;
}

export function identificacionValida(raw: string): boolean {
  const id = soloDigitos(raw);
  return id.length === 13 ? rucValido(id) : cedulaValida(id);
}

// ---------------------------------------------------------------------------
// Datos faltantes
// ---------------------------------------------------------------------------

export interface DatoFaltante {
  campo: "cedulaRuc" | "nombreOficial" | "email" | "telefono" | "direccion";
  mensaje: string;
  /** Sin esto el SRI rechaza o Contifico no acepta; lo demás sólo mejora la factura. */
  requerido: boolean;
}

export interface ClienteFacturable {
  id: string;
  nombreOficial: string;
  cedulaRuc: string;
  email: string;
  telefono: string;
  direccion: string;
  codigoCasillero: string;
}

/**
 * Lo que le falta al cliente para que la factura salga y el SRI la autorice.
 * La identificación manda: sin cédula o RUC válido sólo queda consumidor final,
 * y eso el SRI lo admite únicamente hasta $50.
 */
export function validarClienteParaFactura(
  cliente: Partial<ClienteFacturable>,
  totalGeneral: number
): { faltantes: DatoFaltante[]; consumidorFinalPosible: boolean; listo: boolean } {
  const faltantes: DatoFaltante[] = [];
  const id = soloDigitos(cliente.cedulaRuc);
  const consumidorFinalPosible = totalGeneral <= TOPE_CONSUMIDOR_FINAL;

  if (!id) {
    faltantes.push({
      campo: "cedulaRuc",
      requerido: true,
      mensaje: consumidorFinalPosible
        ? "Sin cédula o RUC. Puedes facturar a consumidor final porque el total no pasa de $50, o completar la identificación."
        : `Sin cédula o RUC. El SRI no admite consumidor final por más de $${TOPE_CONSUMIDOR_FINAL}.`,
    });
  } else if (!identificacionValida(id)) {
    faltantes.push({
      campo: "cedulaRuc",
      requerido: true,
      mensaje: `"${cliente.cedulaRuc}" no es una cédula ni un RUC válido. Corrígelo o el SRI rechaza la factura.`,
    });
  }

  if (!String(cliente.nombreOficial ?? "").trim()) {
    faltantes.push({ campo: "nombreOficial", requerido: true, mensaje: "Sin nombre o razón social." });
  }

  const email = String(cliente.email ?? "").trim();
  if (!email) {
    faltantes.push({ campo: "email", requerido: false, mensaje: "Sin correo: la factura no le llegará por email." });
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    faltantes.push({ campo: "email", requerido: false, mensaje: `"${email}" no parece un correo válido.` });
  }

  if (!soloDigitos(cliente.telefono)) {
    faltantes.push({ campo: "telefono", requerido: false, mensaje: "Sin teléfono para avisarle por WhatsApp." });
  }

  if (!String(cliente.direccion ?? "").trim()) {
    faltantes.push({ campo: "direccion", requerido: false, mensaje: "Sin dirección; el RIDE sale sin ella." });
  }

  return { faltantes, consumidorFinalPosible, listo: !faltantes.some((f) => f.requerido) };
}

export function clienteFacturable(c: any): ClienteFacturable {
  return {
    id: String(c?._id ?? ""),
    nombreOficial: String(c?.nombreOficial ?? ""),
    cedulaRuc: String(c?.cedulaRuc ?? ""),
    email: String(c?.email ?? ""),
    telefono: String(c?.telefono ?? ""),
    direccion: String(c?.direccion ?? ""),
    codigoCasillero: String(c?.codigoCasillero ?? ""),
  };
}

// ---------------------------------------------------------------------------
// Perfiles de facturación (a quién se factura)
// ---------------------------------------------------------------------------

export const PERFIL_PRINCIPAL = "principal";

export interface PerfilFacturacion {
  id: string;
  etiqueta: string;
  identificacion: string;
  razonSocial: string;
  email: string;
  telefono: string;
  direccion: string;
  principal: boolean;
}

function perfilPrincipalDe(c: any): PerfilFacturacion {
  return {
    id: PERFIL_PRINCIPAL,
    etiqueta: "Datos del cliente",
    identificacion: String(c?.cedulaRuc ?? ""),
    razonSocial: String(c?.nombreOficial ?? ""),
    email: String(c?.email ?? ""),
    telefono: String(c?.telefono ?? ""),
    direccion: String(c?.direccion ?? ""),
    principal: true,
  };
}

export function perfilesDe(c: any): PerfilFacturacion[] {
  const extras = (Array.isArray(c?.perfilesFacturacion) ? c.perfilesFacturacion : []).map((p: any) => ({
    id: String(p._id),
    etiqueta: String(p.etiqueta ?? ""),
    identificacion: String(p.identificacion ?? ""),
    razonSocial: String(p.razonSocial ?? ""),
    email: String(p.email ?? ""),
    telefono: String(p.telefono ?? ""),
    direccion: String(p.direccion ?? ""),
    principal: false,
  }));
  return [perfilPrincipalDe(c), ...extras];
}

/** Los datos con los que sale la factura, según el perfil elegido (principal si no se indica). */
export function datosSegunPerfil(c: any, perfilId?: string): { datos: ClienteFacturable; perfil: PerfilFacturacion } | null {
  const perfiles = perfilesDe(c);
  const perfil = perfiles.find((p) => p.id === (perfilId || PERFIL_PRINCIPAL));
  if (!perfil) return null;
  const base = clienteFacturable(c);
  return {
    perfil,
    datos: {
      ...base,
      nombreOficial: perfil.razonSocial || base.nombreOficial,
      cedulaRuc: perfil.identificacion,
      email: perfil.email,
      telefono: perfil.telefono,
      direccion: perfil.direccion,
    },
  };
}

export async function listarPerfiles(clienteId: string): Promise<{ exito: true; perfiles: PerfilFacturacion[] } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(clienteId)) return { exito: false, error: "Cliente inválido" };
  const c = await models.masterClientes.findById(clienteId).lean();
  if (!c) return { exito: false, error: "Cliente no encontrado" };
  return { exito: true, perfiles: perfilesDe(c) };
}

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function limpiarPerfil(datos: Partial<Omit<PerfilFacturacion, "id" | "principal">>): { ok: true; valor: Omit<PerfilFacturacion, "id" | "principal"> } | { ok: false; error: string } {
  const identificacion = soloDigitos(datos.identificacion);
  if (identificacion && !identificacionValida(identificacion)) return { ok: false, error: "Esa cédula o RUC no es válido." };
  const razonSocial = String(datos.razonSocial ?? "").trim();
  if (!razonSocial) return { ok: false, error: "El nombre o razón social no puede quedar vacío." };
  const email = String(datos.email ?? "").trim().toLowerCase();
  if (email && !EMAIL_RX.test(email)) return { ok: false, error: `"${email}" no es un correo válido. Revísalo o déjalo vacío.` };
  return {
    ok: true,
    valor: {
      etiqueta: String(datos.etiqueta ?? "").trim().slice(0, 60),
      identificacion,
      razonSocial,
      email,
      telefono: String(datos.telefono ?? "").trim(),
      direccion: String(datos.direccion ?? "").trim(),
    },
  };
}

/**
 * Crea o edita un perfil de facturación. `perfilId` vacío crea uno nuevo;
 * "principal" edita los datos del propio cliente.
 */
export async function guardarPerfil(
  clienteId: string,
  perfilId: string | null,
  datos: Partial<Omit<PerfilFacturacion, "id" | "principal">>
): Promise<{ exito: true; perfil: PerfilFacturacion; perfiles: PerfilFacturacion[] } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(clienteId)) return { exito: false, error: "Cliente inválido" };
  const limpio = limpiarPerfil(datos);
  if (!limpio.ok) return { exito: false, error: limpio.error };
  const v = limpio.valor;

  if (!perfilId || perfilId === PERFIL_PRINCIPAL) {
    const r = await completarDatosCliente(clienteId, {
      nombreOficial: v.razonSocial,
      cedulaRuc: v.identificacion,
      email: v.email,
      telefono: v.telefono,
      direccion: v.direccion,
    });
    if (!r.exito) return r;
    if (perfilId === PERFIL_PRINCIPAL) {
      const c = await models.masterClientes.findById(clienteId).lean();
      const perfiles = perfilesDe(c);
      return { exito: true, perfil: perfiles[0]!, perfiles };
    }
  }

  if (perfilId && perfilId !== PERFIL_PRINCIPAL) {
    if (!mongoose.isValidObjectId(perfilId)) return { exito: false, error: "Perfil inválido" };
    const r = await models.masterClientes.updateOne(
      { _id: clienteId, "perfilesFacturacion._id": perfilId },
      { $set: { "perfilesFacturacion.$": { _id: new mongoose.Types.ObjectId(perfilId), ...v } } }
    );
    if (!r.matchedCount) return { exito: false, error: "Ese perfil ya no existe" };
    const c = await models.masterClientes.findById(clienteId).lean();
    const perfiles = perfilesDe(c);
    return { exito: true, perfil: perfiles.find((p) => p.id === perfilId)!, perfiles };
  }

  // perfilId vacío: nuevo perfil alterno
  const nuevoId = new mongoose.Types.ObjectId();
  const r = await models.masterClientes.updateOne({ _id: clienteId }, { $push: { perfilesFacturacion: { _id: nuevoId, ...v } } });
  if (!r.matchedCount) return { exito: false, error: "Cliente no encontrado" };
  const c = await models.masterClientes.findById(clienteId).lean();
  const perfiles = perfilesDe(c);
  return { exito: true, perfil: perfiles.find((p) => p.id === String(nuevoId))!, perfiles };
}

export async function eliminarPerfil(clienteId: string, perfilId: string): Promise<{ exito: true; perfiles: PerfilFacturacion[] } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(clienteId) || !mongoose.isValidObjectId(perfilId)) return { exito: false, error: "Perfil inválido" };
  await models.masterClientes.updateOne({ _id: clienteId }, { $pull: { perfilesFacturacion: { _id: new mongoose.Types.ObjectId(perfilId) } } });
  const c = await models.masterClientes.findById(clienteId).lean();
  if (!c) return { exito: false, error: "Cliente no encontrado" };
  return { exito: true, perfiles: perfilesDe(c) };
}

/**
 * Completa los datos de facturación del cliente desde el counter. La cédula o
 * RUC se valida como lo hará el SRI, y no puede pertenecer a otro cliente.
 */
export async function completarDatosCliente(
  id: string,
  datos: Partial<Pick<ClienteFacturable, "nombreOficial" | "cedulaRuc" | "email" | "telefono" | "direccion">>
): Promise<{ exito: true; cliente: ClienteFacturable } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(id)) return { exito: false, error: "Cliente inválido" };
  const set: Record<string, string> = {};

  if (datos.cedulaRuc !== undefined) {
    const idn = soloDigitos(datos.cedulaRuc);
    if (idn && !identificacionValida(idn)) return { exito: false, error: "Esa cédula o RUC no es válido." };
    if (idn) {
      const otro = await models.masterClientes.findOne({ cedulaRuc: idn, _id: { $ne: id } }).lean();
      if (otro) {
        return { exito: false, error: `Esa cédula/RUC ya pertenece a ${(otro as any).nombreOficial} (${(otro as any).codigoCasillero}).` };
      }
    }
    set.cedulaRuc = idn;
  }
  if (datos.nombreOficial !== undefined) {
    const n = String(datos.nombreOficial).trim();
    if (!n) return { exito: false, error: "El nombre no puede quedar vacío." };
    set.nombreOficial = n;
  }
  if (datos.email !== undefined) {
    const email = String(datos.email).trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return { exito: false, error: `"${email}" no es un correo válido. Revísalo o déjalo vacío.` };
    }
    set.email = email;
  }
  if (datos.telefono !== undefined) set.telefono = String(datos.telefono).trim();
  if (datos.direccion !== undefined) set.direccion = String(datos.direccion).trim();

  const actualizado = await models.masterClientes.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
  if (!actualizado) return { exito: false, error: "Cliente no encontrado" };
  return { exito: true, cliente: clienteFacturable(actualizado) };
}

// ---------------------------------------------------------------------------
// Facturables y emisión
// ---------------------------------------------------------------------------

/**
 * Packages the counter can invoice right now: already validated, still without
 * an invoice, and attached to a master client.
 */
export async function listarFacturables(q: string) {
  const term = (q ?? "").trim();
  const tarifas = await obtenerTarifas();

  // Sin búsqueda, el counter ve lo último que entró y sigue sin factura: para
  // elegir una caja no hace falta saber de antemano qué escribir.
  if (term.length < 2) {
    const paquetes = await models.paquetes
      .find({ estado: { $in: ["importado", "validado", "pendiente_validacion"] }, facturaId: null, masterClienteId: { $ne: null } })
      .populate("masterClienteId", "nombreOficial cedulaRuc email telefono direccion codigoCasillero")
      .sort({ createdAt: -1 })
      .limit(60)
      .lean();
    return { paquetes: (await tarifasDePaquetes(paquetes)).conTarifa, tarifas };
  }

  const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  // También por casillero o nombre oficial del cliente: es como el counter
  // llega desde Ingreso de carga ("Facturar" trae el casillero), y como busca
  // cuando el manifiesto escribió el nombre distinto al registrado.
  const clientes = await models.masterClientes
    .find({ $or: [{ codigoCasillero: rx }, { nombreOficial: rx }] })
    .select("_id")
    .limit(50)
    .lean();
  const clienteIds = clientes.map((c) => c._id);
  const paquetes = await models.paquetes
    .find({
      estado: { $in: ["importado", "validado", "pendiente_validacion"] },
      facturaId: null,
      masterClienteId: { $ne: null },
      $or: [
        { wr: rx },
        { sh: rx },
        { trackingOriginal: rx },
        { consigneeNombre: rx },
        { consigneeLimpio: rx },
        ...(clienteIds.length ? [{ masterClienteId: { $in: clienteIds } }] : []),
      ],
    })
    .populate("masterClienteId", "nombreOficial cedulaRuc email telefono direccion codigoCasillero")
    .sort({ createdAt: -1 })
    .limit(60)
    .lean();

  return { paquetes: (await tarifasDePaquetes(paquetes)).conTarifa, tarifas };
}

export async function cargarSeleccion(paqueteIds: string[]) {
  const paquetes = await models.paquetes.find({ _id: { $in: paqueteIds } }).lean();
  if (!paquetes.length) return { error: "No se encontraron paquetes" as const };

  const masterId = paquetes[0].masterClienteId;
  for (const p of paquetes) {
    if (p.masterClienteId?.toString() !== masterId?.toString()) {
      return { error: "Todos los paquetes deben pertenecer al mismo cliente" as const };
    }
  }
  const cliente = masterId ? await models.masterClientes.findById(masterId).lean() : null;
  if (!cliente) return { error: "Cliente no encontrado" as const };

  const { tarifas, conTarifa } = await tarifasDePaquetes(paquetes);
  const items = conTarifa.map((p) => ({ pesoLb: p.pesoLb || 0, fleteLb: p.tarifa.fleteLb, arancelLb: p.tarifa.arancelLb }));
  return { paquetes, cliente, tarifas, items, totales: calcularTotalesItems(items, tarifas.iva) };
}

/** Lo que el counter necesita ver antes de emitir: cliente, totales y qué falta. */
export async function validarSeleccion(paqueteIds: string[], perfilId?: string) {
  const sel = await cargarSeleccion(paqueteIds);
  if ("error" in sel) return { exito: false as const, error: String(sel.error) };
  const resuelto = datosSegunPerfil(sel.cliente, perfilId);
  if (!resuelto) return { exito: false as const, error: "Ese perfil de facturación ya no existe" };
  const cliente = resuelto.datos;
  const yaFacturado = sel.paquetes.filter((p) => p.facturaId);
  const validacion = validarClienteParaFactura(cliente, sel.totales.totalGeneral);
  return {
    exito: true as const,
    cliente,
    perfilId: resuelto.perfil.id,
    perfiles: perfilesDe(sel.cliente),
    totales: sel.totales,
    tarifas: sel.tarifas,
    ...validacion,
    listo: validacion.listo && yaFacturado.length === 0,
    yaFacturados: yaFacturado.map((p) => p.wr || p.sh || String(p._id)),
  };
}

export interface FacturaEmitida {
  facturaId: string;
  numeroFactura: string;
  estadoSri: EstadoSri;
  autorizacionSri: string;
  pdfUrl: string;
  xmlUrl: string;
  mensajeSri: string;
  totalGeneral: number;
  clienteNombre: string;
}

export function resumenFactura(f: any, clienteNombre: string): FacturaEmitida {
  return {
    facturaId: String(f._id),
    numeroFactura: f.numeroFactura,
    estadoSri: f.estadoSri,
    autorizacionSri: f.autorizacionSri,
    pdfUrl: f.pdfUrl,
    xmlUrl: f.xmlUrl,
    mensajeSri: f.mensajeSri,
    totalGeneral: f.totalGeneral,
    clienteNombre,
  };
}

/**
 * A quién sale la factura (perfil elegido) y si el SRI la aceptaría: sin
 * identificación sólo cabe consumidor final, y hasta el tope.
 */
export function prepararReceptor(
  cliente: any,
  totalGeneral: number,
  opciones: { consumidorFinal?: boolean; perfilId?: string }
):
  | { exito: true; resuelto: { datos: ClienteFacturable; perfil: PerfilFacturacion }; datos: ClienteFacturable; usaConsumidorFinal: boolean }
  | { exito: false; error: string; faltantes?: DatoFaltante[]; consumidorFinalPosible?: boolean } {
  const resuelto = datosSegunPerfil(cliente, opciones.perfilId);
  if (!resuelto) return { exito: false, error: "Ese perfil de facturación ya no existe. Elige otro." };
  const datos = resuelto.datos;
  const validacion = validarClienteParaFactura(datos, totalGeneral);
  const usaConsumidorFinal = Boolean(opciones.consumidorFinal) && !soloDigitos(datos.cedulaRuc);
  if (usaConsumidorFinal && !validacion.consumidorFinalPosible) {
    return { exito: false, error: `El SRI no admite consumidor final por más de $${TOPE_CONSUMIDOR_FINAL}. Completa la cédula o RUC.` };
  }
  const requeridos = validacion.faltantes.filter((f) => f.requerido && !(usaConsumidorFinal && f.campo === "cedulaRuc"));
  if (requeridos.length) {
    return {
      exito: false,
      error: "Faltan datos del cliente para facturar.",
      faltantes: validacion.faltantes,
      consumidorFinalPosible: validacion.consumidorFinalPosible,
    };
  }
  return { exito: true, resuelto, datos, usaConsumidorFinal };
}

/**
 * Emite la factura electrónica. Antes se guardaba la factura y se marcaban los
 * paquetes como facturados aunque Contifico hubiera fallado, con un número
 * TEMP-…; ahora, si Contifico no la acepta, no queda nada a medias.
 */
export async function facturarPaquetes(
  paqueteIds: string[],
  opciones: { consumidorFinal?: boolean; perfilId?: string } = {}
): Promise<
  | { exito: true; factura: FacturaEmitida }
  | { exito: false; error: string; faltantes?: DatoFaltante[]; consumidorFinalPosible?: boolean }
> {
  const sel = await cargarSeleccion(paqueteIds);
  if ("error" in sel) return { exito: false, error: String(sel.error) };
  const { paquetes, cliente, totales, tarifas, items } = sel;

  if (paquetes.some((p) => p.facturaId)) {
    return { exito: false, error: "Alguno de esos paquetes ya tiene factura. Actualiza la búsqueda." };
  }

  const receptor = prepararReceptor(cliente, totales.totalGeneral, opciones);
  if (!receptor.exito) return receptor;
  const { resuelto, datos, usaConsumidorFinal } = receptor;

  const { pesoTotalLb: pesoTotal, totalFlete, totalArancel, totalIva, totalGeneral } = totales;
  const lineas = agruparLineas(items);
  const referencias = paquetes.map((p) => p.wr || p.sh || p.trackingOriginal).filter(Boolean);
  const descripcion = [
    `${pesoTotal.toFixed(2)} lb · ${paquetes.length} paquete(s)`,
    referencias.join(", "),
    `Casillero ${datos.codigoCasillero}`,
  ].join("\n");

  const emision: EmisionResult = await contificoService.emitirFactura({
    cliente: {
      identificacion: usaConsumidorFinal ? RUC_CONSUMIDOR_FINAL : datos.cedulaRuc,
      razonSocial: datos.nombreOficial,
      email: datos.email,
      telefono: datos.telefono,
      direccion: datos.direccion,
    },
    lineas: [
      ...lineas.flete.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_FLETE, cantidad: l.libras, precio: l.precio, porcentajeIva: tarifas.ivaPorcentaje })),
      ...lineas.arancel.map((l) => ({ codigoProducto: env.CONTIFICO_PRODUCTO_ARANCEL, cantidad: l.libras, precio: l.precio, porcentajeIva: 0 })),
    ],
    descripcion,
  });

  if (!emision.exito) {
    return { exito: false, error: `Contifico rechazó la factura: ${emision.error}` };
  }

  const factura = await models.facturas.create({
    numeroFactura: emision.numero,
    contificoId: emision.id,
    autorizacionSri: emision.autorizacion,
    estadoSri: emision.estadoSri,
    mensajeSri: emision.mensaje,
    autorizadaEn: emision.estadoSri === "autorizado" ? new Date() : null,
    sriRevisadoEn: new Date(),
    masterClienteId: cliente._id,
    facturadoA: {
      perfilId: resuelto.perfil.id,
      identificacion: usaConsumidorFinal ? RUC_CONSUMIDOR_FINAL : datos.cedulaRuc,
      razonSocial: usaConsumidorFinal ? "Consumidor Final" : datos.nombreOficial,
      email: datos.email,
    },
    paquetes: paqueteIds,
    pesoTotalLb: pesoTotal,
    totalFlete,
    totalArancel,
    totalGeneral,
    iva: totalIva,
    pdfUrl: emision.urlRide,
    xmlUrl: emision.urlXml,
    contificoResponse: emision.raw || {},
    estado: "pendiente",
  });

  await models.paquetes.updateMany(
    { _id: { $in: paqueteIds } },
    { $set: { estado: "facturado", facturaId: factura._id } }
  );

  // Legacy CRM webhook: no-ops when its URL is unset, which it now is.
  enviarWebhookFactura({
    facturaId: factura._id.toString(),
    numeroFactura: factura.numeroFactura,
    totalAmount: factura.totalGeneral,
    pdfUrl: factura.pdfUrl,
    clienteNombre: datos.nombreOficial,
    clienteTelefono: datos.telefono,
    clienteEmail: datos.email,
    codigoCasillero: datos.codigoCasillero,
  }).catch((err) => logger.error("[facturacion] webhook error:", err));

  // The real channel: the shared ledger, so the invoice reaches the client by
  // email and leaves a ready-to-send WhatsApp message like every other event.
  if (datos.email || datos.telefono) {
    createAndSendNotification({
      evento: "factura_emitida",
      destinatario: datos.email,
      destinatarioTelefono: datos.telefono,
      destinatarioNombre: datos.nombreOficial,
      operacionTipo: "factura",
      operacionId: factura._id.toString(),
      payload: {
        to: datos.email,
        clienteNombre: datos.nombreOficial,
        numeroFactura: factura.numeroFactura,
        codigoCasillero: datos.codigoCasillero,
        pesoTotalLb: pesoTotal,
        totalFlete,
        totalArancel,
        totalIva,
        totalGeneral: factura.totalGeneral,
        pdfUrl: factura.pdfUrl,
        paquetes: paquetes.map((p) => ({
          referencia: p.wr || p.sh || p.trackingOriginal,
          descripcion: p.contenido,
          pesoLb: p.pesoLb,
        })),
        portalUrl: `${env.FRONTEND_ORIGIN[0] ?? "https://courierboxlogistics.com"}/pagos`,
      },
    }).catch((err) => logger.error("[facturacion] notificación error:", err));
  }

  return { exito: true, factura: resumenFactura(factura, datos.nombreOficial) };
}

/**
 * Vuelve a preguntar a Contifico cómo va la factura en el SRI y, si sigue sin
 * enviarse, la reenvía. Sirve para el botón "Actualizar estado" y para las que
 * quedaron en proceso cuando se emitieron.
 */
export async function sincronizarFacturaSri(facturaId: string): Promise<{ exito: true; factura: FacturaEmitida } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(facturaId)) return { exito: false, error: "Factura inválida" };
  const factura = await models.facturas.findById(facturaId);
  if (!factura) return { exito: false, error: "Factura no encontrada" };
  if (!factura.contificoId) return { exito: false, error: "Esta factura no se emitió en Contifico." };

  try {
    let doc = await contificoService.consultarDocumento(factura.contificoId);
    if (doc.estadoSri === "sin_enviar" || doc.estadoSri === "rechazado") {
      await contificoService.enviarSri(factura.contificoId);
      doc = await contificoService.consultarDocumento(factura.contificoId);
    }
    aplicarDocumento(factura, doc);
    await factura.save();
    const cliente = await models.masterClientes.findById(factura.masterClienteId).select("nombreOficial").lean();
    return { exito: true, factura: resumenFactura(factura, String((cliente as any)?.nombreOficial ?? "")) };
  } catch (err: any) {
    factura.estadoSri = "error";
    factura.mensajeSri = String(err?.message ?? err);
    factura.sriRevisadoEn = new Date();
    await factura.save();
    return { exito: false, error: factura.mensajeSri };
  }
}

function aplicarDocumento(factura: IFactura, doc: Awaited<ReturnType<typeof contificoService.consultarDocumento>>) {
  factura.estadoSri = doc.estadoSri;
  factura.mensajeSri = doc.mensaje;
  factura.autorizacionSri = doc.autorizacion || factura.autorizacionSri;
  factura.pdfUrl = doc.urlRide || factura.pdfUrl;
  factura.xmlUrl = doc.urlXml || factura.xmlUrl;
  if (doc.numero) factura.numeroFactura = doc.numero;
  factura.sriRevisadoEn = new Date();
  if (doc.estadoSri === "autorizado" && !factura.autorizadaEn) factura.autorizadaEn = new Date();
}

/** Al confirmar el pago, el cobro también queda en Contifico; si falla no bloquea. */
export async function registrarCobroContifico(factura: IFactura): Promise<void> {
  if (!factura.contificoId) return;
  const forma = /efectivo|cash/i.test(factura.referenciaPago) ? "EF" : "TRA";
  await contificoService.registrarCobro(factura.contificoId, {
    forma,
    monto: factura.totalGeneral,
    comprobante: factura.referenciaPago,
  });
}

/** Estados desde los que se puede anular: lo cobrado se devuelve primero, no se anula. */
const ANULABLES = new Set(["pendiente", "verificando"]);

/**
 * Anula una factura dentro del sistema y deja sus cajas otra vez pendientes de
 * facturar, como "Anular" en la plataforma anterior. No toca el SRI: una
 * factura autorizada se anula en el portal del SRI (o en Contifico), y el
 * counter lo ve advertido en la pantalla antes de confirmar.
 */
export async function anularFactura(
  facturaId: string,
  motivo: string,
  userId?: string
): Promise<{ exito: true; factura: IFactura; paquetesLiberados: number } | { exito: false; error: string; status: number }> {
  if (!mongoose.isValidObjectId(facturaId)) return { exito: false, error: "Factura inválida", status: 400 };
  const razon = String(motivo ?? "").trim();
  if (razon.length < 5) return { exito: false, error: "Escribe el motivo de la anulación.", status: 400 };

  const factura = await models.facturas.findById(facturaId);
  if (!factura) return { exito: false, error: "Factura no encontrada", status: 404 };
  if (factura.estado === "anulada") return { exito: false, error: "Esa factura ya está anulada.", status: 409 };
  if (!ANULABLES.has(factura.estado)) {
    return { exito: false, error: "La factura ya está pagada. Registra la devolución del pago antes de anularla.", status: 409 };
  }

  if ((factura.pagado || 0) > 0 || (factura.porVerificar || 0) > 0) {
    return { exito: false, error: "La factura tiene pagos registrados. Devuelve o anula esos pagos antes de anularla.", status: 409 };
  }

  const entregadas = await models.paquetes.countDocuments({ facturaId: factura._id, estado: "despachado" });
  if (entregadas > 0) {
    return { exito: false, error: `${entregadas} caja(s) de esta factura ya se entregaron. Anula primero el retiro en el counter.`, status: 409 };
  }

  // Condición en el update: si dos personas anulan a la vez, sólo una gana.
  const anulada = await models.facturas.findOneAndUpdate(
    { _id: factura._id, estado: { $in: ["pendiente", "verificando"] as EstadoFactura[] } },
    {
      $set: {
        estado: "anulada",
        anuladaMotivo: razon.slice(0, 300),
        anuladaPor: userId && mongoose.isValidObjectId(userId) ? new mongoose.Types.ObjectId(userId) : null,
        anuladaEn: new Date(),
      },
    },
    { new: true }
  );
  if (!anulada) return { exito: false, error: "La factura cambió de estado. Actualiza y vuelve a intentar.", status: 409 };

  const liberados = await models.paquetes.updateMany(
    { facturaId: factura._id },
    { $set: { estado: "validado", facturaId: null } }
  );

  logger.info("[facturacion] factura anulada", { factura: anulada.numeroFactura, motivo: razon, paquetes: liberados.modifiedCount });
  return { exito: true, factura: anulada, paquetesLiberados: liberados.modifiedCount };
}
