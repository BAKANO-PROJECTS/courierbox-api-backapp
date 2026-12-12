/** Hasta este total el SRI admite facturar a consumidor final sin identificación. */
export const TOPE_CONSUMIDOR_FINAL = 50;
export const RUC_CONSUMIDOR_FINAL = "9999999999999";

// ---------------------------------------------------------------------------
// Identificación ecuatoriana
// ---------------------------------------------------------------------------

export const soloDigitos = (s: unknown) => String(s ?? "").replace(/\D+/g, "");

function provinciaValida(id: string) {
  const p = Number(id.slice(0, 2));
  return (p >= 1 && p <= 24) || p === 30;
}

/** Cédula: módulo 10 con pesos 2,1,2,1… sobre los 9 primeros dígitos. */
export function cedulaValida(raw: string): boolean {
  const id = soloDigitos(raw);
  if (id.length !== 10 || !provinciaValida(id) || Number(id[2]) > 5) return false;
  let suma = 0;
  for (let i = 0; i < 9; i++) {
    let v = Number(id[i]) * (i % 2 === 0 ? 2 : 1);
    if (v > 9) v -= 9;
    suma += v;
  }
  const verificador = (10 - (suma % 10)) % 10;
  return verificador === Number(id[9]);
}

/**
 * RUC: persona natural (cédula válida + 001), sociedad pública (3er dígito 6,
 * sufijo 0001) o privada (9, sufijo 001). A las sociedades no se les aplica el
 * módulo 11 clásico: el SRI dejó de asignar RUCs con ese dígito verificador y
 * el propio RUC de Courier Box (0993388549001) no lo cumple. Formato y sufijo
 * bastan; si el número no existe, el SRI lo rechaza al autorizar.
 */
export function rucValido(raw: string): boolean {
  const id = soloDigitos(raw);
  if (id === RUC_CONSUMIDOR_FINAL) return true;
  if (id.length !== 13 || !provinciaValida(id)) return false;
  const tercer = Number(id[2]);
  if (tercer < 6) return cedulaValida(id.slice(0, 10)) && id.slice(10) === "001";
  if (tercer === 6) return id.slice(9) === "0001";
  if (tercer === 9) return id.slice(10) === "001";
  return false;
}

export function identificacionValida(raw: string): boolean {
  const id = soloDigitos(raw);
  return id.length === 13 ? rucValido(id) : cedulaValida(id);
}

// ---------------------------------------------------------------------------
// Datos faltantes
// ---------------------------------------------------------------------------

export interface DatoFaltante {
  campo: "cedulaRuc" | "nombreOficial" | "email" | "telefono" | "direccion";
  mensaje: string;
  /** Sin esto el SRI rechaza o Contifico no acepta; lo demás sólo mejora la factura. */
  requerido: boolean;
}

export interface ClienteFacturable {
  id: string;
  nombreOficial: string;
  cedulaRuc: string;
  email: string;
  telefono: string;
  direccion: string;
  codigoCasillero: string;
}

/**
 * Lo que le falta al cliente para que la factura salga y el SRI la autorice.
 * La identificación manda: sin cédula o RUC válido sólo queda consumidor final,
 * y eso el SRI lo admite únicamente hasta $50.
 */
export function validarClienteParaFactura(
  cliente: Partial<ClienteFacturable>,
  totalGeneral: number
): { faltantes: DatoFaltante[]; consumidorFinalPosible: boolean; listo: boolean } {
  const faltantes: DatoFaltante[] = [];
  const id = soloDigitos(cliente.cedulaRuc);
  const consumidorFinalPosible = totalGeneral <= TOPE_CONSUMIDOR_FINAL;

  if (!id) {
    faltantes.push({
      campo: "cedulaRuc",
      requerido: true,
      mensaje: consumidorFinalPosible
        ? "Sin cédula o RUC. Puedes facturar a consumidor final porque el total no pasa de $50, o completar la identificación."
        : `Sin cédula o RUC. El SRI no admite consumidor final por más de $${TOPE_CONSUMIDOR_FINAL}.`,
    });
  } else if (!identificacionValida(id)) {
    faltantes.push({
      campo: "cedulaRuc",
      requerido: true,
      mensaje: `"${cliente.cedulaRuc}" no es una cédula ni un RUC válido. Corrígelo o el SRI rechaza la factura.`,
    });
  }

  if (!String(cliente.nombreOficial ?? "").trim()) {
    faltantes.push({ campo: "nombreOficial", requerido: true, mensaje: "Sin nombre o razón social." });
  }

  const email = String(cliente.email ?? "").trim();
  if (!email) {
    faltantes.push({ campo: "email", requerido: false, mensaje: "Sin correo: la factura no le llegará por email." });
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    faltantes.push({ campo: "email", requerido: false, mensaje: `"${email}" no parece un correo válido.` });
  }

  if (!soloDigitos(cliente.telefono)) {
    faltantes.push({ campo: "telefono", requerido: false, mensaje: "Sin teléfono para avisarle por WhatsApp." });
  }

  if (!String(cliente.direccion ?? "").trim()) {
    faltantes.push({ campo: "direccion", requerido: false, mensaje: "Sin dirección; el RIDE sale sin ella." });
  }

  return { faltantes, consumidorFinalPosible, listo: !faltantes.some((f) => f.requerido) };
}

export function clienteFacturable(c: any): ClienteFacturable {
  return {
    id: String(c?._id ?? ""),
    nombreOficial: String(c?.nombreOficial ?? ""),
    cedulaRuc: String(c?.cedulaRuc ?? ""),
    email: String(c?.email ?? ""),
    telefono: String(c?.telefono ?? ""),
    direccion: String(c?.direccion ?? ""),
    codigoCasillero: String(c?.codigoCasillero ?? ""),
  };
}
