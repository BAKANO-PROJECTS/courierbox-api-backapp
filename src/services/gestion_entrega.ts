import { baseVenta } from "./gestion_saldo.js";
import { models } from "../models/index.js";
import { env } from "../config/env.js";
import { createAndSendNotification } from "./notification.service.js";
import type { GestionCompraFotoInput } from "./gestion_tipos.js";

export async function asignarComprador(id: string, compradorId: string, userId: string, userName: string) {
  const comprador = await models.users.findOne({ _id: compradorId, activo: { $ne: false }, role: { $in: ["admin", "gerencia", "superadmin", "asesor"] } }).select("name email").lean();
  if (!comprador) throw new Error("Comprador no válido");
  return models.gestionesCompra.findByIdAndUpdate(
    id,
    {
      $set: { compradorAsignadoId: compradorId, estadoCompra: "asignada", stage: "revisando" },
      $push: { auditLog: { timestamp: new Date(), action: "comprador_asignado", userId, userName, notes: `Asignado a ${comprador.name || comprador.email}` } },
    },
    { new: true, runValidators: true }
  ).populate("compradorAsignadoId", "name email").lean();
}

export async function marcarComprada(id: string, numeroOrden: string, userId: string, userName: string) {
  const updated = await models.gestionesCompra.findOneAndUpdate(
    { _id: id, estadoCompra: { $in: ["asignada", "comprando", "pendiente"] } },
    {
      $set: { estadoCompra: "comprada", stage: "comprada" },
      $push: { auditLog: { timestamp: new Date(), action: "compra_realizada", userId, userName, notes: numeroOrden ? `Orden ${numeroOrden}` : "Compra realizada" } },
    },
    { new: true, runValidators: true }
  ).populate("contactoId", "nombre email telefono").lean();
  if (!updated) return null;
  const contacto = updated.contactoId as any;
  if (contacto?.email) {
    await createAndSendNotification({
      evento: "compra_realizada",
      destinatario: contacto.email,
      destinatarioTelefono: contacto.telefono || "",
      destinatarioNombre: contacto.nombre || "",
      operacionTipo: "gestion_compra",
      operacionId: id,
      payload: {
        to: contacto.email,
        clientName: contacto.nombre,
        subject: "Tu compra fue realizada",
        title: "Compra realizada",
        message: numeroOrden ? `Tu compra fue realizada con el número de orden ${numeroOrden}.` : "Tu compra fue realizada exitosamente.",
        viewUrl: `${env.FRONTEND_ORIGIN[0] ?? "https://courierboxlogistics.com"}/compra/${updated.viewToken}`,
      },
    });
  }
  return updated;
}

export async function sendNotificacionCliente(gestionId: string, force = false): Promise<void> {
  const gestion = await models.gestionesCompra
    .findById(gestionId)
    .populate<{ contactoId: { nombre: string; email?: string; telefono?: string } }>(
      "contactoId",
      "nombre email telefono"
    )
    .populate<{ asesorId: { name: string; email: string } }>("asesorId", "name email")
    .lean();

  if (!gestion) return;

  const contacto = gestion.contactoId as any;
  const asesor = gestion.asesorId as any;

  const viewUrl = `${env.FRONTEND_ORIGIN[0] ?? "https://courierboxlogistics.com"}/compra/${gestion.viewToken}`;

  let emailSent = false;
  if (contacto?.email) {
    const notification = await createAndSendNotification({
      evento: "gestion_creada",
      destinatario: contacto.email,
      destinatarioTelefono: contacto.telefono || "",
      destinatarioNombre: contacto.nombre || "",
      operacionTipo: "gestion_compra",
      operacionId: String(gestion._id),
      force,
      payload: {
        to: contacto.email,
        clientName: contacto.nombre,
        gestionId: String(gestion._id),
        valorTotal: baseVenta(gestion),
        fechaEntregaTentativa: gestion.fechaEntregaTentativa,
        paginaCompra: gestion.paginaCompra,
        imagenCompraUrl: gestion.imagenCompraUrl,
        viewUrl,
        asesorNombre: asesor?.name ?? "Courier Box",
      },
    });
    emailSent = notification.estado === "enviada";
  }

  await models.gestionesCompra.findByIdAndUpdate(gestionId, {
    $set: { notificacionEnviada: emailSent },
    $push: {
      auditLog: {
        timestamp: new Date(),
        action: emailSent ? "notificacion_enviada" : "notificacion_fallida",
        userId: "system",
        userName: "Sistema",
        notes: emailSent
          ? `Correo enviado a ${contacto?.email}`
          : `Correo pendiente o fallido para ${contacto?.email ?? "cliente sin correo"}`,
      },
    },
  });
}

export async function registrarRecepcionBodega(
  id: string,
  input: { fotos?: GestionCompraFotoInput[]; notas?: string; enviarCorreo?: boolean; entregaEstimada?: string },
  userId: string,
  userName: string
) {
  const nuevasFotos = (input.fotos ?? []).map((photo) => ({
    url: photo.url,
    title: photo.title ?? "Recibido en bodega",
    createdAt: photo.createdAt ? new Date(photo.createdAt) : new Date(),
  }));

  const set: Record<string, any> = { stage: "comprada", estadoBodega: "recibida" };
  if (nuevasFotos[0]?.url) set.imagenCompraUrl = nuevasFotos[0].url;

  const updated = await models.gestionesCompra
    .findByIdAndUpdate(
      id,
      {
        $set: set,
        ...(nuevasFotos.length ? { $push: { fotosRelacionadas: { $each: nuevasFotos } } } : {}),
      },
      { new: true }
    )
    .populate<{ contactoId: { nombre: string; email?: string } }>("contactoId", "nombre email telefono")
    .populate<{ asesorId: { name: string } }>("asesorId", "name email")
    .lean();

  if (!updated) return null;

  // audit
  await models.gestionesCompra.findByIdAndUpdate(id, {
    $push: {
      auditLog: {
        timestamp: new Date(),
        action: "recepcion_bodega",
        userId,
        userName,
        notes: input.notas || "Producto recibido en bodega",
      },
    },
  });

  if (input.enviarCorreo !== false) {
    const contacto = updated.contactoId as any;
    const asesor = updated.asesorId as any;
    if (contacto?.email) {
      const viewUrl = `${env.FRONTEND_ORIGIN[0] ?? "https://courierboxlogistics.com"}/compra/${updated.viewToken}`;
      const fotos = (updated.fotosRelacionadas ?? []).map((f: any) => f.url).filter(Boolean);
      await createAndSendNotification({
        evento: "recepcion_bodega",
        destinatario: contacto.email,
        destinatarioTelefono: contacto.telefono || "",
        destinatarioNombre: contacto.nombre || "",
        operacionTipo: "gestion_compra",
        operacionId: String(updated._id),
        payload: {
          to: contacto.email,
          clientName: contacto.nombre,
          fotos: fotos.length ? fotos : nuevasFotos.map((f) => f.url).filter(Boolean),
          viewUrl,
          asesorNombre: asesor?.name ?? "Courier Box",
          notas: input.notas,
          entregaEstimada: input.entregaEstimada,
        },
      });
    }
  }

  return updated;
}
