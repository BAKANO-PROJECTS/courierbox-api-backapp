import { describe, expect, it } from "vitest";
import { resumenFactura, saldoDisponible, validarReparto } from "./pago_factura.calculo";

const factura = (extra: Record<string, unknown> = {}) => ({ totalGeneral: 100, estado: "pendiente" as const, ...extra });

describe("resumenFactura", () => {
  it("una factura sin pagos conserva su estado (sin backfill)", () => {
    expect(resumenFactura({ totalGeneral: 100, estado: "verificando" }, [])).toMatchObject({ estado: "verificando", pagado: 0, pendiente: 100 });
    expect(resumenFactura({ totalGeneral: 100, estado: "pagada" }, [])).toMatchObject({ estado: "pagada", pagado: 100, pendiente: 0 });
  });

  it("un pago por verificar la deja verificando y no cuenta como pagado", () => {
    expect(resumenFactura(factura(), [{ monto: 100, estado: "por_verificar" }])).toEqual({ estado: "verificando", pagado: 0, porVerificar: 100, pendiente: 100 });
  });

  it("un abono verificado deja pendiente el resto", () => {
    expect(resumenFactura(factura(), [{ monto: 40, estado: "verificado" }])).toEqual({ estado: "pendiente", pagado: 40, porVerificar: 0, pendiente: 60 });
  });

  it("pasa a pagada cuando lo verificado cubre el total, sin errores de coma flotante", () => {
    const r = resumenFactura({ totalGeneral: 0.3, estado: "verificando" }, [
      { monto: 0.1, estado: "verificado" },
      { monto: 0.2, estado: "verificado" },
    ]);
    expect(r).toMatchObject({ estado: "pagada", pagado: 0.3, pendiente: 0 });
  });

  it("devolver o anular el pago la regresa a pendiente", () => {
    const r = resumenFactura({ totalGeneral: 100, estado: "pagada" }, [
      { monto: 60, estado: "verificado" },
      { monto: 40, estado: "devuelto" },
    ]);
    expect(r).toMatchObject({ estado: "pendiente", pagado: 60, pendiente: 40 });
    expect(resumenFactura(factura({ estado: "verificando" }), [{ monto: 100, estado: "anulado" }]).estado).toBe("pendiente");
  });

  it("una factura anulada no cambia de estado por sus pagos", () => {
    expect(resumenFactura(factura({ estado: "anulada" }), [{ monto: 100, estado: "verificado" }]).estado).toBe("anulada");
  });
});

describe("saldoDisponible", () => {
  it("descuenta lo verificado y lo que espera verificación", () => {
    expect(saldoDisponible(factura({ pagado: 30, porVerificar: 20 }))).toBe(50);
  });

  it("es 0 en facturas pagadas o anuladas", () => {
    expect(saldoDisponible(factura({ estado: "pagada" }))).toBe(0);
    expect(saldoDisponible(factura({ estado: "anulada" }))).toBe(0);
  });
});

describe("validarReparto", () => {
  const f1 = { _id: "f1", masterClienteId: "c1", numeroFactura: "001-001-1", totalGeneral: 100, estado: "pendiente" as const, pagado: 40 };
  const f2 = { _id: "f2", masterClienteId: "c1", numeroFactura: "001-001-2", totalGeneral: 50, estado: "pendiente" as const };

  it("acepta repartir un pago entre facturas del mismo cliente", () => {
    expect(validarReparto([{ facturaId: "f1", monto: 60 }, { facturaId: "f2", monto: 50 }], [f1, f2])).toBeNull();
  });

  it("rechaza un monto mayor al pendiente", () => {
    expect(validarReparto([{ facturaId: "f1", monto: 60.01 }], [f1])).toMatch(/supera su pendiente/);
  });

  it("rechaza facturas de clientes distintos", () => {
    expect(validarReparto([{ facturaId: "f1", monto: 10 }, { facturaId: "f2", monto: 10 }], [f1, { ...f2, masterClienteId: "c2" }])).toMatch(/mismo cliente/);
  });

  it("rechaza montos en cero, duplicados o facturas inexistentes", () => {
    expect(validarReparto([{ facturaId: "f1", monto: 0 }], [f1])).toMatch(/mayor a 0/);
    expect(validarReparto([{ facturaId: "f1", monto: 1 }, { facturaId: "f1", monto: 1 }], [f1])).toMatch(/dos veces/);
    expect(validarReparto([{ facturaId: "zz", monto: 1 }], [f1])).toMatch(/no existe/);
  });
});
