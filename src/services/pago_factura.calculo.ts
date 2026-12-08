/**
 * Cuentas de los pagos de factura, sin base de datos: qué está pagado, qué
 * queda pendiente y en qué estado queda la factura. Todo lo que muta usa esto.
 */
import type { EstadoFactura } from "../models/factura.model";
import type { EstadoPagoFactura } from "../models/pago_factura.model";

export const redondear = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Medio centavo: lo que separa "pagada" de "le falta un centavo" sin errores de coma flotante. */
const TOLERANCIA = 0.005;

export interface FacturaSaldo {
  totalGeneral: number;
  estado: EstadoFactura;
  pagado?: number;
  porVerificar?: number;
}

export interface AplicacionConEstado {
  monto: number;
  estado: EstadoPagoFactura;
}

export interface ResumenFactura {
  pagado: number;
  porVerificar: number;
  pendiente: number;
  estado: EstadoFactura;
}

/**
 * pagado/pendiente/estado de una factura a partir de lo que cada pago le aplica.
 * Una factura sin ningún pago conserva su estado (las que se pagaron antes de
 * que existieran los pagos siguen pagadas, sin migrar nada).
 */
export function resumenFactura(f: FacturaSaldo, aplicaciones: AplicacionConEstado[]): ResumenFactura {
  const total = redondear(f.totalGeneral);
  const suma = (estado: EstadoPagoFactura) =>
    redondear(aplicaciones.filter((a) => a.estado === estado).reduce((s, a) => s + (Number(a.monto) || 0), 0));
  const pagado = suma("verificado");
  const porVerificar = suma("por_verificar");

  if (!aplicaciones.length) {
    const pagadaAntes = f.estado === "pagada";
    return { pagado: pagadaAntes ? total : 0, porVerificar: 0, pendiente: pagadaAntes ? 0 : total, estado: f.estado };
  }
  const pendiente = Math.max(0, redondear(total - pagado));
  if (f.estado === "anulada" || f.estado === "cancelada") return { pagado, porVerificar, pendiente, estado: f.estado };
  const estado: EstadoFactura = pendiente <= TOLERANCIA ? "pagada" : porVerificar > 0 ? "verificando" : "pendiente";
  return { pagado, porVerificar, pendiente, estado };
}

/** Lo que todavía se le puede cobrar: el total menos lo verificado y lo que ya espera verificación. */
export function saldoDisponible(f: FacturaSaldo): number {
  if (f.estado === "pagada" || f.estado === "anulada" || f.estado === "cancelada") return 0;
  return Math.max(0, redondear(f.totalGeneral - (f.pagado || 0) - (f.porVerificar || 0)));
}

export interface FacturaParaPago extends FacturaSaldo {
  _id: unknown;
  masterClienteId: unknown;
  numeroFactura?: string;
}

/**
 * Valida cómo se reparte un pago entre facturas: todas existen, son del mismo
 * cliente y ninguna recibe más que su saldo. Devuelve el error o null.
 */
export function validarReparto(
  solicitadas: { facturaId: string; monto: number }[],
  facturas: FacturaParaPago[]
): string | null {
  if (!solicitadas.length) return "Elige al menos una factura";
  const ids = new Set<string>();
  let cliente: string | null = null;
  for (const s of solicitadas) {
    if (ids.has(s.facturaId)) return "Una factura aparece dos veces en el pago";
    ids.add(s.facturaId);
    const f = facturas.find((x) => String(x._id) === s.facturaId);
    if (!f) return "Una de las facturas no existe";
    const nombre = f.numeroFactura || "la factura";
    if (!Number.isFinite(s.monto) || s.monto <= 0) return `El monto para ${nombre} debe ser mayor a 0`;
    const clienteFactura = String(f.masterClienteId);
    if (cliente && cliente !== clienteFactura) return "Todas las facturas del pago deben ser del mismo cliente";
    cliente = clienteFactura;
    const saldo = saldoDisponible(f);
    if (redondear(s.monto) > saldo + TOLERANCIA) {
      return `El monto para ${nombre} ($${redondear(s.monto).toFixed(2)}) supera su pendiente ($${saldo.toFixed(2)})`;
    }
  }
  return null;
}
