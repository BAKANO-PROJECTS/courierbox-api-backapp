import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  paquetesFind: vi.fn(),
  paquetesUpdateMany: vi.fn(),
  clientesFindById: vi.fn(),
  clientesFindOne: vi.fn(),
  clientesFindByIdAndUpdate: vi.fn(),
  clientesFind: vi.fn(),
  facturasCreate: vi.fn(),
  emitirFactura: vi.fn(),
  createAndSendNotification: vi.fn(),
  obtenerIvaPorcentaje: vi.fn(),
  obtenerTarifasBase: vi.fn(),
  aliadosParaTarifas: vi.fn(),
}));

vi.mock("../models/index", () => ({
  models: {
    paquetes: { find: mocks.paquetesFind, updateMany: mocks.paquetesUpdateMany },
    masterClientes: { findById: mocks.clientesFindById, findOne: mocks.clientesFindOne, findByIdAndUpdate: mocks.clientesFindByIdAndUpdate, find: mocks.clientesFind },
    facturas: { create: mocks.facturasCreate },
  },
}));
vi.mock("./contifico.service", () => ({ contificoService: { emitirFactura: mocks.emitirFactura } }));
vi.mock("./configuracion_facturacion.service", () => ({
  IVA_PORCENTAJE_DEFECTO: 15,
  obtenerIvaPorcentaje: mocks.obtenerIvaPorcentaje,
  obtenerTarifasBase: mocks.obtenerTarifasBase,
  TARIFAS_BASE_DEFECTO: { fleteLb: 6.5, arancelLb: 1.99 },
}));
vi.mock("./aliados.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./aliados.service")>()),
  aliadosParaTarifas: mocks.aliadosParaTarifas,
}));
vi.mock("./ghl-webhook.service", () => ({ enviarWebhookFactura: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./notification.service", () => ({ createAndSendNotification: mocks.createAndSendNotification }));
vi.mock("../config/env", () => ({
  env: { FRONTEND_ORIGIN: ["https://courierboxlogistics.com"], CONTIFICO_PRODUCTO_FLETE: "CATB01", CONTIFICO_PRODUCTO_ARANCEL: "REEMB" },
}));

import { ALIADOS_DEFECTO } from "./aliados.service";
import {
  agruparLineas,
  calcularTotalesItems,
  cedulaValida,
  completarDatosCliente,
  facturarPaquetes,
  listarFacturables,
  identificacionValida,
  rucValido,
  validarClienteParaFactura,
} from "./facturacion.service";

describe("identificación ecuatoriana", () => {
  it("acepta cédulas reales y rechaza las mal formadas", () => {
    expect(cedulaValida("0954227641")).toBe(true);
    expect(cedulaValida("1710034065")).toBe(true);
    expect(cedulaValida("0954227642")).toBe(false); // dígito verificador
    expect(cedulaValida("2554227641")).toBe(false); // provincia
    expect(cedulaValida("095422764")).toBe(false);
  });

  it("acepta RUC de natural, de sociedad privada y el de consumidor final", () => {
    expect(rucValido("0954227641001")).toBe(true);
    expect(rucValido("0993388549001")).toBe(true); // Courier Box
    expect(rucValido("9999999999999")).toBe(true);
    expect(rucValido("0954227641002")).toBe(false);
    expect(identificacionValida("099338854")).toBe(false);
  });
});

describe("validarClienteParaFactura", () => {
  const base = { nombreOficial: "Diego Reyes", cedulaRuc: "0954227641", email: "d@x.com", telefono: "0995254965", direccion: "Gye" };

  it("un cliente completo está listo", () => {
    expect(validarClienteParaFactura(base, 120)).toEqual({ faltantes: [], consumidorFinalPosible: false, listo: true });
  });

  it("sin cédula no está listo, y por más de $50 ni consumidor final sirve", () => {
    const v = validarClienteParaFactura({ ...base, cedulaRuc: "" }, 120);
    expect(v.listo).toBe(false);
    expect(v.consumidorFinalPosible).toBe(false);
    expect(v.faltantes[0]).toMatchObject({ campo: "cedulaRuc", requerido: true, mensaje: expect.stringContaining("$50") });
  });

  it("sin cédula pero hasta $50 ofrece consumidor final", () => {
    const v = validarClienteParaFactura({ ...base, cedulaRuc: "" }, 42);
    expect(v.consumidorFinalPosible).toBe(true);
    expect(v.faltantes[0].mensaje).toContain("consumidor final");
  });

  it("una cédula mal escrita se marca como requerida, no como vacía", () => {
    const v = validarClienteParaFactura({ ...base, cedulaRuc: "0954227642" }, 10);
    expect(v.faltantes[0]).toMatchObject({ campo: "cedulaRuc", requerido: true, mensaje: expect.stringContaining("no es una cédula") });
  });

  it("correo, teléfono y dirección faltantes avisan pero no bloquean", () => {
    const v = validarClienteParaFactura({ nombreOficial: "X", cedulaRuc: "0954227641" }, 10);
    expect(v.listo).toBe(true);
    expect(v.faltantes.map((f) => f.campo)).toEqual(["email", "telefono", "direccion"]);
    expect(v.faltantes.every((f) => !f.requerido)).toBe(true);
  });
});

function lean<T>(value: T) {
  return { lean: vi.fn().mockResolvedValue(value), select: vi.fn().mockReturnThis(), populate: vi.fn().mockReturnThis() };
}

describe("completarDatosCliente", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rechaza una cédula inválida antes de tocar la base", async () => {
    const r = await completarDatosCliente(new mongoose.Types.ObjectId().toString(), { cedulaRuc: "1234567890" });
    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("no es válido") });
    expect(mocks.clientesFindByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("no deja poner la cédula de otro cliente", async () => {
    mocks.clientesFindOne.mockReturnValue(lean({ nombreOficial: "Otro", codigoCasillero: "CBX1" }));
    const r = await completarDatosCliente(new mongoose.Types.ObjectId().toString(), { cedulaRuc: "0954227641" });
    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("ya pertenece a Otro") });
  });

  it("rechaza un correo mal escrito antes de guardarlo", async () => {
    mocks.clientesFindOne.mockReturnValue(lean(null));
    const r = await completarDatosCliente(new mongoose.Types.ObjectId().toString(), { email: "diego@correo" });
    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("no es un correo válido") });
    expect(mocks.clientesFindByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("guarda sólo lo enviado, limpio", async () => {
    mocks.clientesFindOne.mockReturnValue(lean(null));
    const id = new mongoose.Types.ObjectId().toString();
    mocks.clientesFindByIdAndUpdate.mockReturnValue(lean({ _id: id, nombreOficial: "Diego", cedulaRuc: "0954227641", email: "d@x.com", telefono: "", direccion: "", codigoCasillero: "CBX9" }));

    const r = await completarDatosCliente(id, { cedulaRuc: " 095-422-7641 ", email: " d@x.com " });

    expect(mocks.clientesFindByIdAndUpdate).toHaveBeenCalledWith(id, { $set: { cedulaRuc: "0954227641", email: "d@x.com" } }, { new: true });
    expect(r).toMatchObject({ exito: true, cliente: { cedulaRuc: "0954227641" } });
  });
});

// Los casos heredados usan el flujo previo a la selección obligatoria de enero.
beforeEach(() => vi.setSystemTime(new Date("2026-12-30T17:00:00Z")));
afterEach(() => vi.useRealTimers());

describe("facturarPaquetes", () => {
  const clienteId = new mongoose.Types.ObjectId();
  const paquetes = [
    { _id: new mongoose.Types.ObjectId(), wr: "WR1", pesoLb: 10, contenido: "ropa", masterClienteId: clienteId, facturaId: null },
  ];
  const cliente = { _id: clienteId, nombreOficial: "Diego Reyes", cedulaRuc: "0954227641", email: "d@x.com", telefono: "099", direccion: "Gye", codigoCasillero: "CBX9" };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.obtenerIvaPorcentaje.mockResolvedValue(15);
    mocks.obtenerTarifasBase.mockResolvedValue({ fleteLb: 6.5, arancelLb: 1.99 });
    mocks.aliadosParaTarifas.mockResolvedValue(ALIADOS_DEFECTO);
    mocks.paquetesFind.mockReturnValue(lean(paquetes));
    mocks.clientesFindById.mockReturnValue(lean(cliente));
    mocks.facturasCreate.mockImplementation(async (doc: any) => ({ _id: new mongoose.Types.ObjectId(), ...doc }));
    mocks.paquetesUpdateMany.mockResolvedValue({});
    mocks.createAndSendNotification.mockResolvedValue({});
  });

  it("emite con las dos líneas por libra y guarda lo que el SRI respondió", async () => {
    mocks.emitirFactura.mockResolvedValue({
      exito: true, id: "ctf1", numero: "001-001-000000889", estadoSri: "autorizado",
      autorizacion: "07092026…", urlRide: "https://x/ride.pdf", urlXml: "https://x/xml/", mensaje: "Autorizado", raw: {},
    });

    const r = await facturarPaquetes([String(paquetes[0]._id)]);

    expect(r.exito).toBe(true);
    if (!r.exito) return;
    expect(r.factura).toMatchObject({ numeroFactura: "001-001-000000889", estadoSri: "autorizado", pdfUrl: "https://x/ride.pdf", totalGeneral: 94.65 });

    const input = mocks.emitirFactura.mock.calls[0][0];
    expect(input.cliente).toMatchObject({ identificacion: "0954227641", razonSocial: "Diego Reyes", direccion: "Gye" });
    expect(input.lineas).toEqual([
      { codigoProducto: "CATB01", cantidad: 10, precio: 6.5, porcentajeIva: 15 },
      { codigoProducto: "REEMB", cantidad: 10, precio: 1.99, porcentajeIva: 0 },
    ]);
    expect(mocks.facturasCreate).toHaveBeenCalledWith(expect.objectContaining({ contificoId: "ctf1", autorizacionSri: "07092026…", xmlUrl: "https://x/xml/" }));
    expect(mocks.paquetesUpdateMany).toHaveBeenCalledWith({ _id: { $in: [String(paquetes[0]._id)] } }, { $set: expect.objectContaining({ estado: "facturado" }) });
  });

  /** Antes se guardaba una factura TEMP-… y los paquetes quedaban "facturados" aunque Contifico fallara. */
  it("una emisión simulada nunca bloquea las cajas ni produce correo", async () => {
    mocks.emitirFactura.mockResolvedValue({ exito: true, estadoSri: "simulado", id: "", numero: "SIM-1" });
    expect(await facturarPaquetes([String(paquetes[0]._id)])).toMatchObject({ exito: false });
    expect(mocks.facturasCreate).not.toHaveBeenCalled();
    expect(mocks.paquetesUpdateMany).not.toHaveBeenCalled();
    expect(mocks.createAndSendNotification).not.toHaveBeenCalled();
  });

  it("si Contifico rechaza, no guarda factura ni marca paquetes", async () => {
    mocks.emitirFactura.mockResolvedValue({ exito: false, error: "cedula inválida" });

    const r = await facturarPaquetes([String(paquetes[0]._id)]);

    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("cedula inválida") });
    expect(mocks.facturasCreate).not.toHaveBeenCalled();
    expect(mocks.paquetesUpdateMany).not.toHaveBeenCalled();
  });

  it("sin cédula devuelve los faltantes en vez de mandar una factura que el SRI rechazaría", async () => {
    mocks.clientesFindById.mockReturnValue(lean({ ...cliente, cedulaRuc: "" }));

    const r = await facturarPaquetes([String(paquetes[0]._id)]);

    expect(r.exito).toBe(false);
    if (r.exito) return;
    expect(r.faltantes?.[0]).toMatchObject({ campo: "cedulaRuc", requerido: true });
    expect(mocks.emitirFactura).not.toHaveBeenCalled();
  });

  it("consumidor final sólo hasta $50: con 10 lb ($94.65) lo rechaza", async () => {
    mocks.clientesFindById.mockReturnValue(lean({ ...cliente, cedulaRuc: "" }));

    const r = await facturarPaquetes([String(paquetes[0]._id)], { consumidorFinal: true });

    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("$50") });
    expect(mocks.emitirFactura).not.toHaveBeenCalled();
  });

  it("consumidor final con un total chico factura al 9999999999999", async () => {
    mocks.paquetesFind.mockReturnValue(lean([{ ...paquetes[0], pesoLb: 2 }]));
    mocks.clientesFindById.mockReturnValue(lean({ ...cliente, cedulaRuc: "" }));
    mocks.emitirFactura.mockResolvedValue({ exito: true, id: "c", numero: "001-001-000000890", estadoSri: "enviado", autorizacion: "", urlRide: "", urlXml: "", mensaje: "Enviado SRI", raw: {} });

    const r = await facturarPaquetes([String(paquetes[0]._id)], { consumidorFinal: true });

    expect(r.exito).toBe(true);
    expect(mocks.emitirFactura.mock.calls[0][0].cliente.identificacion).toBe("9999999999999");
  });

  /** El IVA global manda en los totales y en la línea que va a Contifico. */
  it("con el IVA global en 0 % no cobra IVA y así lo manda a Contifico", async () => {
    mocks.obtenerIvaPorcentaje.mockResolvedValue(0);
    mocks.emitirFactura.mockResolvedValue({ exito: true, id: "c", numero: "001-001-000000891", estadoSri: "autorizado", autorizacion: "", urlRide: "", urlXml: "", mensaje: "", raw: {} });

    const r = await facturarPaquetes([String(paquetes[0]._id)]);

    expect(r.exito).toBe(true);
    if (!r.exito) return;
    expect(r.factura.totalGeneral).toBe(84.9);
    expect(mocks.emitirFactura.mock.calls[0][0].lineas[0]).toMatchObject({ codigoProducto: "CATB01", porcentajeIva: 0 });
  });

  /** El cliente pide que la factura salga a nombre de su empresa: un perfil alterno. */
  it("con perfilId factura con los datos de ese perfil y lo deja registrado en facturadoA", async () => {
    const perfilId = new mongoose.Types.ObjectId();
    mocks.clientesFindById.mockReturnValue(lean({
      ...cliente,
      perfilesFacturacion: [{ _id: perfilId, etiqueta: "Mi empresa", identificacion: "0993388549001", razonSocial: "Courier Box S.A.S.", email: "factura@courierbox.com", telefono: "", direccion: "Guayaquil" }],
    }));
    mocks.emitirFactura.mockResolvedValue({ exito: true, id: "c", numero: "001-001-000000892", estadoSri: "autorizado", autorizacion: "", urlRide: "", urlXml: "", mensaje: "", raw: {} });

    const r = await facturarPaquetes([String(paquetes[0]._id)], { perfilId: String(perfilId) });

    expect(r.exito).toBe(true);
    expect(mocks.emitirFactura.mock.calls[0][0].cliente).toMatchObject({ identificacion: "0993388549001", razonSocial: "Courier Box S.A.S.", email: "factura@courierbox.com" });
    expect(mocks.facturasCreate).toHaveBeenCalledWith(expect.objectContaining({
      facturadoA: { perfilId: String(perfilId), identificacion: "0993388549001", razonSocial: "Courier Box S.A.S.", email: "factura@courierbox.com" },
    }));
    expect(r.exito && r.factura.clienteNombre).toBe("Courier Box S.A.S.");
  });

  it("un perfil que ya no existe no factura a ciegas con los datos del cliente", async () => {
    const r = await facturarPaquetes([String(paquetes[0]._id)], { perfilId: new mongoose.Types.ObjectId().toString() });
    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("ya no existe") });
    expect(mocks.emitirFactura).not.toHaveBeenCalled();
  });

  it("no factura dos veces un paquete que ya tiene factura", async () => {
    mocks.paquetesFind.mockReturnValue(lean([{ ...paquetes[0], facturaId: new mongoose.Types.ObjectId() }]));

    const r = await facturarPaquetes([String(paquetes[0]._id)]);

    expect(r).toMatchObject({ exito: false, error: expect.stringContaining("ya tiene factura") });
  });
});

describe("tarifas por aliado", () => {
  const clienteId = new mongoose.Types.ObjectId();
  const cliente = { _id: clienteId, nombreOficial: "Diego Reyes", cedulaRuc: "0954227641", email: "d@x.com", telefono: "099", direccion: "Gye", codigoCasillero: "CBX9" };
  const caja = (wr: string, pesoLb: number, agencia: string) => ({ _id: new mongoose.Types.ObjectId(), wr, pesoLb, agencia, masterClienteId: clienteId, facturaId: null });
  const gracia = { ...ALIADOS_DEFECTO.find((a) => a.codigo === "GRACIABOX")!, tarifaFleteLb: 3.62 };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.obtenerIvaPorcentaje.mockResolvedValue(15);
    mocks.obtenerTarifasBase.mockResolvedValue({ fleteLb: 6.5, arancelLb: 1.99 });
    mocks.aliadosParaTarifas.mockResolvedValue(ALIADOS_DEFECTO.map((a) => (a.codigo === "GRACIABOX" ? gracia : a)));
    mocks.clientesFindById.mockReturnValue(lean(cliente));
    mocks.facturasCreate.mockImplementation(async (doc: any) => ({ _id: new mongoose.Types.ObjectId(), ...doc }));
    mocks.paquetesUpdateMany.mockResolvedValue({});
    mocks.createAndSendNotification.mockResolvedValue({});
    mocks.emitirFactura.mockResolvedValue({ exito: true, id: "c", numero: "001-001-1", estadoSri: "pendiente", autorizacion: "", urlRide: "", urlXml: "", mensaje: "", raw: {} });
  });

  it("una caja de Gracia Box sale con su flete especial y el arancel base", async () => {
    const p = caja("WR1", 10, "GRACIA BOX");
    mocks.paquetesFind.mockReturnValue(lean([p]));
    const r = await facturarPaquetes([String(p._id)]);
    expect(r.exito).toBe(true);
    expect(mocks.emitirFactura.mock.calls[0][0].lineas).toEqual([
      { codigoProducto: "CATB01", cantidad: 10, precio: 3.62, porcentajeIva: 15 },
      { codigoProducto: "REEMB", cantidad: 10, precio: 1.99, porcentajeIva: 0 },
    ]);
    expect(mocks.facturasCreate).toHaveBeenCalledWith(expect.objectContaining({ totalFlete: 36.2, totalArancel: 19.9, iva: 5.43, totalGeneral: 61.53 }));
  });

  it("si se mezclan tarifas, el flete se separa en una línea por precio", async () => {
    const a = caja("WR1", 2, "GRACIA BOX");
    const b = caja("WR2", 3, "COURIER BOX");
    mocks.paquetesFind.mockReturnValue(lean([a, b]));
    await facturarPaquetes([String(a._id), String(b._id)]);
    expect(mocks.emitirFactura.mock.calls[0][0].lineas).toEqual([
      { codigoProducto: "CATB01", cantidad: 2, precio: 3.62, porcentajeIva: 15 },
      { codigoProducto: "CATB01", cantidad: 3, precio: 6.5, porcentajeIva: 15 },
      { codigoProducto: "REEMB", cantidad: 5, precio: 1.99, porcentajeIva: 0 },
    ]);
  });

  it("la tarifa base configurada reemplaza a la de siempre", async () => {
    mocks.obtenerTarifasBase.mockResolvedValue({ fleteLb: 7, arancelLb: 2 });
    const p = caja("WR1", 1, "COURIER BOX");
    mocks.paquetesFind.mockReturnValue(lean([p]));
    await facturarPaquetes([String(p._id)]);
    expect(mocks.emitirFactura.mock.calls[0][0].lineas.map((l: any) => l.precio)).toEqual([7, 2]);
  });

  it("los totales suman cada grupo redondeado, igual que Contifico", () => {
    const items = [{ pesoLb: 1.1, fleteLb: 6.5, arancelLb: 1.99 }, { pesoLb: 2.2, fleteLb: 6.5, arancelLb: 1.99 }];
    expect(agruparLineas(items).flete).toEqual([{ precio: 6.5, libras: 3.3, total: 21.45 }]);
    expect(calcularTotalesItems(items, 0.15)).toMatchObject({ totalFlete: 21.45, totalArancel: 6.57, totalIva: 3.22, totalGeneral: 31.24 });
  });
});

describe("listarFacturables", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.obtenerIvaPorcentaje.mockResolvedValue(15);
    mocks.obtenerTarifasBase.mockResolvedValue({ fleteLb: 6.5, arancelLb: 1.99 });
    mocks.aliadosParaTarifas.mockResolvedValue(ALIADOS_DEFECTO);
  });

  it("también encuentra las cajas de un cliente buscando por su casillero", async () => {
    const clienteId = new mongoose.Types.ObjectId();
    mocks.clientesFind.mockReturnValue({ select: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue([{ _id: clienteId }]) });
    const query = { populate: vi.fn().mockReturnThis(), sort: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue([]) };
    mocks.paquetesFind.mockReturnValue(query);

    await listarFacturables("CBX640302");

    const filtro = mocks.paquetesFind.mock.calls[0][0];
    expect(filtro.$or).toContainEqual({ masterClienteId: { $in: [clienteId] } });
    expect(mocks.clientesFind).toHaveBeenCalledWith({ $or: [{ codigoCasillero: expect.any(RegExp) }, { nombreOficial: expect.any(RegExp) }] });
  });
});
