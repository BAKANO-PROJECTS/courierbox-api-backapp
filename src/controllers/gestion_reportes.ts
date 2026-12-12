import type { Request, Response, NextFunction } from "express";
import xlsx from "xlsx";
import * as GestionCompraService from "../services/gestion_compra.service.js";
import { baseVenta, saldoGestion } from "../services/gestion_saldo.js";
import { htmlToPdf } from "../services/pdf.service.js";
import { ADMIN_ROLES, resolveUserIdentity, getRole } from "./gestion_permisos.js";

function formatDateFilename(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function safeMoney(value: unknown) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function getName(value: unknown): string {
  if (!value) return "—";
  if (typeof value === "string") return value || "—";
  if (typeof value === "object" && value !== null) {
    return String((value as { nombre?: string; name?: string }).nombre ?? (value as { nombre?: string; name?: string }).name ?? "—");
  }
  return String(value);
}

function getEmail(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  return String((value as { email?: string }).email ?? "");
}

function stageLabel(stage: string) {
  const map: Record<string, string> = {
    solicitada: "Solicitada",
    revisando: "Revisando",
    comprada: "Comprada",
    en_transito: "En tránsito",
    entregada: "Entregada",
  };
  return map[stage] ?? stage;
}

function estadoLabel(estado: string) {
  const map: Record<string, string> = {
    borrador: "Borrador",
    activa: "Activa",
    completado: "Completado",
    cancelado: "Cancelado",
  };
  return map[estado] ?? estado;
}

function buildExportRows(gestiones: any[]) {
  return gestiones.map((g) => {
    const contacto = g.contactoId;
    const asesor = g.asesorId;
    const valorTotal = Number(g.valorTotal || 0);
    const comision = Number(g.valorComision || 0);
    const costoVenta = Number(g.costoVenta || 0);
    const margenNeto = valorTotal - comision - costoVenta;
    const saldoPendiente = saldoGestion(g);
    const pagado = baseVenta(g) - saldoPendiente;

    return {
      Fecha: g.createdAt ? new Date(g.createdAt).toLocaleDateString("es-EC") : "—",
      Codigo: String(g._id),
      Cliente: getName(contacto),
      "Email Cliente": getEmail(contacto),
      Asesor: getName(asesor),
      "Email Asesor": getEmail(asesor),
      Estado: estadoLabel(g.estado),
      Stage: stageLabel(g.stage),
      "Valor Total": safeMoney(valorTotal),
      Comision: safeMoney(comision),
      "Costo Venta": safeMoney(costoVenta),
      "Margen Neto": safeMoney(margenNeto),
      Pagado: safeMoney(pagado),
      "Saldo Pendiente": safeMoney(saldoPendiente),
      Abonos: Array.isArray(g.abonos) ? g.abonos.length : 0,
      Reserva: safeMoney(g.valorReserva),
      "Reserva Confirmada": g.reservaConfirmada ? "Sí" : "No",
      Pagina: g.paginaCompra || "—",
      "Fecha Entrega": g.fechaEntregaTentativa
        ? new Date(g.fechaEntregaTentativa).toLocaleDateString("es-EC")
        : "—",
      Notas: (g.notas || "").replace(/\n/g, " "),
    };
  });
}

export async function exportExcel(req: Request, res: Response, next: NextFunction) {
  try {
    const role = getRole(req.user);
    const auth = await resolveUserIdentity(req.user);
    if (!auth || !role) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const estado = req.query.estado ? String(req.query.estado) : undefined;
    const asesorId = req.query.asesorId ? String(req.query.asesorId) : undefined;
    const mes = req.query.mes ? parseInt(String(req.query.mes)) : undefined;
    const año = req.query.año ? parseInt(String(req.query.año)) : undefined;
    const q = req.query.q ? String(req.query.q) : undefined;

    const gestiones = await GestionCompraService.listAllGestionesForExport(role, auth.userId, {
      estado,
      asesorId: ADMIN_ROLES.includes(role) ? asesorId : undefined,
      mes,
      año,
      q,
    });

    const rows = buildExportRows(gestiones);
    const ws = xlsx.utils.json_to_sheet(rows);
    for (let row = 2; row <= rows.length + 1; row += 1) {
      for (const column of ["I", "J", "K", "L", "M"]) {
        if (ws[`${column}${row}`]) ws[`${column}${row}`].z = "$0.00";
      }
    }

    // Column widths
    const cols = [
      { wch: 24 }, { wch: 14 }, { wch: 28 }, { wch: 28 }, { wch: 14 },
      { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 12 },
      { wch: 14 }, { wch: 18 }, { wch: 36 },
    ];
    ws["!cols"] = cols;

    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, "Gestiones de Compra");

    const buf = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    const filename = `gestiones_compra_${formatDateFilename(new Date())}.xlsx`;

    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(buf);
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/gestiones-compra/export/pdf
export async function exportPdf(req: Request, res: Response, next: NextFunction) {
  try {
    const role = getRole(req.user);
    const auth = await resolveUserIdentity(req.user);
    if (!auth || !role) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const estado = req.query.estado ? String(req.query.estado) : undefined;
    const asesorId = req.query.asesorId ? String(req.query.asesorId) : undefined;
    const mes = req.query.mes ? parseInt(String(req.query.mes)) : undefined;
    const año = req.query.año ? parseInt(String(req.query.año)) : undefined;
    const q = req.query.q ? String(req.query.q) : undefined;

    const gestiones = await GestionCompraService.listAllGestionesForExport(role, auth.userId, {
      estado,
      asesorId: ADMIN_ROLES.includes(role) ? asesorId : undefined,
      mes,
      año,
      q,
    });

    const rows = buildExportRows(gestiones);
    const totals = rows.reduce(
      (acc, r) => ({
        valorTotal: acc.valorTotal + Number(r["Valor Total"] || 0),
        comision: acc.comision + Number(r.Comision || 0),
        costoVenta: acc.costoVenta + Number(r["Costo Venta"] || 0),
        margenNeto: acc.margenNeto + Number(r["Margen Neto"] || 0),
      }),
      { valorTotal: 0, comision: 0, costoVenta: 0, margenNeto: 0 }
    );

    const title = "Gestiones de Compra";
    const period = mes && año ? `Período: ${mes}/${año}` : `Generado: ${new Date().toLocaleDateString("es-EC")}`;

    let html = `
      <html>
      <head>
        <meta charset="utf-8" />
        <style>
          body { font-family: Helvetica, Arial, sans-serif; color: #1f2937; padding: 24px; }
          h1 { font-size: 20px; margin-bottom: 4px; }
          .period { color: #6b7280; font-size: 12px; margin-bottom: 16px; }
          table { width: 100%; border-collapse: collapse; font-size: 10px; }
          th, td { border: 1px solid #d1d5db; padding: 6px; text-align: left; vertical-align: top; }
          th { background: #f3f4f6; font-weight: 700; }
          .right { text-align: right; }
          .totals { margin-top: 16px; font-size: 11px; }
          .totals td { border: none; padding: 4px 6px; }
          .totals .label { font-weight: 700; text-align: right; }
          .totals .value { text-align: right; font-weight: 700; }
        </style>
      </head>
      <body>
        <h1>${title}</h1>
        <div class="period">${period}</div>
        <table>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Código</th>
              <th>Cliente</th>
              <th>Asesor</th>
              <th>Estado</th>
              <th>Stage</th>
              <th>Valor Total</th>
              <th>Comisión</th>
              <th>Costo Venta</th>
              <th>Margen Neto</th>
              <th>Reserva</th>
              <th>Página</th>
              <th>Notas</th>
            </tr>
          </thead>
          <tbody>
    `;

    for (const r of rows) {
      html += `
        <tr>
          <td>${escapeHtml(r.Fecha)}</td>
          <td>${escapeHtml(r.Codigo)}</td>
          <td>${escapeHtml(r.Cliente)}</td>
          <td>${escapeHtml(r.Asesor)}</td>
          <td>${escapeHtml(r.Estado)}</td>
          <td>${escapeHtml(r.Stage)}</td>
          <td class="right">${r["Valor Total"]}</td>
          <td class="right">${r.Comision}</td>
          <td class="right">${r["Costo Venta"]}</td>
          <td class="right">${r["Margen Neto"]}</td>
          <td class="right">${r.Reserva}</td>
          <td>${escapeHtml(r.Pagina)}</td>
          <td>${escapeHtml(r.Notas)}</td>
        </tr>`;
    }

    html += `
          </tbody>
        </table>
        <table class="totals">
          <tr><td class="label">Total Gestiones:</td><td class="value">${rows.length}</td></tr>
          <tr><td class="label">Suma Valor Total:</td><td class="value">$${totals.valorTotal.toFixed(2)}</td></tr>
          <tr><td class="label">Suma Comisión:</td><td class="value">$${totals.comision.toFixed(2)}</td></tr>
          <tr><td class="label">Suma Costo Venta:</td><td class="value">$${totals.costoVenta.toFixed(2)}</td></tr>
          <tr><td class="label">Suma Margen Neto:</td><td class="value">$${totals.margenNeto.toFixed(2)}</td></tr>
        </table>
      </body>
      </html>
    `;

    const filename = `gestiones_compra_${formatDateFilename(new Date())}.pdf`;
    const pdf = await htmlToPdf(html);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdf);
  } catch (err) {
    next(err);
  }
}

// POST /api/v1/gestiones-compra
