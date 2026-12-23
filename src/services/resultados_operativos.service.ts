import { money as usd } from "./contifico_payload";
import { models } from "../models";
import type { IFactura } from "../models/factura.model";

// Los campos de calendario (gastos y ventas) se guardan en UTC a medianoche.
// Los instantes reales (emisión de factura, ingreso de carga) usan hora de Ecuador.
export function periodoResultados(mes: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw Object.assign(new Error("Mes inválido"), { status: 400 });
  const [y, m] = mes.split("-").map(Number);
  const rango = (hora: number) => ({
    $gte: new Date(Date.UTC(y, m - 1, 1, hora)),
    $lt: new Date(Date.UTC(y, m, 1, hora)),
  });
  return { fecha: rango(0), instante: rango(5) };
}

type Factura = Pick<IFactura, "totalGeneral" | "iva" | "descuentoPorcentaje" | "lineas" | "paquetes">;

export function separarFacturas(facturas: Factura[]) {
  let courier = 0, ventas = 0, gestiones = 0, otras = 0, conCourier = 0;
  for (const f of facturas) {
    let neto = usd(f.totalGeneral - (f.iva || 0));
    let incluyeCourier = !!f.paquetes?.length || !f.lineas?.length;
    for (const l of f.lineas ?? []) {
      if (["courier", "delivery", "aduana", "reembolso"].includes(l.tipo)) {
        incluyeCourier = true;
        continue;
      }
      const bruto = usd(l.cantidad * l.precioUnitario);
      const linea = usd(bruto - usd(bruto * (f.descuentoPorcentaje || 0) / 100));
      neto -= linea;
      if (l.tipo === "item") ventas += linea;
      else if (l.tipo === "gestion") gestiones += linea;
      else otras += linea;
    }
    if (incluyeCourier) {
      courier += neto;
      conCourier++;
    }
  }
  return { courier: usd(courier), ventas: usd(ventas), gestiones: usd(gestiones), otras: usd(otras), conCourier };
}

type Opcion = { fuente: string; valor: number };
const opcion = (fuente: string, valor: number): Opcion => ({ fuente, valor: usd(valor || 0) });

// Las fuentes de respaldo describen las mismas operaciones desde otras pantallas.
// Se muestran para contrastar cifras, pero nunca se suman entre sí.
function elegir(principal: Opcion, ...otras: Opcion[]) {
  return { ...principal, excluidas: otras.filter(o => o.valor > 0) };
}

function ingreso(detalle: Opcion, hayDetalle: boolean, diario: number, facturado = 0) {
  const respaldo = opcion("Ventas diarias", diario);
  const factura = opcion("Líneas de factura", facturado);
  if (hayDetalle) return elegir(detalle, factura, respaldo);
  if (facturado > 0) return elegir(factura, respaldo);
  return elegir(diario > 0 ? respaldo : detalle);
}

type FilaGasto = { _id: { clase: string; categoria: string }; valor: number };
type Total = { valor: number; costo: number; cantidad: number };

export async function operacionDelMes(mes: string) {
  const { fecha, instante } = periodoResultados(mes);
  const [facturas, [ventas], [gestiones], [diario], gastos, [envios], [recepciones], [pendientes]] = await Promise.all([
    models.facturas.find({ createdAt: instante, estado: { $nin: ["anulada", "cancelada"] } })
      .select("totalGeneral iva descuentoPorcentaje lineas paquetes").lean(),
    models.ventasProducto.aggregate<Total>([
      { $match: { fecha } },
      { $group: {
        _id: null, cantidad: { $sum: 1 }, valor: { $sum: "$subtotal" },
        costo: { $sum: { $multiply: ["$cantidad", "$costoUnitario"] } },
      } },
    ]),
    models.gestionesCompra.aggregate<Total>([
      { $match: { pagoConfirmadoEn: instante, estadoPago: "confirmado", estado: { $nin: ["cancelado", "borrador"] } } },
      { $group: { _id: null, cantidad: { $sum: 1 }, valor: { $sum: "$valorTotal" }, costo: { $sum: "$costoVenta" } } },
    ]),
    models.produccionDiaria.aggregate<{ courier: number; gestiones: number; ventas: number }>([
      { $match: { fecha } },
      { $group: { _id: null, courier: { $sum: "$ventaCourier" }, gestiones: { $sum: "$ventaGestionCompra" }, ventas: { $sum: "$ventaVentas" } } },
    ]),
    models.gastos.aggregate<FilaGasto>([
      { $match: { fecha } },
      { $group: {
        _id: {
          clase: { $switch: {
            branches: [
              { case: { $eq: ["$tipo", "envio"] }, then: "envio" },
              { case: { $or: [{ $eq: ["$tipo", "recepcion"] }, { $gt: ["$libras", 0] }] }, then: "recepcion" },
            ], default: "general",
          } },
          categoria: "$categoria",
        },
        valor: { $sum: { $cond: [{ $gt: ["$valorTotal", 0] }, "$valorTotal", "$monto"] } },
      } },
      { $sort: { "_id.categoria": 1 } },
    ]),
    models.enviosDomicilio.aggregate<{ costo: number }>([
      { $match: { createdAt: instante } },
      { $group: { _id: null, costo: { $sum: { $add: [
        { $ifNull: ["$valorPagadoProveedor", 0] }, { $ifNull: ["$trayectoUsa.costo", 0] }, { $ifNull: ["$trayectoLocal.costo", 0] },
      ] } } } },
    ]),
    models.recepciones.aggregate<{ costo: number; cantidad: number }>([
      { $match: { fechaIngreso: instante } },
      { $group: { _id: null, costo: { $sum: "$costo" }, cantidad: { $sum: 1 } } },
    ]),
    models.paquetes.aggregate<{ cantidad: number }>([
      { $match: { estado: { $ne: "anulado" }, recepcionNumero: { $gt: "" }, recepcionFecha: { $lt: instante.$lt } } },
      { $group: { _id: "$recepcionNumero", ingreso: { $min: "$recepcionFecha" } } },
      { $match: { ingreso: instante } },
      { $lookup: { from: models.recepciones.collection.name, localField: "_id", foreignField: "_id", as: "costos" } },
      { $match: { "costos.0": { $exists: false } } },
      { $count: "cantidad" },
    ]),
  ]);

  const facturado = separarFacturas(facturas);
  const central = (clase: string) => opcion("Centro de costos",
    gastos.filter(g => g._id.clase === clase).reduce((s, g) => s + g.valor, 0));
  const envio = central("envio");
  const transporte = opcion("Envíos a domicilio", envios?.costo);
  const historico = central("recepcion");
  const carga = opcion("Recepciones numeradas", recepciones?.costo);
  const hayCarga = !!(recepciones?.cantidad || pendientes?.cantidad);
  return {
    ingresos: {
      courier: ingreso(opcion("Facturas sin IVA", facturado.courier), !!facturado.conCourier, diario?.courier),
      ventas: ingreso(opcion("Ventas de productos sin envío", ventas?.valor), !!ventas?.cantidad, diario?.ventas, facturado.ventas),
      gestiones: ingreso(opcion("Gestiones confirmadas", gestiones?.valor), !!gestiones?.cantidad, diario?.gestiones, facturado.gestiones),
    },
    costos: {
      courier: hayCarga || !historico.valor ? elegir(carga, historico) : elegir(historico),
      envios: envio.valor ? elegir(envio, transporte) : elegir(transporte),
      productos: elegir(opcion("Costo al vender", ventas?.costo)),
      gestiones: elegir(opcion("Gestiones confirmadas", gestiones?.costo)),
    },
    gastos: gastos.filter(g => g._id.clase === "general").map(g => ({ concepto: g._id.categoria, valor: usd(g.valor) })),
    recepcionesSinCosto: pendientes?.cantidad ?? 0,
    otrasLineas: facturado.otras,
  };
}
