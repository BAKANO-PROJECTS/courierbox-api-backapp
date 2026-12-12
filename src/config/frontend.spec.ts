import { describe, expect, it, vi } from "vitest";
import { frontendConfig } from "./frontend";

const send = vi.hoisted(() => vi.fn().mockResolvedValue({ data: { id: "prueba" } }));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));
vi.mock("./env", async () => {
  const { frontendConfig } = await import("./frontend");
  return { env: {
    ...frontendConfig(["http://localhost:5173", "https://courierboxlogistics.com"]),
    EMAIL_FROM: "qa@example.org", RESEND_API_KEY: "mock",
  } };
});

import { env } from "./env";
import { sendFacturaEmitida, sendGestionLifecycleEmail } from "../services/email.service";

describe("Enlaces públicos de CourierBox", () => {
  it("separa la lista de permisos del destino de los enlaces", () => {
    for (const lista of [[], ["http://localhost:5173"], ["https://preview.example.org"]]) {
      const cfg = frontendConfig(lista);
      expect(cfg.CORS_ORIGINS).toEqual(lista);
      expect(cfg.FRONTEND_ORIGIN[0] + "/rastrear").toBe("https://courierboxlogistics.com/rastrear");
    }
  });

  it("genera el HTML real de pagos y gestión con el dominio público y conserva el token", async () => {
    const origen = env.FRONTEND_ORIGIN[0];
    await sendFacturaEmitida({
      to: "qa@example.org", clienteNombre: "QA", numeroFactura: "prueba",
      pesoTotalLb: 1, totalFlete: 1, totalArancel: 0, totalIva: 0, totalGeneral: 1,
      portalUrl: origen + "/pagos",
    });
    await sendGestionLifecycleEmail({
      to: "qa@example.org", clientName: "QA", title: "QA", subject: "QA", message: "QA",
      viewUrl: origen + "/compra/token-de-prueba",
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0].html).toContain('href="https://courierboxlogistics.com/pagos"');
    expect(send.mock.calls[1]![0].html).toContain('href="https://courierboxlogistics.com/compra/token-de-prueba"');
    for (const [correo] of send.mock.calls) expect(correo.html).not.toContain("localhost");
  });
});
