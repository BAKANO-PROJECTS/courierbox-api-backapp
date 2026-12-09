import mongoose from "mongoose";
import { z } from "zod";
import { INSTRUCCIONES, TIPOS_WAREHOUSE, type IPieza } from "../models/paquete.model";

/**
 * Lo que se valida y se calcula al crear un warehouse, sin base de datos, para
 * poder probarlo solo. Medidas en pulgadas, pesos en libras.
 */

/** Pulgadas cúbicas por libra volumétrica (estándar aéreo de EE. UU.). */
export const DIVISOR_PESO_VOL = 166;
const PULG3_POR_FT3 = 1728;

const r2 = (n: number) => Math.round(n * 100) / 100;

const objectId = (mensaje: string) => z.string({ required_error: mensaje }).refine((v) => mongoose.isValidObjectId(v), mensaje);
const texto = (max: number) => z.string().trim().max(max).default("");
const medida = (campo: string) =>
  z.coerce
    .number({ invalid_type_error: `${campo} debe ser un número` })
    .positive(`${campo} debe ser mayor que 0`)
    .max(100_000, `${campo} es demasiado grande`);

export const piezaSchema = z.object({
  carrier: texto(60),
  tracking: texto(120),
  descripcion: texto(300),
  valor: z.coerce.number().min(0, "El valor no puede ser negativo").max(1_000_000).default(0),
  largo: medida("El largo"),
  ancho: medida("El ancho"),
  alto: medida("El alto"),
  pesoLb: medida("El peso"),
  cantidad: z.coerce.number().int("Las piezas deben ser un número entero").min(1, "Cada línea lleva al menos 1 pieza").max(999).default(1),
});

/** Medidas y peso de un "paquete predeterminado" (plantilla de TP). */
export const plantillaSchema = z.object({
  nombre: z.string({ required_error: "Ponle un nombre a la plantilla" }).trim().min(1, "Ponle un nombre a la plantilla").max(60),
  largo: medida("El largo"),
  ancho: medida("El ancho"),
  alto: medida("El alto"),
  pesoLb: medida("El peso"),
});

/** "Agregar gastos" de TP: va al Centro de costos con el paquete enlazado. */
export const gastoWarehouseSchema = z.object({
  proveedor: z.string({ required_error: "Indica el proveedor del gasto" }).trim().min(1, "Indica el proveedor del gasto").max(120),
  categoria: z.string({ required_error: "Elige la categoría del gasto" }).trim().min(1, "Elige la categoría del gasto").max(60),
  descripcion: z.string({ required_error: "Describe el gasto" }).trim().min(1, "Describe el gasto").max(300),
  monto: z.coerce.number({ invalid_type_error: "El monto debe ser un número" }).positive("El monto del gasto debe ser mayor que 0").max(1_000_000),
});

export const warehouseSchema = z.object({
  shipperId: objectId("Elige el shipper"),
  destinatarioId: objectId("Elige el destinatario"),
  instrucciones: z.enum(INSTRUCCIONES, { errorMap: () => ({ message: "Elige las instrucciones de envío" }) }),
  tipo: z.enum(TIPOS_WAREHOUSE, { errorMap: () => ({ message: "Tipo no válido" }) }).default("ninguno"),
  agenteId: z.union([objectId("Agente no válido"), z.literal("")]).default(""),
  agencia: texto(80),
  notas: texto(1000),
  imagenUrl: z.union([z.string().url().startsWith("https://", "La imagen debe ser https").max(500), z.literal("")]).default(""),
  firmaNombre: z.string({ required_error: "Indica la persona que firma" }).trim().min(1, "Indica la persona que firma").max(120),
  // El body tiene tope de 1 MB; una firma del pad pesa decenas de KB.
  firmaDataUrl: z.string().max(900_000, "La firma es demasiado pesada").default(""),
  notificarShipper: z.boolean().default(false),
  notificarDestinatario: z.boolean().default(false),
  piezas: z.array(piezaSchema, { required_error: "Agrega al menos una pieza" }).min(1, "Agrega al menos una pieza").max(100, "Máximo 100 líneas por warehouse"),
  gastos: z.array(gastoWarehouseSchema).max(20, "Máximo 20 gastos a la vez").default([]),
});

export const warehouseEdicionSchema = warehouseSchema.partial();

export const clienteRapidoSchema = z.object({
  nombre: z.string({ required_error: "El nombre es obligatorio" }).trim().min(1, "El nombre es obligatorio").max(80),
  apellido: texto(80),
  email: z.union([z.string().trim().toLowerCase().email("Email no válido").max(120), z.literal("")]).default(""),
  documento: z.string({ required_error: "El documento es obligatorio" }).trim().min(5, "El documento es obligatorio").max(20),
  direccion: z.string({ required_error: "La dirección es obligatoria" }).trim().min(3, "La dirección es obligatoria").max(300),
  telefono: texto(30),
});

export type WarehouseInput = z.infer<typeof warehouseSchema>;
export type PiezaInput = z.infer<typeof piezaSchema>;
export type GastoWarehouseInput = z.infer<typeof gastoWarehouseSchema>;

/** Valida en el borde y convierte el primer error en un 400 legible. */
export function validar<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.infer<T> {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const lista = { piezas: "Pieza", gastos: "Gasto" }[String(issue.path[0])];
  const donde = lista && typeof issue.path[1] === "number" ? `${lista} ${issue.path[1] + 1}: ` : "";
  throw Object.assign(new Error(`${donde}${issue.message}`), { status: 400 });
}

export function calcularPieza(p: PiezaInput): IPieza {
  const pulg3 = p.largo * p.ancho * p.alto;
  return { ...p, volumen: r2((pulg3 / PULG3_POR_FT3) * p.cantidad), pesoVol: r2(pulg3 / DIVISOR_PESO_VOL) };
}

export function totalesPiezas(piezas: IPieza[]) {
  return {
    piezas: piezas.reduce((s, p) => s + p.cantidad, 0),
    pesoLb: r2(piezas.reduce((s, p) => s + p.pesoLb * p.cantidad, 0)),
    volumenFt3: r2(piezas.reduce((s, p) => s + p.volumen, 0)),
    pesoVolLb: r2(piezas.reduce((s, p) => s + p.pesoVol * p.cantidad, 0)),
    valor: r2(piezas.reduce((s, p) => s + p.valor, 0)),
  };
}

/** Los campos de siempre del paquete que salen de las piezas (facturación usa `pesoLb`). */
export function camposDePiezas(entrada: PiezaInput[]) {
  const piezas = entrada.map(calcularPieza);
  const t = totalesPiezas(piezas);
  return {
    piezas,
    pesoLb: t.pesoLb,
    valorDeclarado: t.valor,
    trackingOriginal: piezas.map((p) => p.tracking).filter(Boolean).join(" "),
    contenido: piezas.map((p) => p.descripcion).filter(Boolean).join("; "),
  };
}
