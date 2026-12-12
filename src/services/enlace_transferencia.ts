import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env";

const DURACION = 30 * 86400;
const ahora = () => Math.floor(Date.now() / 1000);

function firmar(datos: string) {
  return createHmac("sha256", env.JWT_SECRET).update("transferencia:v1:" + datos).digest("base64url");
}

export function enlaceTransferencia(id: string) {
  const datos = id + "." + (ahora() + DURACION);
  // El fragmento no viaja en peticiones de navegación ni en la cabecera Referer.
  return env.FRONTEND_ORIGIN[0] + "/pagos#transferencia=" + datos + "." + firmar(datos);
}

export function validarEnlace(token: unknown) {
  if (typeof token !== "string" || !/^[a-f0-9]{24}\.\d{10}\.[\w-]{43}$/.test(token)) return null;
  const [id, vence, firma] = token.split(".");
  if (Number(vence) <= ahora()) return null;
  return timingSafeEqual(Buffer.from(firma), Buffer.from(firmar(id + "." + vence))) ? id : null;
}
