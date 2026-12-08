import { models } from "../models/index";

/**
 * Numeración propia de warehouses. Un contador atómico ($inc) en `contadores`
 * con `_id: "wr"`. La primera vez se siembra con el mayor warehouse de TP ya
 * guardado (8 dígitos, "00040273") o con WR_INICIO, lo que sea mayor, así la
 * secuencia sigue donde quedó TP. Los "WR846668" del Excel son IDs de caja de
 * otra serie y no cuentan: sembrar con ellos saltaría a 00846669.
 */

/** Último warehouse visto en TP el 2026-12-08; súbelo con WR_INICIO al hacer el corte. */
const WR_INICIO_DEFECTO = 40273;
const wrInicio = () => Number(process.env.WR_INICIO) || WR_INICIO_DEFECTO;

const CLAVE = "wr";

export const formatearWr = (n: number) => String(n).padStart(8, "0");

/** El mayor warehouse con formato de TP (8 dígitos) ya guardado. */
export async function maxWrGuardado(): Promise<number> {
  const [r] = await models.paquetes.aggregate<{ max: number }>([
    { $match: { wr: /^\d{8}$/ } },
    { $project: { n: { $convert: { input: "$wr", to: "long", onError: 0, onNull: 0 } } } },
    { $group: { _id: null, max: { $max: "$n" } } },
  ]);
  return Math.max(Number(r?.max ?? 0), wrInicio());
}

async function incrementar(): Promise<number | null> {
  const doc = await models.contadores.findOneAndUpdate({ _id: CLAVE }, { $inc: { seq: 1 } }, { returnDocument: "after" }).lean();
  return doc ? doc.seq : null;
}

export async function siguienteNumero(): Promise<number> {
  const n = await incrementar();
  if (n !== null) return n;
  const max = await maxWrGuardado();
  try {
    // $max: si dos sembradores llegan a la vez, ninguno baja el contador del otro.
    await models.contadores.updateOne({ _id: CLAVE }, { $max: { seq: max } }, { upsert: true });
  } catch (err: any) {
    if (err?.code !== 11000) throw err; // el otro sembrador insertó primero: ya existe
  }
  const sembrado = await incrementar();
  if (sembrado === null) throw new Error("No se pudo iniciar la numeración de warehouses");
  return sembrado;
}

/**
 * El próximo WR libre. Mientras TP siga en uso puede entrar por Excel un
 * número que el contador todavía no pasó; ese se salta, nunca se reutiliza.
 */
export async function siguienteWr(): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const n = await siguienteNumero();
    const wr = formatearWr(n);
    const usado = await models.paquetes.exists({ wr });
    if (!usado) return wr;
  }
  throw new Error("No se encontró un número de warehouse libre");
}
