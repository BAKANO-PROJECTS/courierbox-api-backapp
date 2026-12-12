import type { Request, Response, NextFunction } from "express";
import * as GestionCompraService from "../services/gestion_compra.service.js";
import { baseVenta } from "../services/gestion_saldo.js";
import { models } from "../models/index.js";

export async function getByToken(req: Request, res: Response, next: NextFunction) {
  try {
    const gestion = await GestionCompraService.getGestionByViewToken(String(req.params.token));
    if (!gestion) return res.status(404).json({ error: "Gestión no encontrada" });
    const contacto = typeof gestion.contactoId === "object" ? gestion.contactoId as any : null;
    const asesor = typeof gestion.asesorId === "object" ? gestion.asesorId as any : null;
    const envio = await models.enviosDomicilio.findOne({ gestionCompraId: gestion._id })
      .select("modo estado guiaUrl fotoEntregaUrl firmaUrl entregadoEn recibidoPorNombre recibidoPorApellido")
      .lean();
    const evidenceBaseUrl = `${req.protocol}://${req.get("host")}${req.baseUrl}/view/${encodeURIComponent(String(req.params.token))}/evidence`;
    res.json({
      gestion: {
        _id: String(gestion._id),
        contactoId: { nombre: contacto?.nombre ?? "Cliente" },
        asesorId: { name: asesor?.name ?? "Courier Box" },
        valorTotal: baseVenta(gestion),
        valorReserva: gestion.valorReserva,
        paginaCompra: gestion.paginaCompra,
        fechaEntregaTentativa: gestion.fechaEntregaTentativa,
        imagenCompraUrl: gestion.imagenCompraUrl ? `${evidenceBaseUrl}/compra-principal` : "",
        fotosRelacionadas: (gestion.fotosRelacionadas ?? []).map((foto: any, index: number) => ({
          title: foto.title,
          createdAt: foto.createdAt,
          url: `${evidenceBaseUrl}/compra-${index}`,
        })),
        stage: gestion.stage,
        estado: gestion.estado,
        estadoPago: gestion.estadoPago ?? "pendiente",
        estadoCompra: gestion.estadoCompra ?? "pendiente",
        estadoBodega: gestion.estadoBodega ?? "pendiente",
        estadoEntrega: gestion.estadoEntrega ?? "sin_envio",
        pagoConfirmadoEn: gestion.pagoConfirmadoEn,
        createdAt: gestion.createdAt,
        updatedAt: gestion.updatedAt,
        envio: envio ? {
          modo: envio.modo,
          estado: envio.estado,
          guiaUrl: envio.guiaUrl,
          fotoEntregaUrl: envio.fotoEntregaUrl ? `${evidenceBaseUrl}/foto` : "",
          firmaUrl: envio.firmaUrl ? `${evidenceBaseUrl}/firma` : "",
          entregadoEn: envio.entregadoEn,
          recibidoPor: [envio.recibidoPorNombre, envio.recibidoPorApellido].filter(Boolean).join(" "),
        } : null,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getEvidenceByToken(req: Request, res: Response, next: NextFunction) {
  try {
    const gestion = await GestionCompraService.getGestionByViewToken(String(req.params.token));
    if (!gestion) return void res.status(404).json({ error: "Gestión no encontrada" });
    const envio = await models.enviosDomicilio.findOne({ gestionCompraId: gestion._id }).select("fotoEntregaUrl firmaUrl").lean();
    let source = req.params.type === "foto" ? envio?.fotoEntregaUrl : req.params.type === "firma" ? envio?.firmaUrl : "";
    if (req.params.type === "compra-principal") source = gestion.imagenCompraUrl;
    const galleryMatch = /^compra-(\d+)$/.exec(String(req.params.type));
    if (galleryMatch) source = gestion.fotosRelacionadas?.[Number(galleryMatch[1])]?.url;
    if (!source) return void res.status(404).json({ error: "Evidencia no encontrada" });
    const sourceUrl = new URL(source);
    if (sourceUrl.protocol !== "https:" || sourceUrl.hostname !== "res.cloudinary.com") {
      return void res.status(400).json({ error: "Origen de evidencia no permitido" });
    }
    const upstream = await fetch(sourceUrl);
    if (!upstream.ok) return void res.status(502).json({ error: "No se pudo recuperar la evidencia" });
    const contentType = upstream.headers.get("content-type") || "application/octet-stream";
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/gestiones-compra/:id
