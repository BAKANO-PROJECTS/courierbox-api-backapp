import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { calcularEnvio, comisionActiva, inicial, prepararEnvios } from "./comisiones_envio";
import { models } from "../models";
import { agruparComisiones, revertirEnvio } from "./reporte_comisiones_envio";
import { lineasParaContifico } from "./factura_libre.service";

const asesorId = "64b000000000000000000012";
const asesor = { _id: asesorId, name: "Ronny" };
const cliente = { _id: "64b000000000000000000010", asesorId };
vi.mock("../models", () => ({ models: {
  users: { findOne: vi.fn(() => ({ select: () => ({ lean: async () => asesor }) })) },
  configuraciones: { findOne: () => ({ lean: async () => null }) },
} }));

describe("comisiones de envíos", () => {
  beforeEach(() => vi.useFakeTimers().setSystemTime(new Date("2027-01-01T05:00:00Z")));
  afterEach(() => vi.useRealTimers());
  it.each([
    ["sin_apuro", "", 10, 6, 60, 30, 30, "verde", 6],
    ["sin_apuro", "", 10, 5.25, 52.5, 30, 22.5, "amarilla", 2.25],
    ["estandar", "", 20, 7.5, 150, 112, 38, "amarilla", 3.8],
    ["estandar", "", 20, 7.25, 145, 112, 33, "roja", 0],
    ["prioritario", "perfumes", 5, 10.5, 52.5, 40, 12.5, "verde", 2.5],
    ["prioritario", "celulares", 1, 95, 95, 50, 45, "sin_zonas", 9],
    ["estandar", "", 10, 5.5, 55, 56, -1, "roja", 0],
  ] as const)("calcula %s %s con %s a $%s", (servicio, mercaderia, cantidad, tarifa, venta, costo, margen, zona, comision) => {
    const r = calcularEnvio({ servicio, mercaderia, cantidad, tarifa, asesorId, asesor: asesor.name }, inicial, true, false);
    expect(r).toMatchObject({ venta, costo, margen, zona, comision });
  });

  const cargo = { nombre: "Courier", paqueteId: "p1", pesoLb: 10, arancelLb: 1, fleteLb: 6, servicio: "sin_apuro" };
  it("admite asesores históricos sin activo y excluye cuentas deshabilitadas", async () => {
    await prepararEnvios({ asesorId }, cliente, [{}], [cargo], [], 0);
    expect(models.users.findOne).toHaveBeenLastCalledWith(expect.objectContaining({ _id: asesorId, activo: { $ne: false } }));
    expect(comisionActiva(inicial, { _id: asesorId, name: "Ronny Pilozo" })).toBe(true);
    expect(comisionActiva(inicial, { _id: asesorId, name: "MATHIAS UGARTE" })).toBe(true);
  });
  it("exige un asesor elegido y servicio explícito en enero", async () => {
    expect(await prepararEnvios({}, cliente, [{}], [cargo], [], 0)).toMatchObject({ ok: false });
    expect(await prepararEnvios({ asesorId }, cliente, [{}], [{ ...cargo, servicio: undefined }], [], 0)).toMatchObject({ ok: false });
    expect(await prepararEnvios({ asesorId }, cliente, [{}], [{ ...cargo, servicio: "prioritario" }], [], 0)).toMatchObject({ ok: false });
    expect(await prepararEnvios({ asesorId }, cliente, [{}], [cargo], [], 12.5)).toMatchObject({
      ok: true, comisiones: [{ tarifa: 5.25, zona: "amarilla", comision: 2.25 }],
    });
  });

  it("mantiene $0.75 por libra hasta el último segundo de diciembre en Ecuador", async () => {
    vi.setSystemTime(new Date("2027-01-01T04:59:59Z"));
    expect(await prepararEnvios({ asesorId }, cliente, [{}], [cargo], [], 0)).toMatchObject({
      ok: true, comisiones: [{ zona: "anterior", comision: 7.5 }],
    });
  });

  it("separa unidades de libras y detecta riesgos antes de emitir", async () => {
    const celular = { ...cargo, servicio: "prioritario", mercaderia: "celulares", cantidad: 2, fleteLb: 95 };
    expect(lineasParaContifico([celular], [], 15, 0)).toMatchObject([{ cantidad: 2, precio: 95 }, { cantidad: 1, precio: 10 }]);
    const p = await prepararEnvios({ asesorId, usuario: { role: "bodega", id: asesorId }, motivoAutorizacion: "No autorizado" },
      cliente, [{ valorDeclarado: 501 }], [{ ...cargo, fleteLb: 2 }], [], 0);
    expect(p).toMatchObject({ ok: true, autorizacion: undefined, comisiones: [{ comision: 0 }] });
    if (p.ok) expect(p.riesgos).toHaveLength(2);
  });

  it("separa saldos pendientes, pagos y notas de crédito sin recalcular la tarifa", () => {
    const l = calcularEnvio({ ...cargo, cantidad: 10, tarifa: 6, asesorId, asesor: asesor.name }, inicial, true, false);
    const filas = agruparComisiones([
      { lineas: [l], pagada: false },
      { lineas: [l], pagada: true },
      { lineas: [revertirEnvio(l, 50)], pagada: true, notaCredito: "NC01" },
    ], { desde: "2027-01-01", hasta: "2027-01-31" });
    expect(filas).toMatchObject([{ pendiente: 6, porPagar: 6 }, { pendiente: 0, porPagar: -3 }]);
  });
});
