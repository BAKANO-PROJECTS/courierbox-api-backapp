import { describe, expect, it } from "vitest";
import { comprobantePagoHtml } from "./pago_comprobante.email";

const pago = {
  numero: "PAYMENT-00012",
  fecha: "2026-12-08T15:00:00.000Z",
  tipo: "transferencia",
  monto: 45.5,
  moneda: "USD",
  referencia: "<b>123</b>",
  estado: "por_verificar",
  facturas: [{ numeroFactura: "001-001-000000010", monto: 45.5 }],
  cliente: { nombreOficial: "ANA <script>", codigoCasillero: "CB-1" },
};

describe("comprobante de pago por email", () => {
  it("lleva número, facturas y total, y escapa lo que escribió la gente", () => {
    const html = comprobantePagoHtml(pago);
    expect(html).toContain("PAYMENT-00012");
    expect(html).toContain("001-001-000000010");
    expect(html).toContain("$45.50");
    expect(html).toContain("Por verificar");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;b&gt;123&lt;/b&gt;");
  });
});
