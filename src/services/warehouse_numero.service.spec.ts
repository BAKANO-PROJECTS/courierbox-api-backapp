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
      // Lo que calcularía el pipeline: solo los warehouses de TP (8 dígitos).
      aggregate: async () => {
        const nums = db.wrs.filter((w) => /^\d{8}$/.test(w)).map(Number);
        return nums.length ? [{ max: Math.max(...nums) }] : [];
      },
      exists: async (f: { wr: string }) => (db.wrs.includes(f.wr) ? { _id: "x" } : null),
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

  it("sigue la secuencia de warehouses de TP e ignora los IDs de caja WR…", async () => {
    db.wrs = ["WR839943", "00040300", "WR846668 DIVIDIDO"];
    expect(await siguienteWr()).toBe("00040301");
    expect(await siguienteWr()).toBe("00040302");
  });

  it("sin warehouses de TP guardados arranca después del último visto en TP", async () => {
    db.wrs = ["WR839943"];
    expect(await siguienteWr()).toBe("00040274");
  });

  it("WR_INICIO sube el punto de partida al hacer el corte", async () => {
    process.env.WR_INICIO = "40500";
    try {
      expect(await siguienteWr()).toBe("00040501");
    } finally {
      delete process.env.WR_INICIO;
    }
  });

  it("salta un número que ya entró por el Excel de TP", async () => {
    db.contador = 40280;
    db.wrs = ["00040281"];
    expect(await siguienteWr()).toBe("00040282");
  });

  it("nunca repite un número aunque se pidan muchos a la vez", async () => {
    db.wrs = ["00040273"];
    const wrs = await Promise.all(Array.from({ length: 25 }, () => siguienteWr()));
    expect(new Set(wrs).size).toBe(25);
    expect(wrs.every((w) => Number(w) > 40273)).toBe(true);
  });
});
