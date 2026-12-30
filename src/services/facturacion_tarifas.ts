import { models } from "../models/index";
import { IVA_PORCENTAJE_DEFECTO, obtenerIvaPorcentaje, obtenerTarifasBase, TARIFAS_BASE_DEFECTO } from "./configuracion_facturacion.service";
import { aliadoDeAgencia, aliadosParaTarifas, type AliadoDatos } from "./aliados.service";

/** Sólo como respaldo; el vigente sale de la configuración global. */
const IVA = IVA_PORCENTAJE_DEFECTO / 100;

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
  cantidad?: number;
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
  const sumar = (precioDe: (i: ItemTarifado) => number, porFlete: boolean) => {
    const grupos = new Map<number, number>();
    for (const i of items) {
      const precio = precioDe(i);
      const cantidad = porFlete ? i.cantidad ?? i.pesoLb : i.pesoLb;
      grupos.set(precio, (grupos.get(precio) ?? 0) + (Number(cantidad) || 0));
    }
    return [...grupos].map(([precio, libras]) => ({ precio, libras: r2(libras), total: r2(libras * precio) }));
  };
  return { flete: sumar((i) => i.fleteLb, true), arancel: sumar((i) => i.arancelLb, false) };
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
