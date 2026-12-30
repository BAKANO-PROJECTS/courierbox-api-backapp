import { models } from "../models";
import { money } from "./contifico_payload";
import type { ComisionEnvio } from "./comisiones_envio";

export interface Fila {
  asesorId: string;
  asesor: string;
  servicio: string;
  mercaderia: string;
  unidad: string;
  tarifa: number;
  zona: string;
  notaCredito: string;
  cantidad: number;
  venta: number;
  costo: number | null;
  margen: number | null;
  comision: number;
  porPagar: number;
  pendiente: number;
}

export interface Filtros {
  desde: string;
  hasta: string;
  asesorId?: string;
  servicio?: string;
}

export function agruparComisiones(
  movimientos: { lineas: ComisionEnvio[]; pagada: boolean; notaCredito?: string }[],
  filtros: Filtros,
) {
  const filas = new Map<string, Fila>();
  for (const { lineas, pagada, notaCredito = "" } of movimientos) {
    for (const l of lineas) {
      if (filtros.asesorId && l.asesorId !== filtros.asesorId || filtros.servicio && l.servicio !== filtros.servicio) continue;
      const { asesorId, asesor, servicio = "", mercaderia = "", unidad, tarifa, zona } = l;
      const clave = JSON.stringify([asesorId, servicio, mercaderia, unidad, tarifa, zona, notaCredito]);
      const fila = filas.get(clave) ?? {
        asesorId, asesor, servicio, mercaderia, unidad, tarifa, zona, notaCredito,
        cantidad: 0, venta: 0, costo: l.costo === null ? null : 0, margen: l.margen === null ? null : 0,
        comision: 0, porPagar: 0, pendiente: 0,
      };
      fila.cantidad = money(fila.cantidad + l.cantidad);
      fila.venta = money(fila.venta + l.venta);
      if (fila.costo !== null && l.costo !== null) fila.costo = money(fila.costo + l.costo);
      if (fila.margen !== null && l.margen !== null) fila.margen = money(fila.margen + l.margen);
      fila.comision = money(fila.comision + l.comision);
      if (pagada) fila.porPagar = money(fila.porPagar + l.comision);
      else fila.pendiente = money(fila.pendiente + l.comision);
      filas.set(clave, fila);
    }
  }
  return [...filas.values()].sort((a, b) => a.asesor.localeCompare(b.asesor) || a.servicio.localeCompare(b.servicio));
}

export const claveCierre = (mes: string) => "facturacion.comisionesEnvio.cierre." + mes;
export function mesCompleto(desde: string, hasta: string) {
  const mes = desde.slice(0, 7);
  const fin = new Date(mes + "-01");
  fin.setUTCMonth(fin.getUTCMonth() + 1, 0);
  return desde.endsWith("-01") && hasta === fin.toISOString().slice(0, 10) ? mes : "";
}

export async function reporteComisiones(filtros: Filtros) {
  const { desde, hasta } = filtros;
  const mes = mesCompleto(desde, hasta);
  const cierre = mes && await models.configuraciones.findOne({ clave: claveCierre(mes) }).lean();
  if (cierre) {
    const filas = (cierre.valor as Fila[]).filter(f =>
      (!filtros.asesorId || f.asesorId === filtros.asesorId) && (!filtros.servicio || f.servicio === filtros.servicio));
    return { filas, cerrado: true };
  }
  const rango = {
    $gte: new Date(desde + "T05:00:00Z"),
    $lt: new Date(Date.parse(hasta + "T05:00:00Z") + 86400000),
  };
  const [facturas, notas] = await Promise.all([
    models.facturas.find({
      "comisionesEnvio.0": { $exists: true },
      ...(filtros.asesorId && { asesorId: filtros.asesorId }),
      $or: [
        { estado: "pagada", pagadaEn: rango },
        { estado: { $in: ["pendiente", "verificando"] }, createdAt: rango },
      ],
    }).select("estado +comisionesEnvio").lean(),
    models.facturas.find({
      "notasComision.fecha": { $gte: desde, $lte: hasta },
      ...(filtros.asesorId && { asesorId: filtros.asesorId }),
    }).select("+notasComision").lean(),
  ]);
  const filas = agruparComisiones([
    ...facturas.map(f => ({ lineas: f.comisionesEnvio ?? [], pagada: f.estado === "pagada" })),
    ...notas.flatMap(f => (f.notasComision ?? []).filter(n => n.fecha >= desde && n.fecha <= hasta)
      .map(n => ({ lineas: n.lineas, pagada: true, notaCredito: n.numero }))),
  ], filtros);
  return { filas, cerrado: false };
}

export function revertirEnvio(l: ComisionEnvio, proporcion: number) {
  const parte = (n: number) => -Math.round(Math.round(n * 100) * Math.round(proporcion * 100) / 10000) / 100;
  return { ...l, cantidad: parte(l.cantidad), venta: parte(l.venta),
    costo: l.costo === null ? null : parte(l.costo), margen: l.margen === null ? null : parte(l.margen), comision: parte(l.comision) };
}
