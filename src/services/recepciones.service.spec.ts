import { describe, expect, it } from "vitest";
import { Types } from "mongoose";
import { contrastar, distribuirFactura } from "./recepciones.service";
import { numeroRecepcion } from "./numero_recepcion";

const [a, b, id] = Array.from({ length: 3 }, () => new Types.ObjectId());
const pesos = new Map([[String(a), 50], [String(b), 50]]);
const factura = {
  _id: id, numeroFactura: "ABC", totalGeneral: 1035, iva: 135, paquetes: [a, b], estado: "pendiente" as const,
  cargos: [a, b].map((p, i) => ({ paqueteId: String(p), nombre: "Flete", pesoLb: i ? 49 : 51, fleteLb: 9, arancelLb: 0 })),
  createdAt: new Date(), lineas: [], descuentoPorcentaje: 0,
};
const cajas = [a, b].map(_id => ({
  _id, wr: String(_id), pesoLb: 50, consigneeLimpio: "", consigneeNombre: "Ejemplo", facturaId: id, estado: "facturado" as const,
}));

describe("recepciones", () => {
  it("rechaza números inválidos antes de guardar", () => {
    for (const numero of [{}, [], "0".repeat(61), "R\n1", " "]) expect(() => numeroRecepcion(numero)).toThrow();
    expect(numeroRecepcion(" 00-a ")).toBe("00-A");
  });

  it("compara venta neta con costo y detecta diferencias por caja aunque el peso total cuadre", () => {
    const r = contrastar(cajas, [factura], pesos, 800);
    expect(r).toMatchObject({ facturado: 900, conIva: 1035, margen: 11.11, utilidad: 100, alerta: true, recibidoLb: 100, facturadoLb: 100 });
    expect(r.filas[0]).toMatchObject({ pesoLb: 50, libras: 51, monto: 459 });
    expect(contrastar(cajas, [factura], pesos, 630).alerta).toBe(true);
    expect(contrastar(cajas, [factura], pesos, 629.99).alerta).toBe(false);
    expect(contrastar(cajas, [factura], pesos, null)).toMatchObject({ margen: null, utilidad: null, alerta: false });
  });

  it("separa recepciones, servicios, descuentos e IVA de una misma factura", () => {
    const f = {
      ...factura, totalGeneral: 148.5, iva: 13.5, ivaPaquetes: 6.75, descuentoPorcentaje: 10,
      lineas: [{ cantidad: 1, precioUnitario: 50, tipo: "servicio" as const, descripcion: "Extra", gravaIva: true }],
      cargos: factura.cargos.map((c, i) => ({ ...c, nombre: i ? "Courier Categoría B" : "Express", pesoLb: 5, fleteLb: 10 })),
    };
    expect(contrastar([cajas[0]], [f], pesos, 20)).toMatchObject({ facturado: 45, conIva: 51.75 });
    expect(contrastar([cajas[1]], [f], pesos, 20)).toMatchObject({ facturado: 45, conIva: 45 });
  });

  it("excluye anulaciones y distingue una pérdida de un margen aún no calculable", () => {
    for (const estado of ["anulada", "cancelada"] as const) {
      expect(contrastar(cajas, [{ ...factura, estado }], pesos, 60)).toMatchObject({ pendientes: 2, facturado: 0, margen: null, utilidad: -60 });
    }
    expect(contrastar([{ ...cajas[0], estado: "anulado" }], [factura], pesos, null)).toMatchObject({ pendientes: 0, recibidoLb: 0 });
  });

  it("no duplica centavos al distribuir tarifas históricas sin desglose", () => {
    const reparto = distribuirFactura({ ...factura, cargos: [], totalGeneral: 1035.01 }, pesos);
    expect(reparto.get(String(a))).toMatchObject({ monto: 450.01, estimado: true });
    expect(reparto.get(String(b))?.monto).toBe(450);
  });
});
