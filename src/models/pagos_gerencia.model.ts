import mongoose, { Document, Schema } from "mongoose";

/**
 * Lo que Oscar maneja solo en su vista de gerencia:
 * - Obligaciones: los pagos mensuales/quincenales que él hace (con un check por mes).
 * - Roles de pago: lo que cada colaborador llena desde el link público.
 */

export const TIPOS_GASTO = ["COURIER BOX", "PERSONAL", "NEMO", "DKC"] as const;
export const TIPOS_OBLIGACION = ["fija", "eventual", "variable", "diferida"] as const;

export interface IMesObligacion {
  /** YYYY-MM */
  mes: string;
  pagado: boolean;
  /** null = usa el valor base de la obligación. */
  valor: number | null;
}

export interface IObligacion extends Document {
  tipo: (typeof TIPOS_GASTO)[number];
  titulo: string;
  destinatario: string;
  valor: number;
  diaPago: number;
  obligacion: (typeof TIPOS_OBLIGACION)[number];
  /** Solo diferida: cuántas letras son. */
  letras: number | null;
  /** YYYY-MM desde el que aparece (eventual: solo ese mes). */
  mesInicio: string;
  meses: IMesObligacion[];
  createdAt: Date;
  updatedAt: Date;
}

const mesSchema = new Schema<IMesObligacion>(
  {
    mes: { type: String, required: true },
    pagado: { type: Boolean, default: false },
    valor: { type: Number, default: null, min: 0 },
  },
  { _id: false }
);

const obligacionSchema = new Schema<IObligacion>(
  {
    tipo: { type: String, enum: TIPOS_GASTO, required: true },
    titulo: { type: String, required: true, trim: true },
    destinatario: { type: String, default: "", trim: true },
    valor: { type: Number, required: true, min: 0 },
    diaPago: { type: Number, required: true, min: 1, max: 31 },
    obligacion: { type: String, enum: TIPOS_OBLIGACION, required: true },
    letras: { type: Number, default: null, min: 1 },
    mesInicio: { type: String, required: true },
    meses: { type: [mesSchema], default: [] },
  },
  { timestamps: true, versionKey: false, collection: "obligaciones_gerencia" }
);

export const Obligacion = mongoose.model<IObligacion>("ObligacionGerencia", obligacionSchema);

// ——— Roles de pago ———

export interface ILineaComision {
  cliente: string;
  item: string;
  valorPagado: number;
  comision: number;
  status: "pendiente" | "finalizado";
}

export interface IEgreso {
  valor: number;
  detalle: string;
}

export interface IRolPago extends Document {
  nombre: string;
  cedula: string;
  /** YYYY-MM, o YYYY-MM-Q1 / YYYY-MM-Q2 si es por quincena. */
  periodo: string;
  base: number;
  ventas: ILineaComision[];
  gestiones: ILineaComision[];
  prestamos: IEgreso;
  adelantos: IEgreso;
  multas: IEgreso;
  descuentos: IEgreso;
  banco: string;
  cuenta: string;
  tipoCuenta: string;
  numero: string;
  titular: string;
  totalVentas: number;
  totalGestiones: number;
  totalIngresos: number;
  totalEgresos: number;
  aPagar: number;
  estado: "recibido" | "pagado";
  createdAt: Date;
  updatedAt: Date;
}

const lineaSchema = new Schema<ILineaComision>(
  {
    cliente: { type: String, default: "", trim: true },
    item: { type: String, default: "", trim: true },
    valorPagado: { type: Number, default: 0 },
    comision: { type: Number, default: 0 },
    status: { type: String, enum: ["pendiente", "finalizado"], default: "pendiente" },
  },
  { _id: false }
);

const egresoSchema = new Schema<IEgreso>(
  { valor: { type: Number, default: 0 }, detalle: { type: String, default: "", trim: true } },
  { _id: false }
);

const rolSchema = new Schema<IRolPago>(
  {
    nombre: { type: String, required: true, trim: true },
    cedula: { type: String, required: true, trim: true },
    periodo: { type: String, required: true },
    base: { type: Number, default: 0 },
    ventas: { type: [lineaSchema], default: [] },
    gestiones: { type: [lineaSchema], default: [] },
    prestamos: { type: egresoSchema, default: () => ({}) },
    adelantos: { type: egresoSchema, default: () => ({}) },
    multas: { type: egresoSchema, default: () => ({}) },
    descuentos: { type: egresoSchema, default: () => ({}) },
    banco: { type: String, default: "", trim: true },
    cuenta: { type: String, default: "", trim: true },
    tipoCuenta: { type: String, default: "", trim: true },
    numero: { type: String, default: "", trim: true },
    titular: { type: String, default: "", trim: true },
    totalVentas: { type: Number, default: 0 },
    totalGestiones: { type: Number, default: 0 },
    totalIngresos: { type: Number, default: 0 },
    totalEgresos: { type: Number, default: 0 },
    aPagar: { type: Number, default: 0 },
    estado: { type: String, enum: ["recibido", "pagado"], default: "recibido" },
  },
  { timestamps: true, versionKey: false, collection: "roles_pago" }
);

// Un rol por persona y periodo: si lo vuelve a enviar, se reemplaza.
rolSchema.index({ cedula: 1, periodo: 1 }, { unique: true });

export const RolPago = mongoose.model<IRolPago>("RolPago", rolSchema);
