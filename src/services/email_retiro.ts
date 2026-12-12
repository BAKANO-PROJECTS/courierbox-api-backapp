import { env } from "../config/env";
import { WHATSAPP_DISPLAY, whatsappLink } from "../config/contact";
import { getClient, emailError, escapeEmailHtml, safeEmailUrl, type EmailDeliveryResult } from "./email_base";

/**
 * Counter pickup receipt. Replaces the paper slip the client used to sign:
 * they get the signed PDF plus the itemised list of what they took.
 */
export async function sendRetiroCounterComprobante(params: {
  to: string;
  clienteNombre: string;
  folio: string;
  totalPaquetes: number;
  totalPesoLb: number;
  totalValor: number;
  comprobanteUrl?: string;
  firmaUrl?: string;
  retiradoPor?: string;
  items?: Array<{ referencia?: string; descripcion?: string; pesoLb?: number }>;
  portalUrl?: string;
}): Promise<EmailDeliveryResult> {
  const client = getClient();
  if (!client) return { success: false, error: "RESEND_API_KEY no configurado" };
  if (!params.to) return { success: false, error: "Cliente sin correo" };

  const fecha = new Date().toLocaleString("es-EC", { dateStyle: "long", timeStyle: "short" });

  const itemsHtml = (params.items ?? [])
    .map(
      (item) => `
        <tr>
          <td style="padding:8px 10px; border-bottom:1px solid #2a2a2a; color:#f57c00; font-weight:bold;">${escapeEmailHtml(item.referencia)}</td>
          <td style="padding:8px 10px; border-bottom:1px solid #2a2a2a;">${escapeEmailHtml(item.descripcion)}</td>
          <td style="padding:8px 10px; border-bottom:1px solid #2a2a2a; text-align:right; color:#aaa;">${(Number(item.pesoLb) || 0).toFixed(2)} lb</td>
        </tr>`
    )
    .join("");

  const comprobanteBoton = params.comprobanteUrl
    ? `<div style="text-align:center; margin:24px 0;">
         <a href="${safeEmailUrl(params.comprobanteUrl)}" style="background:#f57c00; color:#fff; padding:12px 28px; border-radius:8px; text-decoration:none; font-weight:bold; display:inline-block;">
           Descargar comprobante firmado (PDF)
         </a>
       </div>`
    : "";

  // No CRM: the client reaches us by opening a prefilled chat on our own line.
  const whatsappBoton = `
    <div style="text-align:center; margin:16px 0 4px;">
      <a href="${safeEmailUrl(
        whatsappLink(
          `Hola Courier Box, soy ${params.clienteNombre}. Tengo una consulta sobre mi retiro #${params.folio}.`
        )
      )}" style="background:#25D366; color:#fff; padding:11px 24px; border-radius:8px; text-decoration:none; font-weight:bold; display:inline-block;">
        Escríbenos por WhatsApp
      </a>
      <p style="color:#777; font-size:0.72rem; margin:8px 0 0;">${WHATSAPP_DISPLAY}</p>
    </div>`;

  const firmaHtml = params.firmaUrl
    ? `<div style="margin:16px 0; text-align:center;">
         <p style="color:#999; font-size:0.8rem; margin:0 0 6px;">Firma registrada</p>
         <img src="${safeEmailUrl(params.firmaUrl)}" alt="Firma" style="max-width:240px; background:#fff; border-radius:8px; border:1px solid #333; padding:4px;" />
       </div>`
    : "";

  try {
    const response = await client.emails.send({
      from: `Courier Box <${env.EMAIL_FROM}>`,
      to: params.to,
      subject: `Comprobante de retiro #${params.folio} · Courier Box`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <div style="background: #f57c00; padding: 24px; border-radius: 12px 12px 0 0;">
            <h1 style="color:#fff; margin:0; font-size:1.5rem;">Retiro confirmado</h1>
            <p style="color:rgba(255,255,255,0.85); margin:6px 0 0; font-size:0.85rem;">Folio #${escapeEmailHtml(params.folio)} · ${escapeEmailHtml(fecha)}</p>
          </div>
          <div style="background:#1a1a1a; color:#e0e0e0; padding:24px; border-radius:0 0 12px 12px;">
            <p>Hola <strong>${escapeEmailHtml(params.clienteNombre)}</strong>,</p>
            <p>Confirmamos la entrega de <strong>${params.totalPaquetes}</strong> paquete(s) en nuestro counter${
              params.retiradoPor && params.retiradoPor !== params.clienteNombre
                ? `, retirados por <strong>${escapeEmailHtml(params.retiradoPor)}</strong>`
                : ""
            }.</p>

            <table style="width:100%; border-collapse:collapse; margin:18px 0; font-size:0.85rem;">
              <thead>
                <tr>
                  <th style="text-align:left; padding:8px 10px; color:#888; font-size:0.72rem; text-transform:uppercase; letter-spacing:0.06em; border-bottom:1px solid #333;">Referencia</th>
                  <th style="text-align:left; padding:8px 10px; color:#888; font-size:0.72rem; text-transform:uppercase; letter-spacing:0.06em; border-bottom:1px solid #333;">Descripción</th>
                  <th style="text-align:right; padding:8px 10px; color:#888; font-size:0.72rem; text-transform:uppercase; letter-spacing:0.06em; border-bottom:1px solid #333;">Peso</th>
                </tr>
              </thead>
              <tbody>${itemsHtml}</tbody>
            </table>

            <div style="padding:12px 16px; background:#252525; border-radius:8px; border-left:3px solid #f57c00;">
              <span style="color:#999; font-size:0.8rem;">Peso total</span>
              <strong style="color:#f57c00; font-size:1.05rem; display:block;">${(Number(params.totalPesoLb) || 0).toFixed(2)} lb</strong>
            </div>

            ${comprobanteBoton}
            ${whatsappBoton}
            ${firmaHtml}

            <p style="color:#666; font-size:0.8rem; margin-top:24px;">
              Guarda este correo como respaldo de tu retiro. Courier Box Logistics · courierboxlogistics.com
            </p>
          </div>
        </div>
      `,
    });
    if (response.error) return { success: false, error: response.error.message };
    console.log(`[email] retiro counter sent to ${params.to}`);
    return { success: true, providerId: response.data?.id };
  } catch (err) {
    console.error("[email] failed to send retiro counter:", err);
    return { success: false, error: emailError(err) };
  }
}
