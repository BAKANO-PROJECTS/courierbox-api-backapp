import { describe, expect, it } from "vitest";
import { filaInventario, leerFilasStock, margenVenta, nombreClave } from "./ventas_reporte.service";

describe("margenVenta", () => {
  it("resta costo y comisión por unidad del subtotal (sin envío)", () => {
    expect(margenVenta({ subtotal: 300, cantidad: 3, costoUnitario: 60.5, comisionUnitaria: 10 })).toEqual({
      costo: 181.5,
      comision: 30,
      margen: 88.5,
      margenPct: 29.5,
    });
  });

  it("subtotal 0 no divide por cero", () => {
    expect(margenVenta({ subtotal: 0, cantidad: 1, costoUnitario: 5, comisionUnitaria: 0 }).margenPct).toBe(0);
  });
});

describe("leerFilasStock", () => {
  it("lee las columnas de Oscar aunque cambien tildes y mayúsculas", () => {
    const { items, errores } = leerFilasStock([
      { ITEM: "Perfume X", "Descripción": "100ml", Cantidad: "12", Precio: "45,50", Costo: 20, "COMISIÓN": "$2" },
      { Item: "", Descripcion: "", Cantidad: "" }, // fila vacía al final del Excel
    ]);
    expect(errores).toEqual([]);
    expect(items).toEqual([{ nombre: "Perfume X", descripcion: "100ml", stock: 12, precio: 45.5, costo: 20, comision: 2 }]);
  });

  it("valida todo y reporta la fila del Excel", () => {
    const { errores } = leerFilasStock([
      { Item: "A", Cantidad: 1 },
      { Item: "a ", Cantidad: 2 },
      { Item: "B", Cantidad: -1 },
      { Item: "C", Cantidad: 1.5 },
      { Item: "D", Cantidad: 1, Costo: "abc" },
      { Descripcion: "sin nombre", Cantidad: 3 },
    ]);
    expect(errores).toEqual([
      'Fila 3: "a" ya está en la fila 2',
      "Fila 4: la cantidad debe ser un número entero de 0 o más",
      "Fila 5: la cantidad debe ser un número entero de 0 o más",
      "Fila 6: costo inválido",
      "Fila 7: falta el item",
    ]);
  });

  it("un archivo sin productos es un error", () => {
    expect(leerFilasStock([]).errores).toEqual(["El archivo no tiene productos"]);
  });

  it("lo que se descarga se puede volver a subir igual", () => {
    const p = { nombre: "Gorra", descripcion: "Negra", stock: 4, precio: 15, precioMayorista: 12, costo: 6, comision: 1, activo: true };
    const { items } = leerFilasStock([filaInventario(p)]);
    expect(items).toEqual([{ nombre: "Gorra", descripcion: "Negra", stock: 4, precio: 15, costo: 6, comision: 1, precioMayorista: 12 }]);
  });

  it("nombreClave ignora tildes, mayúsculas y espacios", () => expect(nombreClave("  Pantalón   AZUL ")).toBe("pantalon azul"));
});
