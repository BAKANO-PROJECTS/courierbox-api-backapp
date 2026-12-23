export const falla = (mensaje: string, status = 400) => Object.assign(new Error(mensaje), { status });
export const redondear = (n: number) => Math.round(n * 100) / 100;

export function texto(v: unknown, campo: string, max = 200) {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw falla(`${campo} inválido`);
  const t = v.trim();
  if (t.length > max) throw falla(`${campo} es demasiado largo`);
  return t;
}

export function dinero(v: unknown, campo: string) {
  if (v === undefined || v === null || v === "") return 0;
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw falla(`${campo} inválido`);
  return redondear(n);
}
