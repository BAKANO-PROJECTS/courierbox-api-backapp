import type { Request, Response, NextFunction } from "express";
import { models } from "../models/index";
import { logger } from "../utils/logger";
import { verificarPago } from "../services/pago_factura.service";

export async function cargarCsv(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.file) {
      res.status(400).json({ error: "Archivo CSV requerido" });
      return;
    }

    const csvText = req.file.buffer.toString("utf-8");
    const lineas = csvText.split("\n").filter(Boolean);
    const referenciasBancarias: string[] = [];

    for (const linea of lineas) {
      const cols = linea.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      for (const col of cols) {
        const ref = col.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
        if (ref.length >= 4) referenciasBancarias.push(ref);
      }
    }

    const coincide = (referencia: string) => {
      const refCliente = referencia.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      if (refCliente.length < 4) return false;
      return referenciasBancarias.some((refBancaria) => refBancaria.includes(refCliente) || refCliente.includes(refBancaria));
    };

    // Pagos nuevos: verificar cada uno asienta el ingreso y recalcula sus facturas.
    const pagosPorVerificar = await models.pagosFactura.find({ estado: "por_verificar", referencia: { $ne: "" } }).select("_id referencia").lean();
    let pagosConciliados = 0;
    for (const pago of pagosPorVerificar) {
      if (!coincide(pago.referencia)) continue;
      try {
        await verificarPago(String(pago._id), String(req.user?.userId ?? ""));
        pagosConciliados++;
      } catch (err) {
        logger.error("[conciliacion] no se pudo verificar", { pago: String(pago._id), error: (err as Error).message });
      }
    }

    // Facturas que quedaron "verificando" con el flujo anterior, sin un pago registrado.
    const facturasVerificando = await models.facturas.find({ estado: "verificando", porVerificar: { $not: { $gt: 0 } } }).lean();
    let conciliadas = 0;

    for (const factura of facturasVerificando) {
      if (!factura.referenciaPago || !coincide(factura.referenciaPago)) continue;
      await models.facturas.updateOne({ _id: factura._id }, { $set: { estado: "pagada", pagadaEn: new Date() } });
      await models.paquetes.updateMany({ facturaId: factura._id }, { $set: { estado: "pagado" } });
      conciliadas++;
    }

    res.status(200).json({
      message: "CSV procesado",
      totalReferencias: referenciasBancarias.length,
      facturasVerificando: facturasVerificando.length + pagosPorVerificar.length,
      conciliadas: conciliadas + pagosConciliados,
      pagosConciliados,
    });
  } catch (err: any) {
    logger.error("[conciliacion] csv error:", err.message);
    next(err);
  }
}

export async function getPagosVerificando(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const facturas = await models.facturas
      .find({ estado: "verificando" })
      .populate("masterClienteId", "nombreOficial codigoCasillero")
      .populate("paquetes")
      .sort({ updatedAt: -1 })
      .limit(50)
      .lean();
    res.status(200).json({ facturas });
  } catch (err: any) {
    next(err);
  }
}

export async function getResumenConciliacion(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const [pendientes, verificando, pagadas] = await Promise.all([
      models.facturas.countDocuments({ estado: "pendiente" }),
      models.facturas.countDocuments({ estado: "verificando" }),
      models.facturas.countDocuments({ estado: "pagada" }),
    ]);

    res.status(200).json({
      resumen: { pendientes, verificando, pagadas, total: pendientes + verificando + pagadas },
    });
  } catch (err: any) {
    next(err);
  }
}
