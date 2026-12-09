import mongoose from "mongoose";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { lean, paquetes, registrarGastos } = vi.hoisted(() => {
  const lean = vi.fn();
  return {
    lean,
    paquetes: {
      findById: vi.fn(() => ({ select: () => ({ lean }), populate: () => ({ lean: async () => ({ _id: "x" }) }) })),
      updateOne: vi.fn(),
    },
    registrarGastos: vi.fn(),
  };
});
vi.mock("../models/index", () => ({ models: { paquetes } }));
vi.mock("./warehouse_extras.service", () => ({ registrarGastos: (...a: unknown[]) => registrarGastos(...a) }));
vi.mock("./upload.service", () => ({ uploadFirmaDataUrl: vi.fn() }));
vi.mock("./notification.service", () => ({ createAndSendNotification: vi.fn() }));

import { editarWarehouse } from "./warehouse.service";

const id = new mongoose.Types.ObjectId().toString();
const pieza = { largo: 10, ancho: 10, alto: 10, pesoLb: 3 };
const gasto = { proveedor: "DHL", categoria: "TRANSPORTE", descripcion: "Flete", monto: 5 };

beforeEach(() => vi.clearAllMocks());

describe("editar un warehouse", () => {
  it("facturado: no deja cambiar piezas ni destinatario", async () => {
    lean.mockResolvedValue({ _id: id, wr: "WR1", facturaId: new mongoose.Types.ObjectId() });
    await expect(editarWarehouse(id, { piezas: [pieza] }, "u1")).rejects.toMatchObject({ status: 409 });
    await expect(editarWarehouse(id, { destinatarioId: new mongoose.Types.ObjectId().toString() }, "u1")).rejects.toMatchObject({ status: 409 });
    expect(paquetes.updateOne).not.toHaveBeenCalled();
  });

  it("facturado: la nota y los gastos sí se pueden agregar", async () => {
    lean.mockResolvedValue({ _id: id, wr: "WR1", facturaId: new mongoose.Types.ObjectId() });
    const r = await editarWarehouse(id, { notas: "Llegó mojada", gastos: [gasto] }, "u1");
    expect(paquetes.updateOne).toHaveBeenCalledWith({ _id: id }, { $set: { notas: "Llegó mojada" } });
    expect(registrarGastos).toHaveBeenCalledWith(expect.objectContaining({ wr: "WR1" }), [gasto], "u1");
    expect(r.gastosError).toBe("");
  });

  it("si los gastos fallan, el cambio queda y se avisa sin error", async () => {
    lean.mockResolvedValue({ _id: id, wr: "WR1", facturaId: null });
    registrarGastos.mockRejectedValueOnce(new Error("libro caído"));
    const r = await editarWarehouse(id, { piezas: [pieza], gastos: [gasto] }, "u1");
    expect(paquetes.updateOne).toHaveBeenCalled();
    expect(r.gastosError).toMatch(/libro caído/);
  });
});
