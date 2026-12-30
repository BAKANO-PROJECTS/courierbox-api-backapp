import { models } from "../models";
import type { IFactura } from "../models/factura.model";
import type { IPaquete } from "../models/paquete.model";
import { money } from "./contifico_payload";

type Caja = Pick<IPaquete, "_id" | "wr" | "pesoLb" | "consigneeLimpio" | "consigneeNombre" | "facturaId" | "estado" | "recepcionFecha">;
type Factura = Pick<IFactura, "_id" | "numeroFactura" | "paquetes" | "cargos" | "totalGeneral" | "iva" | "ivaPaquetes" | "lineas" | "descuentoPorcentaje" | "estado" | "createdAt">;
const centavos = (n: number) => Math.round(n * 100);

// Se reparte en el orden de TODA la factura, incluso entre recepciones.
// Redondear el acumulado mantiene el total exacto hasta el último centavo.
export function distribuirFactura(f: Factura, pesos: Map<string, number>) {
  const cargos = new Map(f.cargos?.map(c => [c.paqueteId, c]));
  const libres = (f.lineas ?? []).reduce((s, l) => {
    const bruto = money(l.cantidad * l.precioUnitario);
    return s + centavos(bruto) - centavos(money(bruto * (f.descuentoPorcentaje || 0) / 100));
  }, 0);
  const neto = Math.max(0, centavos(f.totalGeneral) - centavos(f.iva || 0) - libres);
  const ids = [...new Set(f.paquetes.map(String))];
  const estimado = ids.some(id => !cargos.has(id));
  const importes = ids.map(id => {
    const c = cargos.get(id);
    return !estimado && c ? (c.cantidad ?? c.pesoLb) * c.fleteLb + c.pesoLb * c.arancelLb : pesos.get(id) ?? 0;
  });
  const total = importes.reduce((a, b) => a + b, 0);
  // Solo el flete gravado participa en el IVA de las cajas. Nunca incluimos
  // el impuesto de líneas libres. Si falta el desglose histórico se indica.
  const iva = f.ivaPaquetes ?? (f.lineas?.some(l => l.gravaIva) && f.iva ? null : f.iva || 0);
  const gravados = ids.map((id, i) => {
    const c = cargos.get(id);
    return !estimado && c ? c.nombre === "Courier Categoría B" ? 0 : (c.cantidad ?? c.pesoLb) * c.fleteLb : importes[i];
  });
  const gravado = gravados.reduce((a, b) => a + b, 0);
  let suma = 0, anterior = 0, base = 0, ivaAnterior = 0;
  return new Map(ids.map((id, i) => {
    suma += importes[i];
    const acumulado = Math.round(neto * (total ? suma / total : (i + 1) / ids.length));
    const monto = (acumulado - anterior) / 100;
    anterior = acumulado;
    base += gravados[i];
    const ivaAcumulado = gravado ? Math.round(centavos(iva ?? 0) * base / gravado) : 0;
    const conIva = iva === null || (iva && !gravado) ? null : money(monto + (ivaAcumulado - ivaAnterior) / 100);
    ivaAnterior = ivaAcumulado;
    return [id, { monto, conIva, libras: cargos.get(id)?.pesoLb ?? pesos.get(id) ?? 0, estimado }];
  }));
}

export function contrastar(cajas: Caja[], facturas: Factura[], pesos: Map<string, number>, costo: number | null) {
  const vigentes = new Map(facturas
    .filter(f => f.estado !== "anulada" && f.estado !== "cancelada")
    .map(f => [String(f._id), { f, detalle: distribuirFactura(f, pesos) }]));
  let venta = 0, pendientes = 0, recibidas = 0, cobradas = 0;
  const filas = cajas.map(p => {
    const caja = { wr: p.wr, cliente: p.consigneeLimpio || p.consigneeNombre, pesoLb: p.pesoLb };
    if (p.estado === "anulado") return { ...caja, estado: "anulada" as const };
    recibidas += p.pesoLb;
    const documento = vigentes.get(String(p.facturaId));
    const importe = documento?.detalle.get(String(p._id));
    if (!documento || !importe) {
      pendientes++;
      return { ...caja, estado: "pendiente" as const };
    }
    venta += centavos(importe.monto);
    cobradas += importe.libras;
    return { ...caja, estado: "facturada" as const, ...importe, factura: documento.f.numeroFactura, fecha: documento.f.createdAt };
  });
  const conIva = filas.reduce<number | null>((s, f) => {
    if (f.estado !== "facturada") return s;
    return s === null || f.conIva === null ? null : money(s + f.conIva);
  }, 0);
  const utilidad = costo === null ? null : (venta - centavos(costo)) / 100;
  const margen = !venta || utilidad === null ? null : money(centavos(utilidad) * 100 / venta);
  const alerta = costo !== null && (venta > 0 ? (venta - centavos(costo)) * 100 <= venta * 30 : costo > 0);
  return { filas, conIva, pendientes, recibidoLb: money(recibidas), facturadoLb: money(cobradas), facturado: venta / 100, costo, utilidad, margen, alerta };
}

export async function listarRecepciones(buscar: string, pagina: number) {
  const patron = buscar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const [r] = await models.paquetes.aggregate([
    { $match: { recepcionNumero: patron ? { $regex: patron } : { $type: "string" } } },
    { $group: { _id: "$recepcionNumero", fecha: { $min: "$recepcionFecha" }, cajas: { $sum: 1 } } },
    { $sort: { fecha: -1, _id: 1 } },
    { $facet: { lista: [{ $skip: (pagina - 1) * 20 }, { $limit: 20 }], cantidad: [{ $count: "total" }] } },
  ]);
  const lista: { _id: string; fecha: Date; cajas: number }[] = r.lista;
  const costos = await models.recepciones.find({ _id: { $in: lista.map(l => l._id) } }).lean();
  const porNumero = new Map(costos.map(c => [c._id, c.costo]));
  return {
    lista: lista.map(l => ({ numero: l._id, fecha: l.fecha, cajas: l.cajas, costo: porNumero.get(l._id) ?? null })),
    total: r.cantidad[0]?.total ?? 0,
  };
}

export async function detalleRecepcion(numero: string) {
  const cajas = await models.paquetes.find({ recepcionNumero: numero })
    .select("wr estado facturaId pesoLb consigneeLimpio consigneeNombre recepcionFecha").sort({ recepcionFecha: 1, wr: 1 }).lean();
  if (!cajas.length) return null;
  const [registro, facturas] = await Promise.all([
    models.recepciones.findById(numero).lean(),
    models.facturas.find({ _id: { $in: cajas.map(p => p.facturaId).filter(Boolean) } })
      .select("numeroFactura paquetes cargos totalGeneral iva ivaPaquetes lineas descuentoPorcentaje estado createdAt").lean(),
  ]);
  const pesos = new Map(cajas.map(p => [String(p._id), p.pesoLb]));
  const otras = facturas.flatMap(f => f.paquetes).filter(id => !pesos.has(String(id)));
  if (otras.length) {
    for (const p of await models.paquetes.find({ _id: { $in: otras } }).select("pesoLb").lean()) pesos.set(String(p._id), p.pesoLb);
  }
  return { numero, fecha: cajas[0].recepcionFecha, ...contrastar(cajas, facturas, pesos, registro?.costo ?? null) };
}

export async function registrarCosto(numero: string, costo: number, anterior: number | null, usuario: string) {
  const primera = await models.paquetes.findOne({ recepcionNumero: numero }).sort({ recepcionFecha: 1 }).select("recepcionFecha").lean();
  if (!primera) return "inexistente";
  if (anterior === null) {
    try {
      await models.recepciones.create({ _id: numero, costo, fechaIngreso: primera.recepcionFecha, actualizadoPor: usuario });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return "conflicto";
      throw err;
    }
  } else {
    const cambio = await models.recepciones.updateOne({ _id: numero, costo: anterior }, { $set: { costo, actualizadoPor: usuario } });
    if (!cambio.matchedCount) return "conflicto";
  }
  return "guardado";
}
