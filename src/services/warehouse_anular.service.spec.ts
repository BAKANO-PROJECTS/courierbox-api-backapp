import mongoose from "mongoose";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { lean, paquetes } = vi.hoisted(() => {
  const lean = vi.fn();
  return { lean, paquetes: { findById: vi.fn(() => ({ select: () => ({ populate: () => ({ lean }) }) })), updateOne: vi.fn() } };
});
vi.mock("../models/index", () => ({ models: { paquetes } }));

import { anularWarehouse, estadoAlReactivar, motivoParaNoAnular, reactivarWarehouse } from "./warehouse_anular.service";

const id = new mongoose.Types.ObjectId().toString();
const user = new mongoose.Types.ObjectId().toString();
beforeEach(() => vi.clearAllMocks());

describe("anular un warehouse", () => {
  it("sin factura se puede; con factura vigente o entregado no", () => {
    expect(motivoParaNoAnular({ estado: "validado", facturaId: null })).toBeNull();
    expect(motivoParaNoAnular({ estado: "facturado", facturaId: { numeroFactura: "001-001-12", estado: "emitida" } })).toMatch(/001-001-12/);
    expect(motivoParaNoAnular({ estado: "validado", facturaId: { estado: "anulada" } })).toBeNull();
    expect(motivoParaNoAnular({ estado: "despachado", facturaId: null })).toMatch(/entregó/);
    expect(motivoParaNoAnular({ estado: "anulado", facturaId: null })).toMatch(/Ya está/);
  });

  it("pide motivo y guarda el estado previo", async () => {
    lean.mockResolvedValue({ _id: id, wr: "00040441", estado: "validado", facturaId: null, masterClienteId: null });
    await expect(anularWarehouse(id, " ", user)).rejects.toMatchObject({ status: 400 });
    await anularWarehouse(id, "Duplicado", user);
    const [, update] = paquetes.updateOne.mock.calls[0] as any[];
    expect(update.$set.estado).toBe("anulado");
    expect(update.$set.anulacion).toMatchObject({ motivo: "Duplicado", estadoPrevio: "validado" });
  });

  it("con factura vigente responde 409 sin tocar nada", async () => {
    lean.mockResolvedValue({ _id: id, wr: "1", estado: "facturado", facturaId: { estado: "emitida" }, masterClienteId: null });
    await expect(anularWarehouse(id, "Duplicado", user)).rejects.toMatchObject({ status: 409 });
    expect(paquetes.updateOne).not.toHaveBeenCalled();
  });

  it("id inválido o inexistente es 404", async () => {
    await expect(anularWarehouse("x", "Duplicado", user)).rejects.toMatchObject({ status: 404 });
    lean.mockResolvedValue(null);
    await expect(anularWarehouse(id, "Duplicado", user)).rejects.toMatchObject({ status: 404 });
  });
});

describe("reactivar un warehouse", () => {
  it("vuelve al estado que tenía, o según tenga dueño", () => {
    expect(estadoAlReactivar({ anulacion: { estadoPrevio: "importado" }, masterClienteId: null })).toBe("importado");
    expect(estadoAlReactivar({ anulacion: { estadoPrevio: "facturado" }, masterClienteId: new mongoose.Types.ObjectId() })).toBe("validado");
    expect(estadoAlReactivar({ anulacion: null, masterClienteId: null })).toBe("pendiente_validacion");
  });

  it("sólo reactiva anulados", async () => {
    lean.mockResolvedValue({ _id: id, wr: "1", estado: "validado", facturaId: null, masterClienteId: null });
    await expect(reactivarWarehouse(id)).rejects.toMatchObject({ status: 409 });
    lean.mockResolvedValue({ _id: id, wr: "1", estado: "anulado", facturaId: null, masterClienteId: null, anulacion: { estadoPrevio: "validado" } });
    expect(await reactivarWarehouse(id)).toMatchObject({ estado: "validado" });
  });
});
