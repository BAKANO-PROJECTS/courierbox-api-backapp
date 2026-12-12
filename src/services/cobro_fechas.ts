/** Hoy en Ecuador como YYYY-MM-DD: las fechas de la libreta no llevan hora. */
export function hoyEcuador(ahora = new Date()) {
  return ahora.toLocaleDateString("en-CA", { timeZone: "America/Guayaquil" });
}

export const redondear = (n: number) => Math.round(n * 100) / 100;
