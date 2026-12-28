import { models } from "../models/index";
import { baseVenta, saldoGestion } from "./gestion_saldo";
import { hoyEcuador, redondear } from "./cobro_fechas";
// ——— Saldos de la plataforma operativa (solo lectura) ———

export interface CuentaPlataforma {
  id: string;
  origen: "factura" | "venta" | "gestion";
  cliente: string;
  tipo: string;
  referencia: string;
  saldo: number;
  total: number;
  fecha: string;
  asesor: string;
}

const isoEcuador = (d: Date | string | undefined) => (d ? hoyEcuador(new Date(d)) : "");

/**
 * Lo que la plataforma ya tiene por cobrar: facturas sin pagar, ventas de
 * productos con saldo y gestiones de compra con saldo. Gerencia lo ve aparte
 * y solo si quiere; no se mezcla con la libreta ni se puede editar desde ahí.
 */
export async function cuentasDePlataforma(): Promise<CuentaPlataforma[]> {
  const [facturas, ventas, gestiones] = await Promise.all([
    models.facturas
      .find({ estado: { $in: ["pendiente", "verificando"] } }, { numeroFactura: 1, facturadoA: 1, totalGeneral: 1, pagado: 1, createdAt: 1 })
      .sort({ createdAt: -1 })
      .limit(500)
      .lean(),
    models.ventasProducto
      .find({ saldo: { $gt: 0 } }, { clienteNombre: 1, productoNombre: 1, saldo: 1, total: 1, createdAt: 1 })
      .sort({ createdAt: -1 })
      .limit(500)
      .lean(),
    models.gestionesCompra
      .find({ estado: { $in: ["activa", "completado"] }, estadoPago: { $nin: ["confirmado", "reembolsado"] } }, { contactoId: 1, asesorId: 1, valorTotal: 1, cobrarValorTotal: 1, tipoServicio: 1, costoVenta: 1, valorReserva: 1, valorPagado: 1, paginaCompra: 1, createdAt: 1 })
      .populate("contactoId", "nombre")
      .populate("asesorId", "name")
      .sort({ createdAt: -1 })
      .limit(500)
      .lean(),
  ]);

  const filas: CuentaPlataforma[] = [
    ...facturas.map((f: any) => ({
      id: String(f._id),
      origen: "factura" as const,
      cliente: f.facturadoA?.razonSocial || "Sin nombre",
      tipo: "courier",
      referencia: f.numeroFactura ? `Factura ${f.numeroFactura}` : "Factura",
      saldo: redondear((f.totalGeneral || 0) - (f.pagado || 0)),
      total: redondear(f.totalGeneral || 0),
      fecha: isoEcuador(f.createdAt),
      asesor: "",
    })),
    ...ventas.map((v: any) => ({
      id: String(v._id),
      origen: "venta" as const,
      cliente: v.clienteNombre || "Sin nombre",
      tipo: "venta",
      referencia: v.productoNombre || "Venta",
      saldo: redondear(v.saldo || 0),
      total: redondear(v.total || 0),
      fecha: isoEcuador(v.createdAt),
      asesor: "",
    })),
    ...gestiones
      .map((g: any) => ({
        id: String(g._id),
        origen: "gestion" as const,
        cliente: g.contactoId?.nombre || "Sin nombre",
        tipo: "gdc",
        referencia: g.paginaCompra ? `Gestión · ${String(g.paginaCompra).slice(0, 60)}` : "Gestión de compra",
        saldo: saldoGestion(g),
        total: redondear(baseVenta(g)),
        fecha: isoEcuador(g.createdAt),
        asesor: g.asesorId?.name || "",
      }))
      .filter((g) => g.saldo > 0),
  ];
  return filas.filter((f) => f.saldo > 0);
}
