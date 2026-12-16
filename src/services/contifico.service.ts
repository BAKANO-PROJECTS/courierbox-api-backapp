import { AxiosError } from "axios";
import { env } from "../config/env";
import { logger } from "../utils/logger";
import type { EstadoSri } from "../models/factura.model";
import { http, headers, resolverProductoId } from "./contifico_catalogo";
import { armarDetalles, clienteContifico, fechaContifico, money, type ClienteFactura, type LineaFactura } from "./contifico_payload";
export { limpiarCacheProductos, resolverProductoId } from "./contifico_catalogo";
export { armarDetalles, clienteContifico, fechaContifico, emailParaContifico, type ClienteFactura, type LineaFactura } from "./contifico_payload";

/**
 * Cliente de la API de Contifico para la factura electrónica.
 *
 * Reemplaza un stub que mandaba un payload inventado (Bearer, camelCase, otra
 * URL base) y que, sin credenciales, "simulaba" la emisión guardando
 * `FAC-SIM-…`: ninguna factura llegó nunca a Contifico ni al SRI.
 *
 * Lo que la API hace de verdad (contifico.github.io y la cuenta de Courier Box):
 * - Autentica con `Authorization: <API_KEY>`, sin Bearer, bajo /sistema/api/v1.
 * - `POST /documento/` crea la factura; `pos` es el token del punto de venta.
 *   El número (`documento`, "001-001-000000889") lo pone el integrador y debe
 *   ser único: Courier Box sigue emitiendo a mano desde la UI de Contifico, así
 *   que aquí se toma el siguiente al último que exista, y se reintenta si chocó.
 * - Cada línea necesita un `producto_id` del catálogo; se resuelven por código.
 * - `electronico: true` + `autorizacion: ""` la registra; `PUT /documento/ID/sri/`
 *   la firma y envía al SRI, y `GET /documento/ID/estado/` dice si quedó
 *   Autorizada. Contifico además reintenta solo los pendientes cada hora.
 */

export interface EmisionInput {
  cliente: ClienteFactura;
  lineas: LineaFactura[];
  descripcion: string;
  fecha?: Date;
}

export interface DocumentoContifico {
  id: string;
  numero: string;
  estadoSri: EstadoSri;
  autorizacion: string;
  urlRide: string;
  urlXml: string;
  mensaje: string;
  raw: unknown;
}

export type EmisionResult =
  | ({ exito: true } & DocumentoContifico)
  | { exito: false; error: string; raw?: unknown };

export function estaConfigurado(): boolean {
  return Boolean(env.CONTIFICO_API_KEY && env.CONTIFICO_TOKEN);
}

/** Lo que Contifico devolvió, legible para el counter. */
export function describirError(err: unknown): string {
  const e = err as AxiosError<any>;
  const data = e?.response?.data;
  if (!data) return e?.message || "Error desconocido";
  if (typeof data === "string") return data.slice(0, 300);
  if (typeof data.mensaje === "string") return data.mensaje;
  if (typeof data.error === "string") return data.error;
  if (typeof data.detail === "string") return data.detail;
  if (typeof data === "object") {
    const partes = Object.entries(data).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`);
    return partes.join(" · ").slice(0, 300);
  }
  return JSON.stringify(data).slice(0, 300);
}

const prefijo = () => `${env.CONTIFICO_ESTABLECIMIENTO}-${env.CONTIFICO_PUNTO_EMISION}-`;

/**
 * Siguiente número de factura para nuestro establecimiento y punto de emisión.
 * Se pregunta a Contifico porque la numeración es compartida con lo que Courier
 * Box emite a mano; llevar una secuencia propia chocaría tarde o temprano.
 */
export async function siguienteNumero(): Promise<string> {
  const { data } = await http.get("/documento/", {
    headers: headers(),
    params: { tipo_registro: "CLI", tipo: "FAC", result_size: 50, result_page: 1 },
  });
  const lista: any[] = Array.isArray(data) ? data : data?.results ?? [];
  const pre = prefijo();
  let max = 0;
  for (const d of lista) {
    const num = String(d?.documento ?? "");
    if (!num.startsWith(pre)) continue;
    const n = parseInt(num.slice(pre.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${pre}${String(max + 1).padStart(9, "0")}`;
}

function esColisionDeNumero(err: unknown): boolean {
  const e = err as AxiosError;
  if (!e?.response || e.response.status >= 500) return false;
  const texto = JSON.stringify(e.response.data ?? "").toLowerCase();
  return /documento/.test(texto) && /(exist|duplic|unique|registrad|ya )/.test(texto);
}

export function mapearEstadoSri(estado: string): EstadoSri {
  const s = estado.trim().toLowerCase().replace(/[_\s-]+/g, " ");
  if (/^(rechaz|devuelt|no autoriz)/.test(s)) return "rechazado";
  if (/^autorizad[oa]\b/.test(s)) return "autorizado";
  if (/^(no firmado|no enviado|sin enviar)/.test(s)) return "sin_enviar";
  if (/^enviado/.test(s)) return "enviado";
  if (/^firmado/.test(s)) return "firmado";
  return "error";
}

/** Lee el documento y su estado en el SRI, y los deja en nuestra forma. */
export async function consultarDocumento(id: string): Promise<DocumentoContifico> {
  const [doc, estado] = await Promise.all([
    http.get(`/documento/${id}/`, { headers: headers() }),
    http.get(`/documento/${id}/estado/`, { headers: headers() }),
  ]);
  const d = doc.data ?? {};
  const estadoTexto = String(estado.data?.estado ?? "");
  return {
    id: String(d.id ?? id),
    numero: String(d.documento ?? ""),
    estadoSri: mapearEstadoSri(estadoTexto),
    autorizacion: String(d.autorizacion ?? ""),
    urlRide: String(d.url_ride ?? ""),
    urlXml: String(d.url_xml ?? ""),
    mensaje: estadoTexto,
    raw: { documento: d, estado: estado.data },
  };
}

/** Firma y manda al SRI. Si falla, Contifico lo reintenta solo cada hora; no es fatal. */
export async function enviarSri(id: string): Promise<{ ok: boolean; mensaje: string }> {
  try {
    const { data } = await http.put(`/documento/${id}/sri/`, undefined, { headers: headers() });
    return { ok: true, mensaje: typeof data === "string" ? data : data?.mensaje ?? "" };
  } catch (err) {
    const mensaje = describirError(err);
    logger.warn("[contifico] envío al SRI falló; Contifico lo reintentará", { id, mensaje });
    return { ok: false, mensaje };
  }
}

/**
 * Crea la factura, la manda al SRI y devuelve cómo quedó. Sin credenciales
 * devuelve una emisión simulada marcada como tal, para no fingir un número real.
 */
export async function emitirFactura(input: EmisionInput): Promise<EmisionResult> {
  if (!estaConfigurado()) {
    logger.warn("[contifico] API key o token no configurado — emisión simulada");
    return {
      exito: true,
      id: "",
      numero: `SIM-${Date.now().toString(36).toUpperCase()}`,
      estadoSri: "simulado",
      autorizacion: "",
      urlRide: "",
      urlXml: "",
      mensaje: "Contifico no está configurado; la factura no se emitió de verdad.",
      raw: { simulado: true },
    };
  }

  try {
    const lineas = [] as Array<LineaFactura & { productoId: string }>;
    for (const l of input.lineas) lineas.push({ ...l, productoId: await resolverProductoId(l.codigoProducto) });
    const totales = armarDetalles(lineas);

    const base = {
      pos: env.CONTIFICO_TOKEN,
      fecha_emision: fechaContifico(input.fecha),
      tipo_documento: "FAC",
      estado: "P",
      electronico: true,
      autorizacion: "",
      caja_id: null,
      cliente: clienteContifico(input.cliente),
      descripcion: input.descripcion.slice(0, 1000),
      subtotal_0: totales.subtotal_0,
      subtotal_12: totales.subtotal_12,
      iva: totales.iva,
      ice: 0,
      servicio: 0,
      total: totales.total,
      adicional1: "",
      adicional2: "",
      detalles: totales.detalles,
    };

    let creado: any = null;
    let numero = await siguienteNumero();
    for (let intento = 0; intento < 3; intento++) {
      try {
        const { data } = await http.post("/documento/", { ...base, documento: numero }, { headers: headers() });
        creado = data;
        break;
      } catch (err) {
        if (intento < 2 && esColisionDeNumero(err)) {
          const n = parseInt(numero.slice(prefijo().length), 10) + 1;
          numero = `${prefijo()}${String(n).padStart(9, "0")}`;
          continue;
        }
        throw err;
      }
    }

    const id = String(creado?.id ?? "");
    if (!id) return { exito: false, error: "Contifico no devolvió el id del documento", raw: creado };

    const envio = await enviarSri(id);
    // El POST ya creó el documento. Una consulta fallida no debe inducir otra emisión.
    let doc: DocumentoContifico;
    try {
      doc = await consultarDocumento(id);
    } catch {
      doc = {
        id, numero: String(creado.documento || numero), estadoSri: "error",
        autorizacion: "", urlRide: "", urlXml: "", raw: {},
        mensaje: "Factura creada en Contífico. Pendiente de consultar el SRI. No volver a emitir.",
      };
    }
    return {
      exito: true,
      ...doc,
      numero: doc.numero || String(creado.documento ?? numero),
      mensaje: doc.mensaje || envio.mensaje,
      raw: { creado, envio, ...(doc.raw as object) },
    };
  } catch (err) {
    const error = describirError(err);
    logger.error("[contifico] emisión fallida", { error });
    return { exito: false, error, raw: (err as AxiosError)?.response?.data };
  }
}

/** Registra el cobro de una factura ya emitida por API, para que Contifico deje de mostrarla pendiente. */
export async function registrarCobro(
  id: string,
  cobro: { forma: "EF" | "TRA" | "TC" | "CQ"; monto: number; comprobante?: string; fecha?: Date }
): Promise<{ ok: boolean; mensaje: string }> {
  if (!estaConfigurado() || !id) return { ok: false, mensaje: "Sin Contifico" };
  try {
    const body: Record<string, unknown> = {
      forma_cobro: cobro.forma,
      monto: money(cobro.monto).toFixed(2),
      fecha: fechaContifico(cobro.fecha),
    };
    if (cobro.comprobante) body.numero_comprobante = cobro.comprobante.slice(0, 15);
    if (cobro.forma === "TC") body.tipo_ping = "D";
    await http.post(`/documento/${id}/cobro/`, body, { headers: headers() });
    return { ok: true, mensaje: "" };
  } catch (err) {
    const mensaje = describirError(err);
    logger.warn("[contifico] no se pudo registrar el cobro", { id, mensaje });
    return { ok: false, mensaje };
  }
}

/**
 * Lo que un admin necesita saber antes de la primera factura real: si hay
 * credenciales, qué número saldría, y si los productos del catálogo existen.
 * Sólo lecturas contra Contifico; no crea nada.
 */
export async function diagnostico(): Promise<{
  configurado: boolean;
  apiUrl: string;
  puntoEmision: string;
  siguienteNumero: string | null;
  productos: Array<{ rol: "flete" | "arancel"; codigo: string; id: string | null; error?: string }>;
  error?: string;
}> {
  const base = {
    configurado: estaConfigurado(),
    apiUrl: env.CONTIFICO_API_URL,
    puntoEmision: prefijo().slice(0, -1),
    siguienteNumero: null as string | null,
    productos: [] as Array<{ rol: "flete" | "arancel"; codigo: string; id: string | null; error?: string }>,
  };
  if (!base.configurado) return { ...base, error: "Faltan CONTIFICO_API_KEY o CONTIFICO_TOKEN" };
  try {
    base.siguienteNumero = await siguienteNumero();
  } catch (err) {
    return { ...base, error: `No se pudo consultar Contifico: ${describirError(err)}` };
  }
  for (const [rol, codigo] of [["flete", env.CONTIFICO_PRODUCTO_FLETE], ["arancel", env.CONTIFICO_PRODUCTO_ARANCEL]] as const) {
    try {
      base.productos.push({ rol, codigo, id: await resolverProductoId(codigo) });
    } catch (err) {
      base.productos.push({ rol, codigo, id: null, error: String((err as Error).message) });
    }
  }
  return base;
}

export const contificoService = {
  diagnostico,
  estaConfigurado,
  emitirFactura,
  enviarSri,
  consultarDocumento,
  registrarCobro,
  siguienteNumero,
  resolverProductoId,
};
