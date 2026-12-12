import { env } from "../config/env";
import { WHATSAPP_DISPLAY, whatsappLink } from "../config/contact";
import { getClient, emailError, escapeEmailHtml, safeEmailUrl, type EmailDeliveryResult } from "./email_base";

/** Electronic invoice issued at the counter and synced to Contifico. */
export async function sendFacturaEmitida(params: {
  to: string;
  clienteNombre: string;
  numeroFactura: string;
  codigoCasillero?: string;
  pesoTotalLb: number;
  totalFlete: number;
  totalArancel: number;
  totalIva: number;
  totalGeneral: number;
  pdfUrl?: string;
  paquetes?: Array<{ tracking?: string; referencia?: string; descripcion?: string; pesoLb?: number }>;
  /** Factura libre: servicios, ítems y seguro escritos a mano. */
  lineas?: Array<{ descripcion: string; cantidad: number; total: number }>;
  descuento?: number;
  /** DD/MM/AAAA */
  fechaVencimiento?: string;
  portalUrl?: string;
}): Promise<EmailDeliveryResult> {
  const client = getClient();
  if (!client) return { success: false, error: "RESEND_API_KEY no configurado" };
  if (!params.to) return { success: false, error: "Cliente sin correo" };

  const money = (n: number) => `$${(Number(n) || 0).toFixed(2)}`;

  const filas = (params.paquetes ?? [])
    .map(
      (p) => `
        <tr>
          <td style="padding:8px 10px; border-bottom:1px solid #2a2a2a; color:#f57c00; font-weight:bold;"><span style="overflow-wrap:anywhere;word-break:break-all">${escapeEmailHtml(p.tracking || p.referencia || "—")}</span>${p.tracking && p.referencia && p.referencia !== p.tracking ? `<br><small style="color:#ddd">${escapeEmailHtml(p.referencia)}</small>` : ""}</td>
          <td style="padding:8px 10px; border-bottom:1px solid #2a2a2a;">${escapeEmailHtml(p.descripcion)}</td>
          <td style="padding:8px 10px; border-bottom:1px solid #2a2a2a; text-align:right; color:#aaa;">${(Number(p.pesoLb) || 0).toFixed(2)} lb</td>
        </tr>`
    )
    .join("");

  const linea = (label: string, valor: string, destacado = false) => `
    <tr>
      <td style="padding:6px 0; color:${destacado ? "#fff" : "#999"}; font-size:${destacado ? "1rem" : "0.85rem"};">${label}</td>
      <td style="padding:6px 0; text-align:right; color:${destacado ? "#f57c00" : "#e0e0e0"}; font-weight:${destacado ? "bold" : "normal"}; font-size:${destacado ? "1.1rem" : "0.9rem"};">${valor}</td>
    </tr>`;

  try {
    const response = await client.emails.send({
      from: `Courier Box <${env.EMAIL_FROM}>`,
      to: params.to,
      subject: `Factura ${params.numeroFactura} · Courier Box`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <div style="background:#f57c00; padding:24px; border-radius:12px 12px 0 0;">
            <h1 style="color:#fff; margin:0; font-size:1.5rem;">Tu factura está lista</h1>
            <p style="color:rgba(255,255,255,0.85); margin:6px 0 0; font-size:0.85rem;">
              N° ${escapeEmailHtml(params.numeroFactura)}${params.codigoCasillero ? ` · Casillero ${escapeEmailHtml(params.codigoCasillero)}` : ""}
            </p>
          </div>
          <div style="background:#1a1a1a; color:#e0e0e0; padding:24px; border-radius:0 0 12px 12px;">
            <p>Hola <strong>${escapeEmailHtml(params.clienteNombre)}</strong>,</p>
            <p>Tu factura electrónica está lista.${filas ? " Revisa qué incluye tu pedido y el número de tracking de cada paquete." : ""}</p>
            ${filas && params.portalUrl?.includes("#transferencia=") ? `
              <div style="text-align:center;margin:20px 0">
                <a href="${safeEmailUrl(params.portalUrl + "&vista=pedido")}" style="display:inline-block;background:#f57c00;color:#141414;font-weight:bold;padding:13px 24px;border-radius:8px;text-decoration:none">Ver mi pedido</a>
                <p style="font-size:12px;color:#ccc">Este enlace privado es válido durante 30 días.</p>
              </div>` : ""}

            ${
              filas
                ? `<table style="width:100%; border-collapse:collapse; margin:18px 0; font-size:0.85rem;">
                     <thead><tr>
                       <th style="text-align:left; padding:8px 10px; color:#888; font-size:0.72rem; text-transform:uppercase; border-bottom:1px solid #333;">Tracking / guía</th>
                       <th style="text-align:left; padding:8px 10px; color:#888; font-size:0.72rem; text-transform:uppercase; border-bottom:1px solid #333;">Descripción</th>
                       <th style="text-align:right; padding:8px 10px; color:#888; font-size:0.72rem; text-transform:uppercase; border-bottom:1px solid #333;">Peso</th>
                     </tr></thead>
                     <tbody>${filas}</tbody>
                   </table>`
                : ""
            }

            <table style="width:100%; border-collapse:collapse; margin:18px 0; padding:12px; background:#252525; border-radius:8px;">
              ${(params.lineas ?? []).map((l) => linea(`${escapeEmailHtml(l.descripcion)} × ${Number(l.cantidad) || 0}`, money(l.total))).join("")}
              ${!params.lineas || params.totalFlete > 0 ? linea(`Flete (${(Number(params.pesoTotalLb) || 0).toFixed(2)} lb)`, money(params.totalFlete)) : ""}
              ${!params.lineas || params.totalArancel > 0 ? linea("Arancel", money(params.totalArancel)) : ""}
              ${params.descuento ? linea("Descuento", `-${money(params.descuento)}`) : ""}
              ${linea("IVA", money(params.totalIva))}
              ${linea("Total a pagar", money(params.totalGeneral), true)}
              ${params.fechaVencimiento ? linea("Vence", escapeEmailHtml(params.fechaVencimiento)) : ""}
            </table>

            ${
              params.pdfUrl
                ? `<div style="text-align:center; margin:20px 0;">
                     <a href="${safeEmailUrl(params.pdfUrl)}" style="background:#f57c00; color:#fff; padding:12px 28px; border-radius:8px; text-decoration:none; font-weight:bold; display:inline-block;">
                       Descargar factura (PDF)
                     </a>
                   </div>`
                : ""
            }

            ${
              params.portalUrl
                ? `<div style="text-align:center; margin:12px 0;">
                     <a href="${safeEmailUrl(params.portalUrl)}" style="border:1px solid #f57c00; color:#f57c00; padding:11px 24px; border-radius:8px; text-decoration:none; font-weight:bold; display:inline-block;">
                       Pagar y coordinar retiro
                     </a>
                   </div>`
                : ""
            }

            <div style="text-align:center; margin:16px 0 4px;">
              <a href="${safeEmailUrl(
                whatsappLink(
                  `Hola Courier Box, soy ${params.clienteNombre}. Tengo una consulta sobre mi pedido de la factura ${params.numeroFactura}.${params.paquetes?.[0]?.tracking ? " Tracking: " + params.paquetes[0].tracking : ""}`
                )
              )}" style="background:#25D366; color:#fff; padding:11px 24px; border-radius:8px; text-decoration:none; font-weight:bold; display:inline-block;">
                Escríbenos por WhatsApp
              </a>
              <p style="color:#777; font-size:0.72rem; margin:8px 0 0;">${WHATSAPP_DISPLAY}</p>
            </div>

            <p style="color:#666; font-size:0.8rem; margin-top:24px;">Courier Box Logistics · courierboxlogistics.com</p>
          </div>
        </div>
      `,
    });
    if (response.error) return { success: false, error: response.error.message };
    console.log(`[email] factura ${params.numeroFactura} sent to ${params.to}`);
    return { success: true, providerId: response.data?.id };
  } catch (err) {
    console.error("[email] failed to send factura:", err);
    return { success: false, error: emailError(err) };
  }
}
