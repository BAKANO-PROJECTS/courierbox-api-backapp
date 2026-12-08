import mongoose, { Document, Schema } from "mongoose";

export type EstadoPagoFactura = "por_verificar" | "verificado" | "devuelto" | "anulado";
export type TipoPagoFactura = "transferencia" | "deposito" | "efectivo" | "tarjeta" | "otro";
export const TIPOS_PAGO: TipoPagoFactura[] = ["transferencia", "deposito", "efectivo", "tarjeta", "otro"];
export const ESTADOS_PAGO: EstadoPagoFactura[] = ["por_verificar", "verificado", "devuelto", "anulado"];

/** Cuánto de este pago se aplica a cada factura (un pago puede cubrir varias del mismo cliente). */
export interface IAplicacionPago {
  facturaId: mongoose.Types.ObjectId;
  numeroFactura: string;
  monto: number;
}

export interface IPagoFactura extends Document {
  numero: string;
  facturas: IAplicacionPago[];
  clienteId: mongoose.Types.ObjectId;
  fecha: Date;
  tipo: TipoPagoFactura;
  monto: number;
  moneda: string;
  tasa: number;
  cuentaBancariaId: mongoose.Types.ObjectId | null;
  referencia: string;
  comprobanteUrl: string;
  nota: string;
  agenteId: mongoose.Types.ObjectId | null;
  /** null cuando lo registró el cliente desde el portal. */
  creadoPor: mongoose.Types.ObjectId | null;
  estado: EstadoPagoFactura;
  verificadoPor: mongoose.Types.ObjectId | null;
  verificadoEn: Date | null;
  devueltoPor: mongoose.Types.ObjectId | null;
  devueltoEn: Date | null;
  devueltoMotivo: string;
  anuladoPor: mongoose.Types.ObjectId | null;
  anuladoEn: Date | null;
  anuladoMotivo: string;
  origen: "portal" | "staff";
  createdAt: Date;
  updatedAt: Date;
}

const userRef = { type: Schema.Types.ObjectId, ref: "User", default: null };

const pagoFacturaSchema = new Schema<IPagoFactura>(
  {
    numero: { type: String, required: true, unique: true },
    facturas: {
      type: [
        {
          _id: false,
          facturaId: { type: Schema.Types.ObjectId, ref: "Factura", required: true },
          numeroFactura: { type: String, default: "" },
          monto: { type: Number, required: true, min: 0 },
        },
      ],
      validate: [(v: unknown[]) => v.length > 0, "El pago debe aplicarse al menos a una factura"],
    },
    clienteId: { type: Schema.Types.ObjectId, ref: "MasterCliente", required: true },
    fecha: { type: Date, default: Date.now },
    tipo: { type: String, enum: TIPOS_PAGO, default: "transferencia" },
    monto: { type: Number, required: true, min: 0 },
    moneda: { type: String, default: "USD" },
    tasa: { type: Number, default: 1 },
    cuentaBancariaId: { type: Schema.Types.ObjectId, ref: "CuentaBancaria", default: null },
    referencia: { type: String, default: "", trim: true },
    comprobanteUrl: { type: String, default: "" },
    nota: { type: String, default: "", trim: true },
    agenteId: userRef,
    creadoPor: userRef,
    estado: { type: String, enum: ESTADOS_PAGO, default: "por_verificar" },
    verificadoPor: userRef,
    verificadoEn: { type: Date, default: null },
    devueltoPor: userRef,
    devueltoEn: { type: Date, default: null },
    devueltoMotivo: { type: String, default: "" },
    anuladoPor: userRef,
    anuladoEn: { type: Date, default: null },
    anuladoMotivo: { type: String, default: "" },
    origen: { type: String, enum: ["portal", "staff"], default: "staff" },
  },
  { timestamps: true, versionKey: false }
);

pagoFacturaSchema.index({ estado: 1, fecha: -1 });
pagoFacturaSchema.index({ "facturas.facturaId": 1 });
pagoFacturaSchema.index({ clienteId: 1 });

export const PagoFactura = mongoose.model<IPagoFactura>("PagoFactura", pagoFacturaSchema);
