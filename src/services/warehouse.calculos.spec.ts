import { describe, expect, it } from "vitest";
import { calcularPieza, camposDePiezas, clienteRapidoSchema, DIVISOR_PESO_VOL, totalesPiezas, validar, warehouseEdicionSchema, warehouseSchema } from "./warehouse.calculos";

const pieza = { largo: 12, ancho: 12, alto: 12, pesoLb: 5, cantidad: 2, tracking: "1Z999", descripcion: "Ropa", valor: 40 };
const id = "64b7f0c2a1b2c3d4e5f60718";
const base = { shipperId: id, destinatarioId: id, instrucciones: "aereo", firmaNombre: "Juan", piezas: [pieza] };

describe("volumen y pesos de las piezas", () => {
  it("volumen en ft³ por línea y peso volumétrico por pieza", () => {
    const p = calcularPieza({ ...pieza, carrier: "" });
    expect(p.volumen).toBe(2); // 1728 in³ = 1 ft³, × 2 piezas
    expect(p.pesoVol).toBe(Math.round((1728 / DIVISOR_PESO_VOL) * 100) / 100); // 10.41
  });

  it("los totales suman cada pieza física", () => {
    const piezas = [calcularPieza({ ...pieza, carrier: "" }), calcularPieza({ ...pieza, carrier: "", largo: 10, ancho: 8, alto: 6, pesoLb: 1.25, cantidad: 1, valor: 10 })];
    expect(totalesPiezas(piezas)).toEqual({ piezas: 3, pesoLb: 11.25, volumenFt3: 2.28, pesoVolLb: 23.71, valor: 50 });
  });

  it("deja pesoLb, tracking y contenido llenos para Warehouses y facturación", () => {
    const c = camposDePiezas([{ ...pieza, carrier: "UPS" }, { ...pieza, carrier: "", tracking: "", descripcion: "Zapatos", cantidad: 1 }]);
    expect(c.pesoLb).toBe(15);
    expect(c.trackingOriginal).toBe("1Z999");
    expect(c.contenido).toBe("Ropa; Zapatos");
    expect(c.valorDeclarado).toBe(80);
  });
});

describe("validación del warehouse", () => {
  it("acepta lo mínimo y pone los valores por defecto", () => {
    const d = validar(warehouseSchema, base);
    expect(d.tipo).toBe("ninguno");
    expect(d.agenteId).toBe("");
    expect(d.piezas[0].carrier).toBe("");
  });

  it("convierte los números que llegan como texto desde los inputs", () => {
    const d = validar(warehouseSchema, { ...base, piezas: [{ ...pieza, largo: "10.5", cantidad: "3" }] });
    expect(d.piezas[0].largo).toBe(10.5);
    expect(d.piezas[0].cantidad).toBe(3);
  });

  it.each([
    [{ ...base, shipperId: "nope" }, "Elige el shipper"],
    [{ ...base, destinatarioId: undefined }, "Elige el destinatario"],
    [{ ...base, instrucciones: "cohete" }, "Elige las instrucciones de envío"],
    [{ ...base, firmaNombre: "  " }, "Indica la persona que firma"],
    [{ ...base, piezas: [] }, "Agrega al menos una pieza"],
    [{ ...base, piezas: [pieza, { ...pieza, alto: 0 }] }, "Pieza 2: El alto debe ser mayor que 0"],
    [{ ...base, piezas: [{ ...pieza, pesoLb: "" }] }, "Pieza 1: El peso debe ser mayor que 0"],
    [{ ...base, piezas: [{ ...pieza, cantidad: 1.5 }] }, "Pieza 1: Las piezas deben ser un número entero"],
    [{ ...base, imagenUrl: "http://x.com/a.png" }, "La imagen debe ser https"],
  ])("rechaza con un mensaje claro (%#)", (entrada, mensaje) => {
    expect(() => validar(warehouseSchema, entrada)).toThrow(mensaje);
    try {
      validar(warehouseSchema, entrada);
    } catch (e: any) {
      expect(e.status).toBe(400);
    }
  });

  it("la edición acepta cambios parciales sin inventar valores", () => {
    expect(validar(warehouseEdicionSchema, { notas: "frágil" })).toEqual({ notas: "frágil" });
  });

  it("el cliente rápido exige nombre, documento y dirección", () => {
    expect(() => validar(clienteRapidoSchema, { nombre: "Ana", documento: "0912345678" })).toThrow("La dirección es obligatoria");
    expect(validar(clienteRapidoSchema, { nombre: "Ana", documento: "0912345678", direccion: "Guayaquil", email: "ANA@X.COM" }).email).toBe("ana@x.com");
  });
});
