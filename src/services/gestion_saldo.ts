const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * What the client still owes. The reserva is money already handed over when the
 * gestión is created (the receipt the client gets already reads total − reserva),
 * but it never reached `valorPagado`, so every saldo kept charging it again.
 * `valorPagado` stays the sum of abonos; the reserva is subtracted here, once.
 */
export function saldoGestion(g: { valorTotal?: number; valorReserva?: number; valorPagado?: number }): number {
  return Math.max(0, round2(Number(g.valorTotal || 0) - Number(g.valorReserva || 0) - Number(g.valorPagado || 0)));
}

/** Same as `saldoGestion`, for aggregation pipelines. */
export const SALDO_GESTION_EXPR = {
  $max: [0, { $subtract: ["$valorTotal", { $add: [{ $ifNull: ["$valorReserva", 0] }, { $ifNull: ["$valorPagado", 0] }] }] }],
};

/** Money received on a gestión: the reserva plus every abono, capped at the total. */
export const COBRADO_GESTION_EXPR = {
  $min: ["$valorTotal", { $add: [{ $ifNull: ["$valorReserva", 0] }, { $ifNull: ["$valorPagado", 0] }] }],
};
