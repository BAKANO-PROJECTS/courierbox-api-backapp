import { describe, expect, it } from "vitest";
import { armarLineas, totalesLineas, unidadesPorProducto, type LineaVenta } from "./venta_lineas";
import { margenVenta } from "./ventas_reporte.service";
import { comisionTotalDe } from "./venta_producto.service";

const productos = new Map([
  ["a", { _id: "a", nombre: "iPhone", precio: 1000, costo: 800, comision: 33.33 }],
  ["b", { _id: "b", nombre: "Funda", precio: 15, costo: 4.1, comision: 1 }],
]);

const lineas = (body: Record<string, any>) => {
  const r = armarLineas(body, productos);
  if ("error" in r) throw new Error(r.error);
  return r.lineas;
};

describe("armarLineas", () => {
  it("toma precio, costo y comisión del inventario y respeta el precio manual", () => {
    const ls = lineas({ items: [{ productoId: "a", cantidad: 1 }, { productoId: "b", cantidad: 3, precioModo: "manual", precioUnitario: 12 }] });
    expect(ls.map((l) => [l.productoNombre, l.precioUnitario, l.subtotal, l.costoUnitario])).toEqual([
      ["iPhone", 1000, 1000, 800],
      ["Funda", 12, 36, 4.1],
    ]);
  });

  it("sigue aceptando la venta de un solo producto sin items", () => {
    expect(lineas({ productoId: "b", cantidad: 2 })).toHaveLength(1);
  });

  it("rechaza cantidades no enteras y productos que ya no existen", () => {
    expect(armarLineas({ items: [{ productoId: "a", cantidad: 1.5 }] }, productos)).toHaveProperty("error");
    expect(armarLineas({ items: [{ productoId: "zz", cantidad: 1 }] }, productos)).toHaveProperty("error");
    expect(armarLineas({ items: [{ cantidad: 1 }] }, productos)).toHaveProperty("error");
  });
});

describe("totalesLineas", () => {
  it("con varios items, costo y comisión por unidad × cantidad dan los totales exactos", () => {
    const ls = lineas({ items: [{ productoId: "a", cantidad: 1 }, { productoId: "b", cantidad: 2 }] });
    const t = totalesLineas(ls);
    expect(t.cantidad).toBe(3);
    expect(t.subtotal).toBe(1030);
    expect(t.productoNombre).toBe("iPhone, Funda × 2");
    expect(t.productoId).toBeUndefined();
    // 800 + 2×4.10 = 808.20 de costo; 33.33 + 2×1 = 35.33 de comisión.
    expect(margenVenta({ ...t })).toMatchObject({ costo: 808.2, comision: 35.33, margen: 186.47 });
    expect(comisionTotalDe(t)).toBe(35.33);
  });

  it("con un solo item deja los mismos valores que antes", () => {
    const t = totalesLineas(lineas({ productoId: "a", cantidad: 2 }));
    expect(t).toMatchObject({ productoId: "a", productoNombre: "iPhone", precioUnitario: 1000, costoUnitario: 800, comisionUnitaria: 33.33 });
  });
});

describe("unidadesPorProducto", () => {
  it("suma el mismo producto repetido en dos líneas", () => {
    const ls: LineaVenta[] = lineas({ items: [{ productoId: "b", cantidad: 1 }, { productoId: "b", cantidad: 2 }] });
    expect(unidadesPorProducto(ls).get("b")).toEqual({ nombre: "Funda", cantidad: 3 });
  });
});
