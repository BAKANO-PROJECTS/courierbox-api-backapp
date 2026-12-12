import { env } from "../config/env";
import { WHATSAPP_DISPLAY, whatsappLink } from "../config/contact";
import { getClient, emailError, escapeEmailHtml, safeEmailUrl, type EmailDeliveryResult } from "./email_base";

export async function sendCredenciales(params: {
  to: string;
  name: string;
  email: string;
  password: string;
  role: string;
  loginUrl: string;
}): Promise<void> {
  const client = getClient();
  if (!client) return;

  const roleLabel =
    params.role === "admin"
      ? "Administrador"
      : params.role === "asesor"
        ? "Asesor de compras"
        : "Usuario";

  try {
    await client.emails.send({
      from: `Courier Box <${env.EMAIL_FROM}>`,
      to: params.to,
      subject: `Tus credenciales de acceso · Courier Box`,
      text: `Hola ${params.name},

Se ha creado una cuenta para ti en el panel de administraci\u00f3n de Courier Box.

Tus credenciales de acceso son:

  Correo:      ${params.email}
  Contrase\u00f1a:  ${params.password}
  Rol:         ${roleLabel}

Ingresa aqu\u00ed: ${params.loginUrl}

Por seguridad, te recomendamos cambiar tu contrase\u00f1a despu\u00e9s de iniciar sesi\u00f3n.

--
Courier Box Logistics`,
    });
    console.log(`[email] credentials sent to ${params.to}`);
  } catch (err) {
    console.error("[email] failed to send credentials:", err);
  }
}

/** Acknowledges a self-service purchase request from the public site. */
export async function sendSolicitudRecibida(params: {
  to: string;
  clienteNombre: string;
  folio: string;
  totalItems: number;
  subtotal: number;
  comisionEstimada: number;
  totalEstimado: number;
  items?: Array<{ titulo?: string; url?: string; cantidad?: number }>;
}): Promise<EmailDeliveryResult> {
  const client = getClient();
  if (!client) return { success: false, error: "RESEND_API_KEY no configurado" };
  if (!params.to) return { success: false, error: "Solicitud sin correo" };

  const money = (n: number) => `$${(Number(n) || 0).toFixed(2)}`;

  const filas = (params.items ?? [])
    .map(
      (i) => `
        <tr>
          <td style="padding:8px 10px; border-bottom:1px solid #2a2a2a;">${escapeEmailHtml(i.titulo)}</td>
          <td style="padding:8px 10px; border-bottom:1px solid #2a2a2a; text-align:right; color:#aaa;">x${Number(i.cantidad) || 1}</td>
        </tr>`
    )
    .join("");

  try {
    const response = await client.emails.send({
      from: `Courier Box <${env.EMAIL_FROM}>`,
      to: params.to,
      subject: `Recibimos tu solicitud de compra #${params.folio}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <div style="background:#f57c00; padding:24px; border-radius:12px 12px 0 0;">
            <h1 style="color:#fff; margin:0; font-size:1.5rem;">Solicitud recibida</h1>
            <p style="color:rgba(255,255,255,0.85); margin:6px 0 0; font-size:0.85rem;">Folio #${escapeEmailHtml(params.folio)}</p>
          </div>
          <div style="background:#1a1a1a; color:#e0e0e0; padding:24px; border-radius:0 0 12px 12px;">
            <p>Hola <strong>${escapeEmailHtml(params.clienteNombre)}</strong>,</p>
            <p>
              Recibimos tu solicitud de <strong>${params.totalItems}</strong> producto(s).
              Un asesor la revisa y te confirma disponibilidad y el total final.
            </p>

            ${
              filas
                ? `<table style="width:100%; border-collapse:collapse; margin:18px 0; font-size:0.85rem;"><tbody>${filas}</tbody></table>`
                : ""
            }

            <div style="padding:14px 16px; background:#252525; border-radius:8px; border-left:3px solid #f57c00;">
              <table style="width:100%; font-size:0.9rem;">
                <tr><td style="color:#999; padding:4px 0;">Productos + envío en EE.UU.</td><td style="text-align:right;">${money(params.subtotal)}</td></tr>
                <tr><td style="color:#999; padding:4px 0;">Comisión estimada</td><td style="text-align:right;">${money(params.comisionEstimada)}</td></tr>
                <tr><td style="color:#fff; padding:8px 0 0; font-weight:bold;">Total estimado</td><td style="text-align:right; color:#f57c00; font-size:1.15rem; font-weight:bold; padding-top:8px;">${money(params.totalEstimado)}</td></tr>
              </table>
            </div>

            <p style="color:#888; font-size:0.78rem; margin-top:14px;">
              Es una estimación: no incluye el flete internacional a Ecuador ni impuestos aduaneros,
              que dependen del peso y la categoría del producto.
            </p>

            <div style="text-align:center; margin:20px 0 4px;">
              <a href="${safeEmailUrl(
                whatsappLink(
                  `Hola Courier Box, soy ${params.clienteNombre}. Envié la solicitud de compra #${params.folio} y quiero confirmarla.`
                )
              )}" style="background:#25D366; color:#fff; padding:12px 28px; border-radius:8px; text-decoration:none; font-weight:bold; display:inline-block;">
                Confirmar por WhatsApp
              </a>
              <p style="color:#777; font-size:0.72rem; margin:8px 0 0;">${WHATSAPP_DISPLAY}</p>
            </div>

            <p style="color:#666; font-size:0.8rem; margin-top:24px;">Courier Box Logistics · courierboxlogistics.com</p>
          </div>
        </div>
      `,
    });
    if (response.error) return { success: false, error: response.error.message };
    console.log(`[email] solicitud ${params.folio} sent to ${params.to}`);
    return { success: true, providerId: response.data?.id };
  } catch (err) {
    console.error("[email] failed to send solicitud:", err);
    return { success: false, error: emailError(err) };
  }
}
