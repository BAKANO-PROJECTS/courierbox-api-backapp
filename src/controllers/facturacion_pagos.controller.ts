import { pedidoFactura } from "../services/pedido_factura";
import { enlaceTransferencia, validarEnlace } from "../services/enlace_transferencia";
import type { Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import { models } from "../models/index";
import { registrarCobroContifico } from "../services/facturacion.service";
import { uploadComprobante } from "../services/upload.service";
import { PagoError, crearPago, verificarPago } from "../services/pago_factura.service";
import { saldoDisponible } from "../services/pago_factura.calculo";

export async function obtenerEnlace(req: Request, res: Response, next: NextFunction) {
  try {
    const id = String(req.params.facturaId);
    if (!mongoose.isValidObjectId(id) || !await models.facturas.exists({ _id: id, estado: "pendiente" })) {
      return void res.status(404).json({ error: "No hay una factura pendiente." });
    }
    res.set("Cache-Control", "no-store").json({ url: enlaceTransferencia(id) });
  } catch (error) { next(error); }
}

export async function consultarTransferencia(req: Request, res: Response, next: NextFunction) {
  try {
    const id = validarEnlace(req.body?.token);
    if (!id) return void res.status(403).json({ error: "El enlace no es válido o venció. Solicita otro correo." });
    const f = await models.facturas.findById(id).select("numeroFactura totalGeneral pagado porVerificar estado paquetes")
      .populate("paquetes", "wr sh trackingOriginal piezas.tracking contenido pesoLb").lean();
    if (!f) return void res.status(404).json({ error: "Factura no disponible." });
    const saldo = saldoDisponible(f);
    res.set("Cache-Control", "no-store").json({ numeroFactura: f.numeroFactura, estado: f.estado, saldo, paquetes: f.paquetes.map((p: any) => pedidoFactura(p)) });
  } catch (error) { next(error); }
}

export async function getFacturasPendientes(req: Request<{ casillero: string }>, res: Response, next: NextFunction): Promise<void> {
  try {
    const casillero = req.params.casillero;
    if (!casillero) {
      res.status(400).json({ error: "Código de casillero requerido" });
      return;
    }

    const cliente = await models.masterClientes.findOne({ codigoCasillero: casillero.toUpperCase() }).lean();
    if (!cliente) {
      res.status(404).json({ error: "Cliente no encontrado", facturas: [], cliente: null });
      return;
    }

    const facturas = await models.facturas
      .find({ masterClienteId: cliente._id, estado: { $in: ["pendiente", "verificando"] } })
      .select("-asesorId -asesorNombre")
      .populate("paquetes")
      .sort({ createdAt: -1 })
      .lean();

    // Lo ya abonado no se vuelve a cobrar: la deuda es el total menos lo verificado.
    const totalDeuda = facturas.reduce((sum, f) => sum + Math.max(0, (f.totalGeneral || 0) - (f.pagado || 0)), 0);

    res.status(200).json({
      cliente: { id: cliente._id, nombre: cliente.nombreOficial, casillero: cliente.codigoCasillero },
      facturas,
      totalDeuda,
    });
  } catch (err: any) {
    console.error("[facturacion] pendientes error:", err.message);
    next(err);
  }
}

/**
 * Accepts either a real array or the JSON string a multipart form produces.
 * The portal posts FormData (it carries the transfer screenshot), so multer
 * hands every text field over as a string — `Array.isArray` was always false
 * here and every payment attempt died with a 400.
 */
function parseIdList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
      } catch {
        return [];
      }
    }
    // Also tolerate a plain comma-separated list.
    return trimmed.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export async function registrarPago(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const directo = req.body?.token !== undefined;
    const id = directo ? validarEnlace(req.body.token) : null;
    if (directo && !id) return void res.status(403).json({ error: "El enlace no es válido o venció." });
    if (directo && !req.file) return void res.status(400).json({ error: "Adjunta el comprobante de transferencia." });
    const facturaIds = id ? [id] : parseIdList(req.body?.facturaIds);
    const referenciaPago = String(req.body?.referenciaPago ?? "").trim();

    if (!facturaIds.length || !referenciaPago) {
      res.status(400).json({ error: "facturaIds y referenciaPago son requeridos" });
      return;
    }

    const validIds = facturaIds.filter((id) => mongoose.isValidObjectId(id));
    if (!validIds.length) {
      res.status(400).json({ error: "Ninguna factura válida en la selección" });
      return;
    }

    // Paga todo el saldo de cada factura elegida que siga pendiente (como antes), ahora como un pago por verificar.
    const facturas = await models.facturas.find({ _id: { $in: validIds }, estado: "pendiente" }).lean();
    const aplicables = facturas
      .filter((f) => String(f.masterClienteId) === String(facturas[0]?.masterClienteId))
      .map((f) => ({ facturaId: String(f._id), monto: saldoDisponible(f) }))
      .filter((f) => f.monto > 0);
    if (!aplicables.length) {
      res.status(409).json({
        error: "Esas facturas ya no están pendientes de pago. Actualiza la página y vuelve a intentar.",
      });
      return;
    }

    let comprobanteUrl = "";
    if (req.file) {
      const upload = await uploadComprobante(req.file.buffer);
      comprobanteUrl = upload.url;
    }

    const pago = await crearPago({ facturas: aplicables, tipo: "transferencia", referencia: referenciaPago, comprobanteUrl, origen: "portal" }, null);

    res.status(200).json({
      message: "Pago registrado, pendiente de verificación",
      facturasActualizadas: aplicables.length,
      pago: { numero: pago.numero, monto: pago.monto },
    });
  } catch (err: any) {
    if (err instanceof PagoError) return void res.status(err.status).json({ error: err.message });
    console.error("[facturacion] registrarPago error:", err.message);
    next(err);
  }
}

export async function confirmarPago(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { facturaId } = req.params;
    const factura = await models.facturas.findById(facturaId);
    if (!factura) {
      res.status(404).json({ error: "Factura no encontrada" });
      return;
    }
    // Si la factura ya tiene pagos, confirmar es verificar los que esperan: así el ingreso se asienta una vez.
    const porVerificar = await models.pagosFactura.find({ "facturas.facturaId": factura._id, estado: "por_verificar" }).select("_id").lean();
    if (porVerificar.length || (factura.pagado || 0) > 0) {
      const user = req.user;
      for (const p of porVerificar) await verificarPago(String(p._id), String(user?.userId ?? ""));
      const actual = await models.facturas.findById(factura._id).lean();
      res.status(200).json({ message: actual?.estado === "pagada" ? "Pago confirmado, paquetes marcados como pagados" : "Pagos verificados; la factura aún tiene saldo pendiente" });
      return;
    }
    factura.estado = "pagada";
    factura.pagadaEn = new Date();
    await factura.save();

    registrarCobroContifico(factura).catch((err) => console.error("[facturacion] cobro contifico:", err?.message));

    await models.paquetes.updateMany(
      { facturaId: factura._id },
      { $set: { estado: "pagado" } }
    );

    const { enviarWebhookDespacho } = await import("../services/ghl-webhook.service");
    enviarWebhookDespacho({
      facturaId: factura._id.toString(),
      numeroFactura: factura.numeroFactura,
      codigoCasillero: "",
      evento: "package_dispatched",
    }).catch(() => {});

    res.status(200).json({ message: "Pago confirmado, paquetes marcados como pagados" });
  } catch (err: any) {
    if (err instanceof PagoError) return void res.status(err.status).json({ error: err.message });
    console.error("[facturacion] confirmar error:", err.message);
    next(err);
  }
}
