import mongoose from "mongoose";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { gastos, plantillasPaquete, postFinancialMovement } = vi.hoisted(() => ({
  gastos: { create: vi.fn(), findByIdAndDelete: vi.fn() },
  plantillasPaquete: { create: vi.fn() },
  postFinancialMovement: vi.fn(),
}));
vi.mock("../models/index", () => ({ models: { gastos, plantillasPaquete } }));
vi.mock("./financial-movement.service", () => ({ postFinancialMovement: (...a: unknown[]) => postFinancialMovement(...a) }));
vi.mock("./proveedor-normalize", () => ({ resolveProveedor: async (n: string) => ({ _id: "prov1", nombre: n.toUpperCase() }) }));

import { crearPlantilla, registrarGastos } from "./warehouse_extras.service";

const paquete = { _id: new mongoose.Types.ObjectId(), wr: "WR889700" };
const userId = new mongoose.Types.ObjectId().toString();
const gasto = { proveedor: "dhl", categoria: "TRANSPORTE", descripcion: "Flete local", monto: "12.5" };

beforeEach(() => {
  vi.clearAllMocks();
  gastos.create.mockImplementation(async (d) => ({ ...d, _id: new mongoose.Types.ObjectId() }));
  plantillasPaquete.create.mockImplementation(async (d) => ({ toObject: () => d }));
});

describe("plantillas de paquete", () => {
  it("guarda nombre, medidas y peso validados", async () => {
    expect(await crearPlantilla({ nombre: " Caja chica ", largo: "12", ancho: 10, alto: 8, pesoLb: 2.5 })).toEqual({ nombre: "Caja chica", largo: 12, ancho: 10, alto: 8, pesoLb: 2.5 });
  });

  it("rechaza sin nombre o con medidas en cero", async () => {
    await expect(crearPlantilla({ nombre: "", largo: 1, ancho: 1, alto: 1, pesoLb: 1 })).rejects.toMatchObject({ status: 400, message: "Ponle un nombre a la plantilla" });
    await expect(crearPlantilla({ nombre: "X", largo: 0, ancho: 1, alto: 1, pesoLb: 1 })).rejects.toMatchObject({ status: 400, message: "El largo debe ser mayor que 0" });
    expect(plantillasPaquete.create).not.toHaveBeenCalled();
  });

  it("un nombre repetido es 409", async () => {
    plantillasPaquete.create.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: 11000 }));
    await expect(crearPlantilla({ nombre: "X", largo: 1, ancho: 1, alto: 1, pesoLb: 1 })).rejects.toMatchObject({ status: 409 });
  });
});

describe("gastos del warehouse", () => {
  it("van al Centro de costos enlazados al paquete, con su egreso", async () => {
    await registrarGastos(paquete, [gasto as any], userId);
    expect(gastos.create).toHaveBeenCalledWith(expect.objectContaining({
      tipo: "operacional",
      categoria: "TRANSPORTE",
      monto: 12.5,
      valorTotal: 12.5,
      proveedor: "DHL",
      proveedorId: "prov1",
      paqueteId: paquete._id,
      referencia: "Warehouse WR889700",
      creadoPor: userId,
    }));
    expect(postFinancialMovement).toHaveBeenCalledWith(expect.objectContaining({ direccion: "egreso", origen: "gasto", monto: 12.5, categoria: "TRANSPORTE" }));
  });

  it("si el egreso falla, borra el gasto y avisa", async () => {
    postFinancialMovement.mockRejectedValueOnce(new Error("libro caído"));
    await expect(registrarGastos(paquete, [gasto as any], userId)).rejects.toThrow("libro caído");
    expect(gastos.findByIdAndDelete).toHaveBeenCalledTimes(1);
  });

  it("un gasto incompleto no se guarda", async () => {
    await expect(registrarGastos(paquete, [{ ...gasto, monto: 0 } as any], userId)).rejects.toMatchObject({ status: 400 });
    expect(gastos.create).not.toHaveBeenCalled();
  });
});
