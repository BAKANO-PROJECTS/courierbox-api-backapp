import { expect, it, vi } from "vitest";
import { pedidoFactura, descripcionPedido } from "./pedido_factura";
import { sendFacturaEmitida } from "./email.service";

const send = vi.hoisted(() => vi.fn().mockResolvedValue({ data: { id: "qa" } }));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));
vi.mock("../config/env", () => ({ env: { EMAIL_FROM: "qa@example.org", RESEND_API_KEY: "mock" } }));

it("conserva tracking aunque exista WR y distingue piezas", () => {
  const p = { wr: "0001", trackingOriginal: "_ABC_123" };
  expect(descripcionPedido([p], ["0001"])).toBe("Tracking: _ABC_123\n0001");
  expect(pedidoFactura({ piezas: [{ tracking: "A" }, { tracking: "B" }] }).tracking).toBe("A, B");
  expect(descripcionPedido([], ["Servicio"])).toBe("Servicio");
});

it("el correo enlaza el pedido y conserva el acceso directo al pago", async () => {
  const portalUrl = "https://courierboxlogistics.com/pagos#transferencia=prueba";
  const datos = { to: "qa@example.org", clienteNombre: "QA", numeroFactura: "QA", pesoTotalLb: 1,
    totalFlete: 1, totalArancel: 0, totalIva: 0, totalGeneral: 1, portalUrl };
  await sendFacturaEmitida({ ...datos, paquetes: [pedidoFactura({ trackingOriginal: "_TEST_<1>", wr: "0001" })] });
  const html = send.mock.calls[0][0].html;
  expect(html).toContain(portalUrl + "&amp;vista=pedido");
  expect(html).toContain('href="' + portalUrl + '"');
  expect(html).toContain("_TEST_&lt;1&gt;");
  await sendFacturaEmitida(datos);
  expect(send.mock.calls[1][0].html).not.toContain("Ver mi pedido");
});
