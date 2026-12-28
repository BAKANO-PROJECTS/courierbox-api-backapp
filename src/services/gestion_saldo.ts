type Venta = { tipoServicio?: string; costoVenta?: number; valorTotal?: number; cobrarValorTotal?: boolean; valorReserva?: number; valorPagado?: number };

// Las compras anteriores al cambio se liquidaron sobre el costo registrado.
export function baseVenta(g: Venta): number {
  if (g.cobrarValorTotal) return Number(g.valorTotal || 0);
  return g.tipoServicio !== "logistica" && Number(g.costoVenta) > 0 ? Number(g.costoVenta) : Number(g.valorTotal || 0);
}

export function saldoGestion(g: Venta): number {
  const cents = (n = 0) => Math.round(Number(n) * 100);
  return Math.max(0, cents(baseVenta(g)) - cents(g.valorReserva) - cents(g.valorPagado)) / 100;
}

const base = {
  $cond: [
    { $and: [
      { $ne: ["$cobrarValorTotal", true] },
      { $ne: ["$tipoServicio", "logistica"] },
      { $gt: [{ $ifNull: ["$costoVenta", 0] }, 0] },
    ] },
    "$costoVenta",
    "$valorTotal",
  ],
};
const recibido = { $add: [{ $ifNull: ["$valorReserva", 0] }, { $ifNull: ["$valorPagado", 0] }] };
export const SALDO_GESTION_EXPR = { $max: [0, { $round: [{ $subtract: [base, recibido] }, 2] }] };
export const COBRADO_GESTION_EXPR = { $min: [base, recibido] };
