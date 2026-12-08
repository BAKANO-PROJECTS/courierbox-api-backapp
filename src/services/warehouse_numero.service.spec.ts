import { beforeEach, describe, expect, it, vi } from "vitest";

/** Un Mongo de juguete con la misma semántica que usa el contador: $inc, $max con upsert y exists. */
const db = vi.hoisted(() => ({ contador: null as number | null, wrs: [] as string[] }));

vi.mock("../models/index", () => ({
  models: {
    contadores: {
      findOneAndUpdate: (_f: unknown, u: { $inc: { seq: number } }) => ({
        lean: async () => {
          if (db.contador === null) return null;
          db.contador += u.$inc.seq;
          return { _id: "wr", seq: db.contador };
        },
      }),
      updateOne: async (_f: unknown, u: { $max: { seq: number } }) => {
        db.contador = Math.max(db.contador ?? -Infinity, u.$max.seq);
      },
    },
    paquetes: {
      // Lo que calcularía el pipeline: el número más alto dentro de cada WR.
      aggregate: async () => {
        const nums = db.wrs.map((w) => Number(w.match(/\d+/)?.[0] ?? 0));
        return nums.length ? [{ max: Math.max(...nums) }] : [];
      },
      exists: async (f: { wr: { $in: string[] } }) => (f.wr.$in.some((w) => db.wrs.includes(w)) ? { _id: "x" } : null),
    },
  },
}));

import { formatearWr, siguienteWr } from "./warehouse_numero.service";

beforeEach(() => {
  db.contador = null;
  db.wrs = [];
});

describe("numeración de warehouses", () => {
  it("rellena a 8 dígitos", () => {
    expect(formatearWr(40274)).toBe("00040274");
    expect(formatearWr(123456789)).toBe("123456789");
  });

  it("la primera vez sigue la secuencia de TP desde el mayor WR guardado", async () => {
    db.wrs = ["WR839943", "00040273", "WR846668 DIVIDIDO"];
    expect(await siguienteWr()).toBe("00846669");
    expect(await siguienteWr()).toBe("00846670");
  });

  it("sin warehouses previos arranca en 1", async () => {
    expect(await siguienteWr()).toBe("00000001");
  });

  it("salta un número que ya entró por el Excel de TP, con o sin prefijo", async () => {
    db.contador = 10;
    db.wrs = ["WR11", "00000012"];
    expect(await siguienteWr()).toBe("00000013");
  });

  it("nunca repite un número aunque se pidan muchos a la vez", async () => {
    db.wrs = ["00040273"];
    const wrs = await Promise.all(Array.from({ length: 25 }, () => siguienteWr()));
    expect(new Set(wrs).size).toBe(25);
    expect(wrs.every((w) => Number(w) > 40273)).toBe(true);
  });
});
