export function numeroRecepcion(valor: unknown): string {
  if (valor === undefined || valor === "") return "";
  const numero = typeof valor === "string" ? valor.trim().toUpperCase() : "";
  if (!numero || numero.length > 60 || /[\x00-\x1f\x7f]/.test(String(valor))) {
    throw Object.assign(new Error("Revisa el número de recepción. Usa de 1 a 60 caracteres sin saltos de línea."), { status: 400 });
  }
  return numero;
}
