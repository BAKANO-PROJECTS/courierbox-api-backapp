import { env } from "../config/env";
import { emailError, escapeEmailHtml, getClient, type EmailDeliveryResult } from "./email.service";

/** El comprobante de un pago de facturas, para el botón "Enviar por email" de Pagos. */

export interface ComprobantePago {
  numero: string;
  fecha: Date | string;
  tipo: string;
  monto: number;
  moneda: string;
  referencia: string;
  estado: string;
  facturas: { numeroFactura: string; monto: number }[];
  cliente: { nombreOficial: string; codigoCasillero?: string };
}

const TIPO: Record<string, string> = { transferencia: "Transferencia", deposito: "Depósito", efectivo: "Efectivo", tarjeta: "Tarjeta", otro: "Otro" };
const ESTADO: Record<string, string> = { por_verificar: "Por verificar", verificado: "Verificado", devuelto: "Devuelto", anulado: "Anulado" };

const money = (n: number) => `$${(Number(n) || 0).toFixed(2)}`;
const fecha = (f: Date | string) => new Date(f).toLocaleDateString("es-EC", { timeZone: "America/Guayaquil", dateStyle: "long" });

/** Negro sobre blanco, como el comprobante impreso: se lee igual en cualquier cliente de correo. */
export function comprobantePagoHtml(p: ComprobantePago): string {
  const e = escapeEmailHtml;
  const fila = (label: string, valor: string) =>
    `<tr><td style="padding:6px 0;color:#555;font-size:14px;">${label}</td><td style="padding:6px 0;text-align:right;color:#000;font-size:14px;">${valor}</td></tr>`;
  const facturas = p.facturas
    .map((f) => `<tr><td style="padding:6px 0;border-top:1px solid #ddd;color:#000;">${e(f.numeroFactura || "—")}</td><td style="padding:6px 0;border-top:1px solid #ddd;text-align:right;color:#000;">${money(f.monto)}</td></tr>`)
    .join("");
  return `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;background:#fff;color:#000;padding:24px;border:1px solid #ddd;border-radius:8px;">
      <h1 style="margin:0;font-size:20px;">Comprobante de pago</h1>
      <p style="margin:4px 0 16px;color:#555;font-size:13px;">Courier Box Logistics · ${e(p.numero)}</p>
      <p style="margin:0 0 12px;font-size:14px;">Hola <strong>${e(p.cliente.nombreOficial)}</strong>, registramos tu pago:</p>
      <table style="width:100%;border-collapse:collapse;">
        ${fila("Cliente", `${e(p.cliente.nombreOficial)}${p.cliente.codigoCasillero ? ` · ${e(p.cliente.codigoCasillero)}` : ""}`)}
        ${fila("Fecha", e(fecha(p.fecha)))}
        ${fila("Forma de pago", e(TIPO[p.tipo] ?? p.tipo))}
        ${p.referencia ? fila("Referencia", e(p.referencia)) : ""}
        ${fila("Estado", e(ESTADO[p.estado] ?? p.estado))}
      </table>
      <table style="width:100%;border-collapse:collapse;margin-top:16px;font-size:14px;">
        <tr><th style="text-align:left;color:#555;font-size:12px;">Factura</th><th style="text-align:right;color:#555;font-size:12px;">Aplicado</th></tr>
        ${facturas}
        <tr><td style="padding:10px 0;border-top:2px solid #000;font-weight:bold;">Total ${e(p.moneda)}</td><td style="padding:10px 0;border-top:2px solid #000;text-align:right;font-weight:bold;font-size:18px;">${money(p.monto)}</td></tr>
      </table>
      ${p.estado === "por_verificar" ? `<p style="margin:16px 0 0;color:#555;font-size:12px;">El pago queda aplicado a tus facturas cuando lo verifiquemos en el banco.</p>` : ""}
      <p style="margin:16px 0 0;color:#555;font-size:12px;">Guarda este correo como respaldo. courierboxlogistics.com</p>
    </div>`;
}

export async function sendComprobantePago(to: string, pago: ComprobantePago): Promise<EmailDeliveryResult> {
  const client = getClient();
  if (!client) return { success: false, error: "El correo no está configurado (RESEND_API_KEY)" };
  try {
    const response = await client.emails.send({
      from: `Courier Box <${env.EMAIL_FROM}>`,
      to,
      subject: `Comprobante de pago ${pago.numero} · Courier Box`,
      html: comprobantePagoHtml(pago),
    });
    if (response.error) return { success: false, error: response.error.message };
    return { success: true, providerId: response.data?.id };
  } catch (err) {
    return { success: false, error: emailError(err) };
  }
}
