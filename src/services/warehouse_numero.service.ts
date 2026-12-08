import { models } from "../models/index";

/**
 * Numeración propia de warehouses. Un contador atómico ($inc) en `contadores`
 * con `_id: "wr"`. La primera vez se siembra con el mayor número que ya hay en
 * `paquetes.wr` (los de TP: "WR846668", "00040274"…), así la secuencia sigue
 * donde quedó TP en vez de arrancar en 1.
 */

const CLAVE = "wr";

export const formatearWr = (n: number) => String(n).padStart(8, "0");

/** El mayor número guardado en un WR, ignora el prefijo que traiga. */
export async function maxWrGuardado(): Promise<number> {
  const [r] = await models.paquetes.aggregate<{ max: number }>([
    { $match: { wr: /\d/ } },
    {
      $project: {
        n: {
          $convert: {
            input: { $let: { vars: { m: { $regexFind: { input: "$wr", regex: /\d+/ } } }, in: "$$m.match" } },
            to: "long",
            onError: 0,
            onNull: 0,
          },
        },
      },
    },
    { $group: { _id: null, max: { $max: "$n" } } },
  ]);
  return Number(r?.max ?? 0);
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
    const usado = await models.paquetes.exists({ wr: { $in: [wr, `WR${n}`] } });
    if (!usado) return wr;
  }
  throw new Error("No se encontró un número de warehouse libre");
}
