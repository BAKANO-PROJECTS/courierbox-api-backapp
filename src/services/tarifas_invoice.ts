import type { ItemTarifado } from "./facturacion.service";

export type Tarifa = { nombre: string; fleteLb: number; arancelLb: number | null };
export type Cargo = ItemTarifado & import("./comisiones_envio").DatosEnvio & { paqueteId: string; nombre: string };

// null mantiene el arancel del aliado. Solo Canje inicia sin cobro.
export const iniciales: Tarifa[] = [
  { nombre: "Courier Categoría B", fleteLb: 5.99, arancelLb: null },
  { nombre: "Courier Express", fleteLb: 8.99, arancelLb: null },
  { nombre: "Importación Categoría C", fleteLb: 1, arancelLb: null },
  { nombre: "Especial unitario", fleteLb: 10, arancelLb: null },
  { nombre: "Canje", fleteLb: 0, arancelLb: 0 },
];

const importe = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100000 && Number(n.toFixed(2)) === n;

export function tarifaValida(t: any): t is Tarifa {
  return typeof t?.nombre === "string" && /^[^\x00-\x1F]{1,60}$/.test(t.nombre.trim())
    && importe(t.fleteLb) && (t.arancelLb === null || importe(t.arancelLb));
}

export function datosEnvio(l: Record<string, unknown>) {
  if (typeof l.servicio !== "string") return {};
  return {
    servicio: l.servicio,
    mercaderia: l.servicio === "prioritario" ? String(l.mercaderia ?? "") : "",
    detalleMercaderia: typeof l.detalleMercaderia === "string" ? l.detalleMercaderia.trim().slice(0, 200) : undefined,
  };
}

export function resolverCargos(raw: unknown, paquetes: { _id: unknown }[], items: ItemTarifado[]) {
  if (raw === undefined) return { ok: true as const, items, cargos: [] as Cargo[] };
  const error = { ok: false as const, error: "Revisa las tarifas y libras de cada caja seleccionada." };
  if (!Array.isArray(raw) || raw.length !== paquetes.length) return error;
  const porId = new Map<string, Cargo>();
  for (const c of raw) {
    if (!tarifaValida(c) || c.arancelLb === null || !("paqueteId" in c) || typeof c.paqueteId !== "string"
      || !("pesoLb" in c) || !importe(c.pesoLb) || c.pesoLb <= 0) return error;
    porId.set(c.paqueteId, {
      paqueteId: c.paqueteId, nombre: c.nombre.trim(), pesoLb: c.pesoLb,
      fleteLb: c.fleteLb, arancelLb: c.arancelLb,
      ...datosEnvio(c),
      ...("servicio" in c && typeof c.servicio === "string" && c.servicio.length > 0 && "cantidad" in c && c.cantidad !== undefined && { cantidad: Number(c.cantidad) }),
    });
  }
  const cargos: Cargo[] = [];
  for (const p of paquetes) {
    const cargo = porId.get(String(p._id));
    if (!cargo) return error;
    cargos.push(cargo);
  }
  return { ok: true as const, items: cargos, cargos };
}
