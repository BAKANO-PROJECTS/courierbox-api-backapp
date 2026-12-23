import mongoose, { Document, Schema } from "mongoose";

export type EstadoPaquete =
  | "importado"
  | "pendiente_validacion"
  | "validado"
  | "facturado"
  | "pagado"
  | "despachado"
  /** Anulado como en TP: sale de facturación y del counter, se puede reactivar. */
  | "anulado";

export const INSTRUCCIONES = ["ninguna", "aereo", "maritimo", "terrestre"] as const;
export const TIPOS_WAREHOUSE = ["ninguno", "refrigerado", "express"] as const;

/** Una línea de la tabla de piezas del warehouse nativo (medidas en pulgadas). */
export interface IPieza {
  carrier: string;
  tracking: string;
  descripcion: string;
  valor: number;
  largo: number;
  ancho: number;
  alto: number;
  /** Peso de UNA pieza; la línea pesa pesoLb × cantidad. */
  pesoLb: number;
  cantidad: number;
  /** ft³ de la línea completa: L·W·H / 1728 × cantidad. */
  volumen: number;
  /** Peso volumétrico de UNA pieza: L·W·H / divisor. */
  pesoVol: number;
}

export interface IPaquete extends Document {
  recepcionNumero?: string;
  recepcionFecha?: Date;
  wr: string;
  sh: string;
  mg: string;
  trackingOriginal: string;
  pesoLb: number;
  contenido: string;
  statusProveedor: string;
  notas: string;
  notasExtraidas: string;
  consigneeNombre: string;
  consigneeLimpio: string;
  subagencyId: string;
  /** Lo que trae el manifiesto de "Ingreso de carga"; vacío en importaciones antiguas. */
  fechaIngreso: Date | null;
  origen: string;
  agencia: string;
  ciudad: string;
  direccion: string;
  valorDeclarado: number;
  reempaque: boolean | null;
  masterClienteId: mongoose.Types.ObjectId | null;
  estado: EstadoPaquete;
  facturaId: mongoose.Types.ObjectId | null;
  // Warehouse creado en CourierBox (no viene del Excel de TP). Todo opcional:
  // las cajas importadas no los tienen.
  shipperId?: mongoose.Types.ObjectId | null;
  shipperNombre?: string;
  instrucciones?: (typeof INSTRUCCIONES)[number];
  tipo?: (typeof TIPOS_WAREHOUSE)[number];
  agenteId?: mongoose.Types.ObjectId | null;
  imagenUrl?: string;
  firmaNombre?: string;
  firmaUrl?: string;
  piezas?: IPieza[];
  anulacion?: { fecha: Date; usuarioId: mongoose.Types.ObjectId | null; motivo: string; estadoPrevio: EstadoPaquete } | null;
  createdAt: Date;
  updatedAt: Date;
}

const paqueteSchema = new Schema<IPaquete>(
  {
    recepcionNumero: { type: String, index: true, sparse: true },
    recepcionFecha: Date,
    wr: { type: String, default: "" },
    sh: { type: String, default: "", uppercase: true, trim: true },
    mg: { type: String, default: "" },
    trackingOriginal: { type: String, default: "" },
    pesoLb: { type: Number, default: 0 },
    contenido: { type: String, default: "" },
    statusProveedor: { type: String, default: "" },
    notas: { type: String, default: "" },
    notasExtraidas: { type: String, default: "" },
    consigneeNombre: { type: String, default: "" },
    consigneeLimpio: { type: String, default: "" },
    subagencyId: { type: String, default: "" },
    fechaIngreso: { type: Date, default: null },
    origen: { type: String, default: "" },
    agencia: { type: String, default: "" },
    ciudad: { type: String, default: "" },
    direccion: { type: String, default: "" },
    valorDeclarado: { type: Number, default: 0 },
    reempaque: { type: Boolean, default: null },
    masterClienteId: { type: Schema.Types.ObjectId, ref: "MasterCliente", default: null },
    estado: {
      type: String,
      enum: ["importado", "pendiente_validacion", "validado", "facturado", "pagado", "despachado", "anulado"],
      default: "importado",
    },
    facturaId: { type: Schema.Types.ObjectId, ref: "Factura", default: null },
    shipperId: { type: Schema.Types.ObjectId, ref: "MasterCliente" },
    shipperNombre: { type: String },
    instrucciones: { type: String, enum: INSTRUCCIONES },
    tipo: { type: String, enum: TIPOS_WAREHOUSE },
    agenteId: { type: Schema.Types.ObjectId, ref: "User" },
    imagenUrl: { type: String },
    firmaNombre: { type: String },
    firmaUrl: { type: String },
    piezas: {
      type: [
        new Schema<IPieza>(
          {
            carrier: { type: String, default: "" },
            tracking: { type: String, default: "" },
            descripcion: { type: String, default: "" },
            valor: { type: Number, default: 0 },
            largo: { type: Number, required: true },
            ancho: { type: Number, required: true },
            alto: { type: Number, required: true },
            pesoLb: { type: Number, required: true },
            cantidad: { type: Number, default: 1 },
            volumen: { type: Number, default: 0 },
            pesoVol: { type: Number, default: 0 },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    anulacion: {
      type: new Schema(
        {
          fecha: { type: Date, required: true },
          usuarioId: { type: Schema.Types.ObjectId, ref: "User", default: null },
          motivo: { type: String, default: "" },
          estadoPrevio: { type: String, required: true },
        },
        { _id: false }
      ),
      default: undefined,
    },
  },
  { timestamps: true, versionKey: false }
);

paqueteSchema.index({ wr: 1 });
paqueteSchema.index({ fechaIngreso: -1 });
paqueteSchema.index({ sh: 1 });
paqueteSchema.index({ masterClienteId: 1 });
paqueteSchema.index({ estado: 1 });

export const Paquete = mongoose.model<IPaquete>("Paquete", paqueteSchema);
