import { describe, expect, it, vi } from "vitest";
import { models } from "../models";
import { guardarEstado } from "./estado_resultados.service";
import { operacionDelMes, periodoResultados, separarFacturas } from "./resultados_operativos.service";

vi.mock("../models", () => ({
  models: {
    facturas: { find: vi.fn() },
    ventasProducto: { aggregate: vi.fn() },
    gestionesCompra: { aggregate: vi.fn() },
    produccionDiaria: { aggregate: vi.fn() },
    gastos: { aggregate: vi.fn() },
    enviosDomicilio: { aggregate: vi.fn() },
    recepciones: { aggregate: vi.fn(), collection: { name: "recepciones" } },
    paquetes: { aggregate: vi.fn() },
  },
}));

describe("Estado gerencial mensual", () => {
  it("usa calendario UTC para ventas y gastos, hora de Ecuador para facturación y recepción", () => {
    const { fecha, instante } = periodoResultados("2026-12");
    expect(fecha.$gte.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(instante.$gte.toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(instante.$lt.toISOString()).toBe("2027-01-01T05:00:00.000Z");
    expect(() => periodoResultados("2026-13")).toThrow("Mes inválido");
  });

  it("separa los ítems con descuento y las gestiones de la facturación neta de courier", () => {
    const libre = { cantidad: 1, precioUnitario: 10, descripcion: "Prueba", gravaIva: false };
    const r = separarFacturas([{
      paquetes: [], descuentoPorcentaje: 10, totalGeneral: 40, iva: 4,
      lineas: [
        { ...libre, tipo: "delivery" }, { ...libre, tipo: "item" },
        { ...libre, tipo: "gestion" }, { ...libre, tipo: "seguro" },
      ],
    }]);
    expect(r).toEqual({ courier: 9, ventas: 9, gestiones: 9, otras: 9, conCourier: 1 });
  });

  it("no suma ventas diarias, costos históricos ni transportes duplicados", async () => {
    const facturas = [{ paquetes: [], lineas: [], totalGeneral: 1035, iva: 135 }];
    vi.mocked(models.facturas.find).mockReturnValue({ select: () => ({ lean: async () => facturas }) } as never);
    vi.mocked(models.ventasProducto.aggregate).mockResolvedValue([{ cantidad: 1, valor: 100, costo: 40 }]);
    vi.mocked(models.gestionesCompra.aggregate).mockResolvedValue([]);
    vi.mocked(models.produccionDiaria.aggregate).mockResolvedValue([{ courier: 999, ventas: 110, gestiones: 20 }]);
    vi.mocked(models.gastos.aggregate).mockResolvedValue([
      { _id: { clase: "recepcion" }, valor: 875 },
      { _id: { clase: "envio" }, valor: 12 },
      { _id: { clase: "general", categoria: "Luz" }, valor: 15 },
    ]);
    vi.mocked(models.enviosDomicilio.aggregate).mockResolvedValue([{ costo: 13 }]);
    vi.mocked(models.recepciones.aggregate).mockResolvedValue([{ cantidad: 1, costo: 800 }]);
    vi.mocked(models.paquetes.aggregate).mockResolvedValue([{ cantidad: 1 }]);

    const r = await operacionDelMes("2026-12");
    expect(models.facturas.find).toHaveBeenCalledWith(expect.objectContaining({ estado: { $nin: ["anulada", "cancelada"] } }));
    expect(r.ingresos.courier).toMatchObject({ valor: 900, excluidas: [{ valor: 999 }] });
    expect(r.ingresos.ventas.valor).toBe(100);
    expect(r.ingresos.gestiones).toMatchObject({ valor: 20, fuente: "Ventas diarias" });
    expect(r.costos.courier).toMatchObject({ valor: 800, excluidas: [{ valor: 875 }] });
    expect(r.costos.envios).toMatchObject({ valor: 12, excluidas: [{ valor: 13 }] });
    expect(r.gastos).toEqual([{ concepto: "Luz", valor: 15 }]);
    expect(r.recepcionesSinCosto).toBe(1);

    vi.mocked(models.recepciones.aggregate).mockResolvedValue([]);
    vi.mocked(models.paquetes.aggregate).mockResolvedValue([]);
    expect((await operacionDelMes("2026-12")).costos.courier.valor).toBe(875);
  });

  it("rechaza modos de edición desconocidos y valores negativos antes de guardar", async () => {
    await expect(guardarEstado("2026-03", { manuales: ["ingresos.ajenos"] })).rejects.toMatchObject({ status: 400 });
    await expect(guardarEstado("2026-03", { costos: { productos: -1 } })).rejects.toMatchObject({ status: 400 });
  });
});
