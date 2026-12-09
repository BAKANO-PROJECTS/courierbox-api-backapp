import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  facturasFind: vi.fn(),
  facturasFindById: vi.fn(),
  facturasUpdateMany: vi.fn(),
  pagosCreate: vi.fn(),
  pagosFind: vi.fn(),
  pagosFindById: vi.fn(),
  pagosFindOneAndUpdate: vi.fn(),
  pagosUpdateOne: vi.fn(),
  pagosDeleteOne: vi.fn(),
  configFindOneAndUpdate: vi.fn(),
  paquetesUpdateMany: vi.fn(),
  postFinancialMovement: vi.fn(),
  reverseFinancialMovements: vi.fn(),
  registrarCobroContifico: vi.fn(),
}));

vi.mock("../models/index", () => ({
  models: {
    facturas: { find: m.facturasFind, findById: m.facturasFindById, updateMany: m.facturasUpdateMany },
    pagosFactura: {
      create: m.pagosCreate,
      find: m.pagosFind,
      findById: m.pagosFindById,
      findOneAndUpdate: m.pagosFindOneAndUpdate,
      updateOne: m.pagosUpdateOne,
      deleteOne: m.pagosDeleteOne,
    },
    configuraciones: { findOneAndUpdate: m.configFindOneAndUpdate },
    paquetes: { updateMany: m.paquetesUpdateMany },
  },
}));
vi.mock("./financial-movement.service", () => ({
  postFinancialMovement: m.postFinancialMovement,
  reverseFinancialMovements: m.reverseFinancialMovements,
}));
vi.mock("./facturacion.service", () => ({ registrarCobroContifico: m.registrarCobroContifico }));
vi.mock("./ghl-webhook.service", () => ({ enviarWebhookDespacho: vi.fn().mockResolvedValue(undefined) }));

import { cerrarPago, crearPago, recalcularFactura, verificarPago } from "./pago_factura.service";

const FACTURA_ID = "64b000000000000000000001";
const PAGO_ID = "64b000000000000000000002";
const USER = "64b000000000000000000003";
const lean = (v: unknown) => ({ lean: vi.fn().mockResolvedValue(v), select: () => ({ lean: vi.fn().mockResolvedValue(v) }) });

function facturaDoc(extra: Record<string, unknown> = {}) {
  return { _id: FACTURA_ID, numeroFactura: "001-001-9", totalGeneral: 100, estado: "pendiente", pagado: 0, porVerificar: 0, save: vi.fn(), ...extra };
}

const pago = (estado: string, monto = 100) => ({
  _id: PAGO_ID,
  numero: "PAGO-000001",
  estado,
  monto,
  fecha: new Date("2026-12-01"),
  clienteId: "c1",
  tipo: "transferencia",
  referencia: "ABC123",
  facturas: [{ facturaId: FACTURA_ID, numeroFactura: "001-001-9", monto }],
});

beforeEach(() => {
  vi.clearAllMocks();
  m.registrarCobroContifico.mockResolvedValue(undefined);
  m.postFinancialMovement.mockResolvedValue({});
  m.reverseFinancialMovements.mockResolvedValue(undefined);
});

describe("verificarPago", () => {
  it("asienta el ingreso una vez, idempotente por id de pago, y marca la factura pagada", async () => {
    const factura = facturaDoc({ estado: "verificando", porVerificar: 100 });
    m.pagosFindOneAndUpdate.mockResolvedValue(pago("verificado"));
    m.facturasFindById.mockResolvedValue(factura);
    m.pagosFind.mockReturnValue(lean([pago("verificado")]));

    await verificarPago(PAGO_ID, USER);

    expect(m.postFinancialMovement).toHaveBeenCalledTimes(1);
    expect(m.postFinancialMovement.mock.calls[0]![0]).toMatchObject({
      direccion: "ingreso",
      base: "caja",
      origen: "pago",
      origenId: PAGO_ID,
      concepto: "cobro_factura",
      monto: 100,
    });
    expect(factura).toMatchObject({ estado: "pagada", pagado: 100, porVerificar: 0 });
    expect(m.paquetesUpdateMany).toHaveBeenCalledWith({ facturaId: FACTURA_ID, estado: "facturado" }, { $set: { estado: "pagado" } });
  });

  it("un pago ya verificado no se vuelve a asentar", async () => {
    m.pagosFindOneAndUpdate.mockResolvedValue(null);
    await expect(verificarPago(PAGO_ID, USER)).rejects.toMatchObject({ status: 409 });
    expect(m.postFinancialMovement).not.toHaveBeenCalled();
  });

  it("si el asiento falla, el pago vuelve a por verificar", async () => {
    m.pagosFindOneAndUpdate.mockResolvedValue(pago("verificado"));
    m.postFinancialMovement.mockRejectedValue(new Error("boom"));
    await expect(verificarPago(PAGO_ID, USER)).rejects.toThrow("boom");
    expect(m.pagosUpdateOne).toHaveBeenCalledWith({ _id: PAGO_ID }, { $set: { estado: "por_verificar", verificadoPor: null, verificadoEn: null } });
  });
});

describe("cerrarPago", () => {
  it("anular un pago verificado reversa el ingreso y regresa la factura a pendiente", async () => {
    const factura = facturaDoc({ estado: "pagada", pagado: 100 });
    m.pagosFindById.mockReturnValue(lean(pago("verificado")));
    m.pagosFindOneAndUpdate.mockResolvedValue(pago("anulado"));
    m.facturasFindById.mockResolvedValue(factura);
    m.pagosFind.mockReturnValue(lean([pago("anulado")]));

    await cerrarPago(PAGO_ID, "anular", "pago duplicado", USER);

    expect(m.reverseFinancialMovements).toHaveBeenCalledWith("pago", PAGO_ID, USER);
    expect(factura).toMatchObject({ estado: "pendiente", pagado: 0 });
    expect(m.paquetesUpdateMany).toHaveBeenCalledWith({ facturaId: FACTURA_ID, estado: "pagado" }, { $set: { estado: "facturado" } });
  });

  it("devolver un pago por verificar no toca los movimientos", async () => {
    m.pagosFindById.mockReturnValue(lean(pago("por_verificar")));
    m.pagosFindOneAndUpdate.mockResolvedValue(pago("devuelto"));
    m.facturasFindById.mockResolvedValue(facturaDoc({ estado: "verificando", porVerificar: 100 }));
    m.pagosFind.mockReturnValue(lean([pago("devuelto")]));

    await cerrarPago(PAGO_ID, "devolver", "no llegó", USER);
    expect(m.reverseFinancialMovements).not.toHaveBeenCalled();
  });

  it("exige motivo y no reabre un pago ya anulado", async () => {
    await expect(cerrarPago(PAGO_ID, "anular", "", USER)).rejects.toThrow(/motivo/);
    m.pagosFindById.mockReturnValue(lean(pago("anulado")));
    await expect(cerrarPago(PAGO_ID, "devolver", "otra vez", USER)).rejects.toMatchObject({ status: 409 });
  });
});

describe("crearPago", () => {
  it("rechaza un monto mayor al pendiente sin crear nada", async () => {
    m.facturasFind.mockReturnValue(lean([{ ...facturaDoc({ pagado: 70 }), masterClienteId: "c1" }]));
    await expect(crearPago({ facturas: [{ facturaId: FACTURA_ID, monto: 31 }], origen: "staff" }, USER)).rejects.toMatchObject({ status: 409 });
    expect(m.pagosCreate).not.toHaveBeenCalled();
  });

  it("numera el pago con el contador y deja la factura verificando", async () => {
    const factura = facturaDoc();
    m.facturasFind.mockReturnValue(lean([{ ...factura, masterClienteId: "c1" }]));
    m.configFindOneAndUpdate.mockReturnValue(lean({ valor: 7 }));
    m.pagosCreate.mockImplementation(async (doc) => ({ _id: PAGO_ID, ...doc }));
    m.facturasFindById.mockResolvedValue(factura);
    m.pagosFind.mockReturnValue(lean([pago("por_verificar", 40)]));

    const creado = await crearPago({ facturas: [{ facturaId: FACTURA_ID, monto: 40 }], origen: "portal", referencia: "ABC123" }, null);

    expect(creado).toMatchObject({ numero: "PAGO-000007", monto: 40, origen: "portal", creadoPor: null });
    expect(factura).toMatchObject({ estado: "verificando", porVerificar: 40 });
  });
});

describe("recalcularFactura", () => {
  it("no toca facturas sin pagos", async () => {
    const factura = facturaDoc({ estado: "pagada" });
    m.facturasFindById.mockResolvedValue(factura);
    m.pagosFind.mockReturnValue(lean([]));
    await recalcularFactura(FACTURA_ID, USER);
    expect(factura.save).not.toHaveBeenCalled();
  });
});

describe("reverso del cobro en Contifico", () => {
  it("al devolver lo pagado de una factura emitida en Contifico deja la nota pendiente, sin fingir el reverso", async () => {
    const factura = facturaDoc({ estado: "pagada", pagado: 100, contificoId: "abc", contificoPendiente: "" });
    m.facturasFindById.mockResolvedValue(factura);
    m.pagosFind.mockReturnValue(lean([pago("devuelto")]));
    await recalcularFactura(FACTURA_ID, USER);
    expect(factura.estado).toBe("pendiente");
    expect((factura as any).contificoPendiente).toMatch(/\$100\.00.*Contifico.*001-001-9/);
    expect(m.registrarCobroContifico).not.toHaveBeenCalled();
  });

  it("sin documento en Contifico no anota nada", async () => {
    const factura = facturaDoc({ estado: "pagada", pagado: 100, contificoId: "", contificoPendiente: "" });
    m.facturasFindById.mockResolvedValue(factura);
    m.pagosFind.mockReturnValue(lean([pago("anulado")]));
    await recalcularFactura(FACTURA_ID, USER);
    expect((factura as any).contificoPendiente).toBe("");
  });
});
