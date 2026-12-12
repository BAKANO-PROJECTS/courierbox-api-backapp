import { beforeEach, expect, it, vi } from "vitest";
import { limpiarCacheProductos, resolverProductoId } from "./contifico_catalogo";

const get = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { create: () => ({ get }) } }));
vi.mock("../config/env", () => ({ env: { CONTIFICO_API_URL: "https://example.org/api/v1/" } }));
beforeEach(() => { limpiarCacheProductos(); get.mockReset(); });

it("busca Delivery en v2 y no lo confunde con el de aeropuerto", async () => {
  get.mockResolvedValue({ data: { results: [
    { codigo: "DELAIRPORT", id: "a", estado: "A" },
    { codigo: "DLV001", id: "b", estado: "A", para_pos: false },
  ] } });
  expect(await resolverProductoId("DLV001")).toBe("b");
  expect(get.mock.calls[0]![0]).toBe("https://example.org/api/v2/producto/");
});

it("rechaza códigos ausentes o inactivos sin elegir el primer producto", async () => {
  get.mockResolvedValue({ data: { results: [
    { codigo: "DELAIRPORT", id: "a", estado: "A" },
    { codigo: "DLV001", id: "b", estado: "I" },
  ] } });
  await expect(resolverProductoId("DLV001")).rejects.toThrow("DLV001");
});
