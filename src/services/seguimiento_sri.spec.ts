import { expect, it, vi } from "vitest";
import type { IFactura } from "../models/factura.model";
import { revisarSri } from "./facturacion_seguimiento";

const m = vi.hoisted(() => ({ consultarDocumento: vi.fn(), updateOne: vi.fn(), enviarSri: vi.fn() }));
vi.mock("../models/index", () => ({ models: { facturas: m } }));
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
