import { models } from "../models";
import { createAndSendNotification } from "./notification.service";
import { logger } from "../utils/logger";

export type EstadoCorreo = "enviado" | "fallido" | "pendiente" | "sin_correo" | "omitido" | "sin_confirmar";
type Aviso = { estado?: string; canal?: string; providerId?: string; entregas?: { canal: string; estado: string }[] };

function estado(aviso?: Aviso | null): EstadoCorreo {
  const email = aviso?.entregas?.find(e => e.canal === "email");
  if (!email) {
    if (aviso?.canal === "email" && aviso.providerId && aviso.estado === "enviada") return "enviado";
    return "sin_confirmar";
  }
  switch (email.estado) {
    case "enviada": return "enviado";
    case "fallida": return "fallido";
    case "omitida": return "sin_correo";
    default: return "pendiente";
  }
}

// La emisión fiscal ya se completó. Un fallo posterior de correo no debe
// convertirse en un error de emisión ni provocar una segunda factura.
export async function notificarFactura(input: Parameters<typeof createAndSendNotification>[0], enviar = true): Promise<EstadoCorreo> {
  if (!enviar) return "omitido";
  if (!input.destinatario && !input.destinatarioTelefono) return "sin_correo";
  try {
    const aviso = await createAndSendNotification(input);
    return input.destinatario ? estado(aviso) : "sin_correo";
  } catch {
    logger.warn("[facturacion] correo sin confirmar tras emitir");
    return "sin_confirmar";
  }
}

export async function consultarCorreo(id: string): Promise<EstadoCorreo | undefined> {
  const aviso = await models.notificaciones.findOne({ operacionTipo: "factura", operacionId: id, evento: "factura_emitida" })
    .select("entregas.canal entregas.estado canal estado providerId").lean();
  return aviso ? estado(aviso) : undefined;
}
