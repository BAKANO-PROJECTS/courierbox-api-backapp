import { expect, it, vi } from "vitest";
import type { IFactura } from "../models/factura.model";
import { revisarSri } from "./facturacion_seguimiento";

const m = vi.hoisted(() => ({ findById: vi.fn(), consultarDocumento: vi.fn(), updateOne: vi.fn(), enviarSri: vi.fn() }));
vi.mock("../models/index", () => ({ models: { facturas: m, masterClientes: { findById: () => ({ select: () => ({ lean: async () => null }) }) } } }));
vi.mock("./contifico.service", () => ({ contificoService: m }));

const factura = () => ({ contificoId: "abc", estadoSri: "enviado", estado: "pagada" } as IFactura);

it("confirma la autorización sin cambiar el pago", async () => {
  const f = factura();
  m.consultarDocumento.mockResolvedValue({ id: "abc", estadoSri: "autorizado", autorizacion: "clave" });
  m.updateOne.mockResolvedValue({ matchedCount: 1 });
  expect(await revisarSri(f)).toBe("autorizado");
  expect(f).toMatchObject({ estado: "pagada", autorizadaEn: expect.any(Date), autorizacionSri: "clave" });
});

it("mantiene el último estado si Contífico falla", async () => {
  const f = factura();
  m.consultarDocumento.mockRejectedValue(new Error("timeout"));
  expect(await revisarSri(f)).toBeNull();
  expect(f.estadoSri).toBe("enviado");
  expect(m.updateOne.mock.calls.at(-1)?.[1]).toEqual({ $set: { sriRevisadoEn: expect.any(Date) } });
});

it("no reenvía rechazos ni pisa una revisión concurrente", async () => {
  const f = factura();
  m.consultarDocumento.mockResolvedValue({ id: "abc", estadoSri: "rechazado" });
  m.updateOne.mockResolvedValue({ matchedCount: 0 });
  expect(await revisarSri(f)).toBeNull();
  expect(f.estadoSri).toBe("enviado");
  expect(m.enviarSri).not.toHaveBeenCalled();
});

it("recupera el PDF y XML que llegan después de autorizar, sin emitir ni reenviar", async () => {
  const { sincronizarFacturaSri } = await import("./facturacion_seguimiento");
  const f = { ...factura(), estadoSri: "autorizado", pdfUrl: "", xmlUrl: "", autorizacionSri: "1".repeat(49) };
  m.findById.mockResolvedValue(f);
  m.consultarDocumento.mockResolvedValue({ id: "abc", estadoSri: "autorizado", urlRide: "https://example.org/ride", urlXml: "https://example.org/xml" });
  m.updateOne.mockResolvedValue({ matchedCount: 1 });
  const r = await sincronizarFacturaSri("655000000000000000000001");
  expect(r).toMatchObject({ exito: true, factura: { pdfUrl: "https://example.org/ride", xmlUrl: "https://example.org/xml" } });
  expect(m.enviarSri).not.toHaveBeenCalled();
});

it("una consulta incompleta no degrada una factura ya autorizada", async () => {
  const f = factura();
  f.estadoSri = "autorizado";
  m.consultarDocumento.mockResolvedValue({ id: "abc", estadoSri: "firmado" });
  m.updateOne.mockResolvedValue({ matchedCount: 1 });
  expect(await revisarSri(f)).toBeNull();
  expect(f.estadoSri).toBe("autorizado");
});

it("muestra el resultado si el cron confirmó la firma mientras se consultaba", async () => {
  const { sincronizarFacturaSri } = await import("./facturacion_seguimiento");
  const f = { ...factura(), estadoSri: "firmado", sriRevisadoEn: new Date(1) };
  m.findById.mockResolvedValueOnce(f).mockResolvedValueOnce({
    ...f, estadoSri: "autorizado", sriRevisadoEn: new Date(2), pdfUrl: "https://example.org/ride",
  });
  m.consultarDocumento.mockResolvedValue({ id: "abc", estadoSri: "firmado" });
  m.updateOne.mockResolvedValue({ matchedCount: 0 });
  expect(await sincronizarFacturaSri("655000000000000000000001")).toMatchObject({
    exito: true, factura: { estadoSri: "autorizado", pdfUrl: "https://example.org/ride" },
  });
  expect(m.enviarSri).not.toHaveBeenCalled();
});

it("actualiza Firmado, Enviado y Autorizado en el mismo documento sin afectar el cobro", async () => {
  const f = factura();
  f.estadoSri = "firmado";
  m.updateOne.mockResolvedValue({ matchedCount: 1 });
  m.consultarDocumento.mockResolvedValueOnce({ id: "abc", estadoSri: "enviado" })
    .mockResolvedValueOnce({ id: "abc", estadoSri: "autorizado", autorizacion: "1".repeat(49) });
  expect(await revisarSri(f)).toBe("enviado");
  expect(await revisarSri(f)).toBe("autorizado");
  expect(f).toMatchObject({ estado: "pagada", autorizadaEn: expect.any(Date), autorizacionSri: "1".repeat(49) });
  expect(m.enviarSri).not.toHaveBeenCalled();
});
