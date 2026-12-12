import axios from "axios";
import { env } from "../config/env";
export const http = axios.create({
  baseURL: env.CONTIFICO_API_URL.replace(/\/+$/, ""),
  timeout: 30000,
});

export function headers() {
  return { Authorization: env.CONTIFICO_API_KEY, "Content-Type": "application/json" };
}

const productoCache = new Map<string, string>();

/** Para tests y para cuando alguien cambia un código en Contifico en caliente. */
export function limpiarCacheProductos() {
  productoCache.clear();
}

/** Id del producto del catálogo por su código; falla con un mensaje accionable si no existe. */
export async function resolverProductoId(codigo: string): Promise<string> {
  const clave = codigo.trim().toUpperCase();
  const cached = productoCache.get(clave);
  if (cached) return cached;
  // El listado POS de v1 omite algunos servicios. Buscar por nombre en v2 y exigir el código exacto.
  const busquedas: Record<string, string> = { DLV001: "Delivery", TADU01: "Aduanal", GCOMP01: "Compra" };
  const ampliado = Object.hasOwn(busquedas, clave);
  const url = ampliado ? env.CONTIFICO_API_URL.replace(/\/v1\/?$/, "/v2/producto/") : "/producto/";
  const { data } = await http.get(url, {
    headers: headers(),
    params: ampliado ? { search: busquedas[clave], limit: 100 } : { codigo: clave },
  });
  type Producto = { codigo?: string; id?: string; estado?: string };
  const lista: Producto[] = Array.isArray(data) ? data : data?.results ?? [];
  const hit = lista.find(p => p.codigo?.trim().toUpperCase() === clave && (!ampliado || p.estado === "A"));
  if (!hit?.id) {
    throw new Error(`El producto "${codigo}" no existe en el catálogo de Contifico. Créalo ahí (tipo servicio) o cambia CONTIFICO_PRODUCTO_*.`);
  }
  productoCache.set(clave, String(hit.id));
  return String(hit.id);
}
