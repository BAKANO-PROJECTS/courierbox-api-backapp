import { afterEach, expect, it, vi } from "vitest";
import { enlaceTransferencia, validarEnlace } from "./enlace_transferencia";
vi.mock("../config/env", () => ({ env: { JWT_SECRET: "solo-prueba", FRONTEND_ORIGIN: ["https://courierboxlogistics.com"] } }));
const id = "0123456789abcdef01234567";
afterEach(() => { vi.useRealTimers(); });
it("autoriza solo la factura enlazada", () => {
  const url = new URL(enlaceTransferencia(id));
  expect(url.pathname).toBe("/pagos");
  const token = url.hash.split("=")[1];
  expect(validarEnlace(token)).toBe(id);
  expect(validarEnlace("f" + token.slice(1))).toBeNull();
  expect(validarEnlace(undefined)).toBeNull();
});
it("caduca a los treinta días", () => {
  vi.useFakeTimers();
  const token = enlaceTransferencia(id).split("=")[1];
  vi.setSystemTime(Date.now() + 30 * 86400000);
  expect(validarEnlace(token)).toBeNull();
});
