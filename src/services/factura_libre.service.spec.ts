import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  clientesFindById: vi.fn(),
  facturasCreate: vi.fn(),
  paquetesUpdateMany: vi.fn(),
  emitirFactura: vi.fn(),
  notificar: vi.fn(),
  obtenerIvaPorcentaje: vi.fn(),
  paquetesFind: vi.fn(),
  obtenerTarifasBase: vi.fn(),
}));

vi.mock("../models/index", () => ({
  models: {
    masterClientes: { findById: m.clientesFindById },
    users: { findOne: () => ({ select: () => ({ lean: async () => ({ _id: CLIENTE_ID, name: "Ronny" }) }) }) },
    configuraciones: { findOne: () => ({ lean: async () => null }) },
    facturas: { create: m.facturasCreate },
    paquetes: { updateMany: m.paquetesUpdateMany, find: m.paquetesFind },
  },
}));
vi.mock("../config/env", () => ({
  env: {
    FRONTEND_ORIGIN: ["https://courierboxlogistics.com"],
    CONTIFICO_PRODUCTO_FLETE: "CATB01",
    CONTIFICO_PRODUCTO_ARANCEL: "REEMB",
    CONTIFICO_PRODUCTO_SERVICIO: "SERV01",
    CONTIFICO_API_URL: "https://api.contifico.com/sistema/api/v1",
  },
}));
// armarDetalles real (es la cuenta que se comparte); sólo la emisión se simula.
vi.mock("./contifico.service", async (orig) => ({ ...(await orig<object>()), contificoService: { emitirFactura: m.emitirFactura } }));
vi.mock("./configuracion_facturacion.service", () => ({
  IVA_PORCENTAJE_DEFECTO: 15,
  TARIFAS_BASE_DEFECTO: { fleteLb: 6.5, arancelLb: 1.99 },
  obtenerIvaPorcentaje: m.obtenerIvaPorcentaje,
  obtenerTarifasBase: m.obtenerTarifasBase,
}));
vi.mock("./aliados.service", () => ({ aliadoDeAgencia: vi.fn(), aliadosParaTarifas: vi.fn().mockResolvedValue([]) }));
vi.mock("./ghl-webhook.service", () => ({ enviarWebhookFactura: vi.fn() }));
vi.mock("./notification.service", () => ({ createAndSendNotification: m.notificar }));
vi.mock("./email.service", () => ({ sendFacturaEmitida: vi.fn() }));

import {
  facturarLibre,
  previewLibre,
  lineasParaContifico,
  normalizarDescuento,
  normalizarLineas,
  resolverVencimiento,
  totalesLibre,
} from "./factura_libre.service";
import { calcularTotalesItems } from "./facturacion.service";
import type { ILineaLibre } from "../models/factura.model";

const CLIENTE_ID = "64b000000000000000000010";
const servicio: ILineaLibre = { tipo: "servicio", descripcion: "Embalaje", cantidad: 2, precioUnitario: 5, gravaIva: true };
const item: ILineaLibre = { tipo: "item", descripcion: "Trámite aduana", cantidad: 1, precioUnitario: 12.5, gravaIva: false };
const seguro: ILineaLibre = { tipo: "seguro", descripcion: "Seguro", cantidad: 1, precioUnitario: 4, gravaIva: true };
const cajas = [
  { pesoLb: 4, fleteLb: 3, arancelLb: 0.5 },
  { pesoLb: 2, fleteLb: 3, arancelLb: 0.5 },
];

describe("factura libre — totales", () => {
  it("cobra 7,55 por 0,30 lb de Categoría B, arancel y gestión sin afectar otras tarifas", () => {
    const caja = { nombre: "Courier Categoría B", pesoLb: 0.3, fleteLb: 5.99, arancelLb: 2.5 };
    const r = normalizarLineas([{ tipo: "gestion", descripcion: "Gestión de compra", cantidad: 1, precioUnitario: 5, gravaIva: true }]);
    if (!r.ok) throw new Error(r.error);
    const lineas = lineasParaContifico([caja], r.lineas, 15, 0);
    expect(lineas.map(l => l.codigoProducto)).toEqual(["CATB01", "REEMB", "GCOMP01"]);
    expect(totalesLibre(lineas)).toMatchObject({ subtotal: 7.55, baseCero: 7.55, iva: 0, total: 7.55 });
    const mezcla = lineasParaContifico([caja, { ...caja, nombre: "Express" }], [], 15, 0);
    expect(totalesLibre(mezcla)).toMatchObject({ baseIva: 1.8, iva: 0.27 });
  });

  it("identifica los cuatro conceptos habituales y factura el reembolso por unidad", () => {
    const r = normalizarLineas([
      { tipo: "courier", descripcion: "Courier Services", cantidad: 25, precioUnitario: 5 },
      { tipo: "reembolso", descripcion: "Reembolso de impuestos", cantidad: 1, precioUnitario: 328.34 },
      { tipo: "aduana", descripcion: "Trámite Aduanal", cantidad: 1, precioUnitario: 20 },
      { tipo: "delivery", descripcion: "Delivery", cantidad: 1, precioUnitario: 5 },
    ]);
    if (!r.ok) throw new Error(r.error);
    const detalle = lineasParaContifico([], r.lineas, 15, 0);
    expect(detalle.map(l => l.codigoProducto)).toEqual(["CATB01", "REEMB", "TADU01", "DLV001"]);
    expect(totalesLibre(detalle)).toMatchObject({ subtotal: 478.34, iva: 21.75, total: 500.09 });
    expect(lineasParaContifico(cajas, [], 15, 0)[1]).toMatchObject({ cantidad: 1, precio: 3 });
  });

  it("fuerza tarifa cero solo para DLV001 aunque el cliente pida IVA", () => {
    const r = normalizarLineas([{ ...servicio, tipo: "delivery", descripcion: "Delivery", gravaIva: true }, servicio]);
    if (!r.ok) throw new Error(r.error);
    const salida = lineasParaContifico([], r.lineas, 15, 0);
    expect(salida[0]).toMatchObject({ codigoProducto: "DLV001", porcentajeIva: 0 });
    expect(totalesLibre(salida)).toMatchObject({ baseCero: 10, baseIva: 10, iva: 1.5, total: 21.5 });
  });

  it("envía el producto de delivery elegido y rechaza opciones desconocidas", () => {
    const lineas = ["DELIVERY AIRPORT", "ALMACENAJE APROX + DELIVERY"].map(descripcion =>
      ({ ...servicio, tipo: "delivery" as const, descripcion }));
    expect(normalizarLineas(lineas).ok).toBe(true);
    expect(normalizarLineas([{ ...servicio, tipo: "delivery" }]).ok).toBe(false);
    const salida = lineasParaContifico([], [...lineas, servicio], 15, 0);
    expect(salida.map(l => l.codigoProducto)).toEqual(["DELAIRPORT", "VFDJ764734", "SERV01"]);
    expect(totalesLibre(salida).total).toEqual(34.5);
  });
  it("cajas + servicio + ítem sin IVA + seguro con 10 % de descuento", () => {
    const lineas = lineasParaContifico(cajas, [servicio, item, seguro], 15, 10);
    // flete 18.00, arancel 3.00, servicio 10.00, ítem 12.50, seguro 4.00
    // con -10 %: 16.20 (IVA 2.43), 2.70, 9.00 (IVA 1.35), 11.25, 3.60 (IVA 0.54)
    expect(totalesLibre(lineas)).toEqual({ subtotal: 47.5, descuento: 4.75, baseIva: 28.8, baseCero: 13.95, iva: 4.32, total: 47.07 });
  });

  it("subtotal − descuento = base IVA + base 0, y total = bases + IVA, al centavo", () => {
    const raros: ILineaLibre[] = [
      { ...servicio, cantidad: 3, precioUnitario: 7.33 },
      { ...item, cantidad: 1.5, precioUnitario: 2.99 },
      { ...seguro, precioUnitario: 0.07 },
    ];
    const t = totalesLibre(lineasParaContifico([{ pesoLb: 3.37, fleteLb: 6.5, arancelLb: 1.99 }], raros, 15, 7.5));
    expect(Number((t.subtotal - t.descuento).toFixed(2))).toBe(Number((t.baseIva + t.baseCero).toFixed(2)));
    expect(t.total).toBe(Number((t.baseIva + t.baseCero + t.iva).toFixed(2)));
  });

  it("sólo cajas y sin descuento da lo mismo que la factura de siempre", () => {
    const libre = totalesLibre(lineasParaContifico(cajas, [], 15, 0));
    const deSiempre = calcularTotalesItems(cajas, 0.15);
    expect(libre.total).toBe(deSiempre.totalGeneral);
    expect(libre.iva).toBe(deSiempre.totalIva);
    expect(libre.descuento).toBe(0);
  });

  it("las líneas libres van con el producto de servicios y sin IVA cuando no grava", () => {
    const lineas = lineasParaContifico([], [servicio, item], 15, 0);
    expect(lineas).toEqual([
      { codigoProducto: "SERV01", cantidad: 2, precio: 5, porcentajeIva: 15 },
      { codigoProducto: "SERV01", cantidad: 1, precio: 12.5, porcentajeIva: 0 },
    ]);
  });
});

describe("factura libre — validación", () => {
  it("redondea a centavos y rechaza líneas vacías o en cero", () => {
    expect(normalizarLineas([{ tipo: "item", descripcion: " Caja ", cantidad: "2", precioUnitario: 1.239, gravaIva: false }])).toEqual({
      ok: true,
      lineas: [{ tipo: "item", descripcion: "Caja", cantidad: 2, precioUnitario: 1.24, gravaIva: false }],
    });
    expect(normalizarLineas([{ tipo: "servicio", descripcion: "", cantidad: 1, precioUnitario: 1 }])).toMatchObject({ ok: false });
    expect(normalizarLineas([{ tipo: "servicio", descripcion: "x", cantidad: 0, precioUnitario: 1 }])).toMatchObject({ ok: false });
    expect(normalizarLineas([{ tipo: "servicio", descripcion: "x", cantidad: 1, precioUnitario: 0.001 }])).toMatchObject({ ok: false });
    expect(normalizarLineas([{ tipo: "regalo", descripcion: "x", cantidad: 1, precioUnitario: 1 }])).toMatchObject({ ok: false });
  });

  it("descuento entre 0 y 99.99 %", () => {
    expect(normalizarDescuento(undefined)).toEqual({ ok: true, porcentaje: 0 });
    expect(normalizarDescuento("12.5")).toEqual({ ok: true, porcentaje: 12.5 });
    expect(normalizarDescuento(100)).toMatchObject({ ok: false });
    expect(normalizarDescuento(-1)).toMatchObject({ ok: false });
  });
});

describe("factura libre — vencimiento", () => {
  const hoy = new Date("2026-12-08T00:00:00.000Z");
  it("por defecto vence el día de emisión", () => {
    expect(resolverVencimiento(undefined, hoy)).toEqual({ ok: true, fecha: hoy });
    expect(resolverVencimiento("", hoy)).toEqual({ ok: true, fecha: hoy });
  });
  it("acepta una fecha posterior y rechaza la anterior, la inválida y la de más de un año", () => {
    expect(resolverVencimiento("2026-12-23", hoy)).toEqual({ ok: true, fecha: new Date("2026-12-23T00:00:00.000Z") });
    expect(resolverVencimiento("2026-12-07", hoy)).toMatchObject({ ok: false });
    expect(resolverVencimiento("mañana", hoy)).toMatchObject({ ok: false });
    expect(resolverVencimiento("2028-01-01", hoy)).toMatchObject({ ok: false });
  });
});

// Los casos heredados usan el flujo previo a la selección obligatoria de enero.
beforeEach(() => vi.setSystemTime(new Date("2026-12-30T17:00:00Z")));
afterEach(() => vi.useRealTimers());

describe("facturarLibre", () => {
  const cliente = { _id: CLIENTE_ID, nombreOficial: "Diego Reyes", cedulaRuc: "0954227641", email: "d@x.com", telefono: "0995254965", direccion: "Guayaquil", codigoCasillero: "CB100" };

  beforeEach(() => {
    vi.clearAllMocks();
    m.clientesFindById.mockReturnValue({ lean: vi.fn().mockResolvedValue(cliente) });
    m.obtenerIvaPorcentaje.mockResolvedValue(15);
    m.emitirFactura.mockResolvedValue({ exito: true, id: "doc1", numero: "001-001-000000900", estadoSri: "autorizado", autorizacion: "x", urlRide: "https://r/x.pdf", urlXml: "", mensaje: "Autorizado", raw: {} });
    m.facturasCreate.mockImplementation(async (doc) => ({ _id: "64b000000000000000000099", ...doc }));
    m.notificar.mockResolvedValue(undefined);
  });

  it("emite sólo servicios: manda las líneas a Contifico y guarda lo mismo que se facturó", async () => {
    const r = await facturarLibre({ clienteId: CLIENTE_ID, lineas: [servicio, item], descuentoPorcentaje: 10, fechaVencimiento: "2099-01-01" });
    // 2099 pasa de un año: se rechaza antes de tocar Contifico.
    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("un año") });
    expect(m.emitirFactura).not.toHaveBeenCalled();

    const ok = await facturarLibre({ clienteId: CLIENTE_ID, lineas: [servicio, item], descuentoPorcentaje: 10 });
    expect(ok.exito).toBe(true);
    const emision = m.emitirFactura.mock.calls[0][0];
    expect(emision.lineas).toEqual([
      { codigoProducto: "SERV01", cantidad: 2, precio: 5, porcentajeIva: 15, porcentajeDescuento: 10 },
      { codigoProducto: "SERV01", cantidad: 1, precio: 12.5, porcentajeIva: 0, porcentajeDescuento: 10 },
    ]);
    expect(emision.descripcion).toContain("2 × Embalaje ($5.00)");
    expect(emision.descripcion).toContain("Trámite aduana ($12.50) sin IVA");

    const guardada = m.facturasCreate.mock.calls[0][0];
    expect(guardada).toMatchObject({ subtotal: 22.5, descuento: 2.25, baseIva: 9, iva: 1.35, totalGeneral: 21.6, descuentoPorcentaje: 10, paquetes: [], lineas: [servicio, item] });
    expect(guardada.fechaVencimiento).toBeInstanceOf(Date);
    expect(m.paquetesUpdateMany).not.toHaveBeenCalled();
  });

  it("sin warehouses ni líneas no emite", async () => {
    const r = await facturarLibre({ clienteId: CLIENTE_ID, lineas: [] });
    expect(r).toMatchObject({ exito: false });
    expect(m.emitirFactura).not.toHaveBeenCalled();
  });

  it("si Contifico la rechaza no guarda nada", async () => {
    m.emitirFactura.mockResolvedValue({ exito: false, error: "falta campo" });
    const r = await facturarLibre({ clienteId: CLIENTE_ID, lineas: [servicio] });
    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("Contifico") });
    expect(m.facturasCreate).not.toHaveBeenCalled();
  });

  it("mezcla warehouses del cliente con un servicio: las cajas salen como siempre (flete con IVA, arancel sin IVA)", async () => {
    const P1 = "64b000000000000000000021";
    m.paquetesFind.mockReturnValue({ lean: vi.fn().mockResolvedValue([{ _id: P1, wr: "WR1", pesoLb: 10, masterClienteId: CLIENTE_ID, facturaId: null }]) });
    m.obtenerTarifasBase.mockResolvedValue({ fleteLb: 6.5, arancelLb: 1.99 });
    const r = await facturarLibre({ clienteId: CLIENTE_ID, paqueteIds: [P1], lineas: [servicio] });
    expect(r.exito).toBe(true);
    expect(m.emitirFactura.mock.calls[0][0].lineas).toEqual([
      { codigoProducto: "CATB01", cantidad: 10, precio: 6.5, porcentajeIva: 15 },
      { codigoProducto: "REEMB", cantidad: 1, precio: 19.9, porcentajeIva: 0 },
      { codigoProducto: "SERV01", cantidad: 2, precio: 5, porcentajeIva: 15 },
    ]);
    expect(m.emitirFactura.mock.calls[0][0].descripcion).toContain("1 paquete(s): WR1");
    // 65 + 19.90 + 10 = 94.90; IVA 9.75 + 1.50
    expect(m.facturasCreate.mock.calls[0][0]).toMatchObject({ totalFlete: 65, totalArancel: 19.9, iva: 11.25, totalGeneral: 106.15, paquetes: [P1] });
    expect(m.paquetesUpdateMany).toHaveBeenCalledWith({ _id: { $in: [P1] } }, { $set: { estado: "facturado", facturaId: "64b000000000000000000099" } });
  });

  it("edita tarifas por id sin alterar el peso real y exige el total revisado", async () => {
    const ids = ["64b000000000000000000021", "64b000000000000000000022"];
    const docs = ids.map((_id, i) => ({ _id, wr: "WR" + i, trackingOriginal: "TRK" + i, pesoLb: 1, masterClienteId: CLIENTE_ID }));
    m.paquetesFind.mockReturnValue({ lean: vi.fn().mockResolvedValue(docs) });
    m.obtenerTarifasBase.mockResolvedValue({ fleteLb: 6.5, arancelLb: 1.99 });
    const cargos = [
      { paqueteId: ids[1], nombre: "Especial", pesoLb: 2, fleteLb: 10, arancelLb: 0 },
      { paqueteId: ids[0], nombre: "Express", pesoLb: 1, fleteLb: 8.99, arancelLb: 1 },
    ];
    const entrada = { clienteId: CLIENTE_ID, paqueteIds: ids, cargos };
    expect(await previewLibre(entrada)).toMatchObject({ totales: { total: 34.34 } });
    expect(await facturarLibre({ ...entrada, totalRevisado: 40 })).toMatchObject({ exito: false });
    for (const cambio of [{ fleteLb: -1 }, { paqueteId: ids[0] }, { pesoLb: 0 }, { arancelLb: null }]) {
      expect(await previewLibre({ ...entrada, cargos: [{ ...cargos[0], ...cambio }, cargos[1]] })).toMatchObject({ exito: false });
    }
    expect(m.emitirFactura).not.toHaveBeenCalled();
    expect(await facturarLibre({ ...entrada, totalRevisado: 34.34 })).toMatchObject({ exito: true });
    expect(m.emitirFactura.mock.calls[0][0].lineas).toMatchObject([
      { cantidad: 1, precio: 8.99, porcentajeIva: 15 }, { cantidad: 2, precio: 10, porcentajeIva: 15 },
      { cantidad: 1, precio: 1, porcentajeIva: 0 },
    ]);
    const { descripcion } = m.emitirFactura.mock.calls[0][0];
    expect(descripcion).toContain("Tracking: TRK0 · TRK1");
    expect(descripcion.match(/WR\d/g)).toEqual(["WR0", "WR1"]);
    expect(descripcion).not.toMatch(/vence|vencimiento/i);
    expect(m.facturasCreate.mock.calls[0][0].fechaVencimiento).toBeInstanceOf(Date);
    expect(m.facturasCreate.mock.calls[0][0]).toMatchObject({ pesoTotalLb: 2, totalGeneral: 34.34, cargos: [...cargos].reverse() });
  });

  it("en enero bloquea bajo costo y registra la excepción autorizada en la factura", async () => {
    vi.setSystemTime(new Date("2027-01-03T15:00:00Z"));
    m.clientesFindById.mockReturnValue({ lean: async () => ({ ...cliente, asesorId: CLIENTE_ID }) });
    const entrada = {
      clienteId: CLIENTE_ID, asesorId: CLIENTE_ID,
      lineas: [{ ...servicio, tipo: "courier", servicio: "estandar", cantidad: 10, precioUnitario: 5.5 }],
    };
    expect(await previewLibre(entrada)).toMatchObject({ exito: false, requiereAutorizacion: true });
    expect(await facturarLibre({ ...entrada, motivoAutorizacion: "Prueba", usuario: { role: "bodega", id: CLIENTE_ID } })).toMatchObject({ exito: false });
    expect(m.emitirFactura).not.toHaveBeenCalled();
    const autorizada = { ...entrada, motivoAutorizacion: "Excepción aprobada", usuario: { role: "gerencia", id: CLIENTE_ID } };
    expect(await facturarLibre(autorizada)).toMatchObject({ exito: true });
    expect(m.facturasCreate.mock.calls[0][0]).toMatchObject({
      asesorId: CLIENTE_ID, autorizacionEnvio: { autorizadoPor: CLIENTE_ID, motivo: "Excepción aprobada" },
      comisionesEnvio: [{ tarifa: 5.5, margen: -1, comision: 0, zona: "roja" }],
    });
  });

  it("rechaza warehouses de otro cliente", async () => {
    const P1 = "64b000000000000000000021";
    m.paquetesFind.mockReturnValue({ lean: vi.fn().mockResolvedValue([{ _id: P1, pesoLb: 1, masterClienteId: "64b0000000000000000000ff", facturaId: null }]) });
    m.clientesFindById.mockReturnValue({ lean: vi.fn().mockResolvedValue({ ...cliente, _id: "64b0000000000000000000ff" }) });
    m.obtenerTarifasBase.mockResolvedValue({ fleteLb: 6.5, arancelLb: 1.99 });
    const r = await facturarLibre({ clienteId: CLIENTE_ID, paqueteIds: [P1], lineas: [] });
    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("otro cliente") });
    expect(m.emitirFactura).not.toHaveBeenCalled();
  });
});
