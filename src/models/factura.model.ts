import type { DatosEnvio, ComisionEnvio } from "../services/comisiones_envio";
import mongoose, { Document, Schema } from "mongoose";

export type EstadoFactura =
  | "pendiente"
  | "verificando"
  | "pagada"
  | "cancelada"
  | "anulada";

export type EstadoSri =
  | "sin_enviar"
  | "firmado"
  | "enviado"
  | "autorizado"
  | "rechazado"
  | "error"
  | "simulado";

export type TipoLineaLibre = "servicio" | "item" | "seguro" | "delivery" | "courier" | "reembolso" | "aduana" | "gestion";
export const TIPOS_LINEA_LIBRE: TipoLineaLibre[] = ["servicio", "item", "seguro", "delivery", "courier", "reembolso", "aduana", "gestion"];

/** Línea escrita a mano en la factura (además de las cajas), como "Incluir servicio/ítem" en TP. */
export interface ILineaLibre extends DatosEnvio {
  tipo: TipoLineaLibre;
  descripcion: string;
  cantidad: number;
  precioUnitario: number;
  gravaIva: boolean;
}

export interface IFactura extends Document {
  asesorId?: mongoose.Types.ObjectId;
  asesorNombre?: string;
  comisionesEnvio?: ComisionEnvio[];
  autorizacionEnvio?: object;
  notasComision?: { numero: string; fecha: string; proporcion: number; registradoPor: string; lineas: ComisionEnvio[] }[];
  numeroFactura: string;
  cargos?: import("../services/tarifas_invoice").Cargo[];
  /** Id del documento en Contifico; vacío si la emisión falló. */
  contificoId: string;
  /** Clave de acceso / número de autorización del SRI (49 dígitos) cuando ya está autorizada. */
  autorizacionSri: string;
  estadoSri: EstadoSri;
  /** Último mensaje del SRI o de Contifico, para que el counter sepa qué corregir. */
  mensajeSri: string;
  xmlUrl: string;
  autorizadaEn: Date | null;
  sriRevisadoEn: Date | null;
  masterClienteId: mongoose.Types.ObjectId;
  /** Los datos con los que salió la factura (pueden ser un perfil alterno del cliente). */
  facturadoA: { perfilId: string; identificacion: string; razonSocial: string; email: string };
  paquetes: mongoose.Types.ObjectId[];
  pesoTotalLb: number;
  totalFlete: number;
  totalArancel: number;
  totalGeneral: number;
  correoReenviadoEn?: Date;
  notificacionOmitida?: boolean;
  ivaPaquetes?: number;
  iva: number;
  /** Factura libre: servicios, ítems y seguro. Las de sólo cajas la dejan vacía. */
  lineas: ILineaLibre[];
  /** Antes del descuento; 0 en las facturas de sólo cajas, que no lo guardaban. */
  subtotal: number;
  descuentoPorcentaje: number;
  descuento: number;
  /** Lo que grava IVA, ya con el descuento. */
  baseIva: number;
  /** null = vence el día de emisión (createdAt), como las de antes. */
  fechaVencimiento: Date | null;
  /** Algo que Contifico no deja hacer por API y alguien debe resolver a mano (p. ej. reversar un cobro). */
  contificoPendiente: string;
  pdfUrl: string;
  contificoResponse: object;
  estado: EstadoFactura;
  referenciaPago: string;
  comprobanteUrl: string;
  pagadaEn: Date;
  /** Suma de los pagos verificados (PagoFactura). Facturas sin pagos lo dejan en 0. */
  pagado: number;
  /** Suma de los pagos aún por verificar; no se puede pagar dos veces el mismo saldo. */
  porVerificar: number;
  /** Anulación interna: libera las cajas para volver a facturarlas. En el SRI se anula aparte. */
  anuladaMotivo: string;
  anuladaPor: mongoose.Types.ObjectId | null;
  anuladaEn: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const datosEnvio = { servicio: String, mercaderia: String, detalleMercaderia: String, valorDeclarado: Number };
const facturaSchema = new Schema<IFactura>(
  {
    asesorId: { type: Schema.Types.ObjectId, ref: "User" },
    asesorNombre: String,
    comisionesEnvio: { type: [Schema.Types.Mixed], select: false, default: undefined },
    autorizacionEnvio: { type: Schema.Types.Mixed, select: false },
    notasComision: { type: [Schema.Types.Mixed], select: false, default: undefined },
    cargos: [{ _id: false, ...datosEnvio, cantidad: Number, paqueteId: String, nombre: String, pesoLb: Number, fleteLb: Number, arancelLb: Number }],
    numeroFactura: { type: String, default: "" },
    contificoId: { type: String, default: "" },
    autorizacionSri: { type: String, default: "" },
    estadoSri: {
      type: String,
      enum: ["sin_enviar", "firmado", "enviado", "autorizado", "rechazado", "error", "simulado"],
      default: "sin_enviar",
    },
    mensajeSri: { type: String, default: "" },
    xmlUrl: { type: String, default: "" },
    autorizadaEn: { type: Date, default: null },
    sriRevisadoEn: { type: Date, default: null },
    masterClienteId: { type: Schema.Types.ObjectId, ref: "MasterCliente", required: true },
    facturadoA: {
      perfilId: { type: String, default: "principal" },
      identificacion: { type: String, default: "" },
      razonSocial: { type: String, default: "" },
      email: { type: String, default: "" },
    },
    paquetes: [{ type: Schema.Types.ObjectId, ref: "Paquete" }],
    pesoTotalLb: { type: Number, default: 0 },
    totalFlete: { type: Number, default: 0 },
    totalArancel: { type: Number, default: 0 },
    totalGeneral: { type: Number, default: 0 },
    correoReenviadoEn: Date,
    notificacionOmitida: Boolean,
    ivaPaquetes: Number,
    iva: { type: Number, default: 0 },
    lineas: {
      type: [
        {
          _id: false, ...datosEnvio,
          tipo: { type: String, enum: TIPOS_LINEA_LIBRE, required: true },
          descripcion: { type: String, required: true, trim: true },
          cantidad: { type: Number, required: true, min: 0 },
          precioUnitario: { type: Number, required: true, min: 0 },
          gravaIva: { type: Boolean, default: true },
        },
      ],
      default: [],
    },
    subtotal: { type: Number, default: 0 },
    descuentoPorcentaje: { type: Number, default: 0 },
    descuento: { type: Number, default: 0 },
    baseIva: { type: Number, default: 0 },
    fechaVencimiento: { type: Date, default: null },
    contificoPendiente: { type: String, default: "" },
    pdfUrl: { type: String, default: "" },
    contificoResponse: { type: Schema.Types.Mixed, default: {} },
    estado: {
      type: String,
      enum: ["pendiente", "verificando", "pagada", "cancelada", "anulada"],
      default: "pendiente",
    },
    referenciaPago: { type: String, default: "" },
    comprobanteUrl: { type: String, default: "" },
    pagadaEn: { type: Date, default: null },
    pagado: { type: Number, default: 0 },
    porVerificar: { type: Number, default: 0 },
    anuladaMotivo: { type: String, default: "" },
    anuladaPor: { type: Schema.Types.ObjectId, ref: "User", default: null },
    anuladaEn: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false }
);

facturaSchema.index({ "notasComision.numero": 1 }, { unique: true, sparse: true });
facturaSchema.index({ "notasComision.fecha": 1 }, { sparse: true });
facturaSchema.index({ asesorId: 1, createdAt: 1 });
facturaSchema.index({ masterClienteId: 1 });
facturaSchema.index({ estado: 1 });
facturaSchema.index({ numeroFactura: 1 });
facturaSchema.index({ contificoId: 1 });
facturaSchema.index({ estadoSri: 1 });

export const Factura = mongoose.model<IFactura>("Factura", facturaSchema);
