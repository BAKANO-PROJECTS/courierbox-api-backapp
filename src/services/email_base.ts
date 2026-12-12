import { Resend } from "resend";
import { env } from "../config/env";

let resend: Resend | null = null;

export interface EmailDeliveryResult {
  success: boolean;
  providerId?: string;
  error?: string;
}

export function escapeEmailHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[character] || character);
}

export function safeEmailUrl(value: string): string {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("URL de correo no permitida");
  return escapeEmailHtml(url.toString());
}

export async function sendGestionLifecycleEmail(params: {
  to: string;
  clientName: string;
  subject: string;
  title: string;
  message: string;
  viewUrl: string;
}): Promise<EmailDeliveryResult> {
  const client = getClient();
  if (!client) return { success: false, error: "RESEND_API_KEY no configurado" };
  try {
    const clientName = escapeEmailHtml(params.clientName);
    const title = escapeEmailHtml(params.title);
    const message = escapeEmailHtml(params.message);
    const viewUrl = safeEmailUrl(params.viewUrl);
    const response = await client.emails.send({
      from: `Courier Box <${env.EMAIL_FROM}>`,
      to: params.to,
      subject: params.subject,
      html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;background:#17130f;color:#fff;padding:24px;border-radius:12px"><h1 style="color:#f57c00">${title}</h1><p>Hola <strong>${clientName}</strong>,</p><p>${message}</p><p style="text-align:center;margin:24px 0"><a href="${viewUrl}" style="background:#f57c00;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold">Ver mi compra</a></p></div>`,
    });
    if (response.error) return { success: false, error: response.error.message };
    return { success: true, providerId: response.data?.id };
  } catch (err) {
    return { success: false, error: emailError(err) };
  }
}

export function emailError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error || "Error desconocido al enviar correo");
}

export function getClient(): Resend | null {
  if (!env.RESEND_API_KEY) {
    console.warn("[email] RESEND_API_KEY not configured — skipping email");
    return null;
  }
  if (!resend) {
    resend = new Resend(env.RESEND_API_KEY);
  }
  return resend;
}
