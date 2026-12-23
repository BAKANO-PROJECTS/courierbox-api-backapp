import { expect, it, vi } from "vitest";
import { notificarFactura } from "./correo_factura";
const enviar = vi.hoisted(() => vi.fn());
vi.mock("./notification.service", () => ({ createAndSendNotification: enviar }));

const input = {
  evento: "factura_emitida", operacionTipo: "factura", operacionId: "001", destinatario: "qa@example.test", payload: {},
} as const;

it("espera el resultado del canal de correo y no lo confunde con WhatsApp", async () => {
  enviar.mockResolvedValueOnce({ entregas: [{ canal: "whatsapp", estado: "listo" }, { canal: "email", estado: "enviada" }] });
  expect(await notificarFactura(input)).toBe("enviado");
  enviar.mockResolvedValueOnce({ entregas: [{ canal: "email", estado: "fallida" }] });
  expect(await notificarFactura(input)).toBe("fallido");
  enviar.mockRejectedValueOnce(new Error("timeout"));
  expect(await notificarFactura(input)).toBe("sin_confirmar");
});

it("respeta no notificar y la ausencia de datos de contacto", async () => {
  enviar.mockClear();
  expect(await notificarFactura(input, false)).toBe("omitido");
  expect(await notificarFactura({ ...input, destinatario: "" })).toBe("sin_correo");
  expect(enviar).not.toHaveBeenCalled();
});

it("distingue los registros anteriores sin entrega por canal de los envíos confirmados", async () => {
  enviar.mockResolvedValueOnce({ canal: "email", estado: "enviando", entregas: [] });
  expect(await notificarFactura(input)).toBe("sin_confirmar");
  enviar.mockResolvedValueOnce({ canal: "email", estado: "enviada", providerId: "aceptado", entregas: [] });
  expect(await notificarFactura(input)).toBe("enviado");
});
