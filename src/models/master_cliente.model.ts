import mongoose, { Document, Schema } from "mongoose";

/**
 * Otros datos a los que un cliente puede pedir que se le facture: el RUC de
 * su empresa, un familiar, etc. Los datos "principales" del cliente son los
 * campos de arriba; estos son alternativas que elige el counter al facturar.
 */
export interface IPerfilFacturacion {
  _id: mongoose.Types.ObjectId;
  etiqueta: string;
  identificacion: string;
  razonSocial: string;
  email: string;
  telefono: string;
  direccion: string;
}

export interface IMasterCliente extends Document {
  asesorId?: mongoose.Types.ObjectId;
  asesorAsignadoEn?: Date;
  codigoCasillero: string;
  cedulaRuc: string;
  documentoUnico?: string;
  nombreOficial: string;
  email: string;
  telefono: string;
  /** Para la factura electrónica; vacío en los clientes importados del manifiesto. */
  direccion: string;
  perfilesFacturacion: IPerfilFacturacion[];
  subagencyId: string;
  notas: string;
  createdAt: Date;
  updatedAt: Date;
}

const masterClienteSchema = new Schema<IMasterCliente>(
  {
    asesorId: { type: Schema.Types.ObjectId, ref: "User" },
    asesorAsignadoEn: Date,
    codigoCasillero: { type: String, required: true, unique: true, uppercase: true, trim: true },
    documentoUnico: { type: String, unique: true, sparse: true, select: false },
    cedulaRuc: { type: String, default: "" },
    nombreOficial: { type: String, required: true },
    email: { type: String, default: "" },
    telefono: { type: String, default: "" },
    direccion: { type: String, default: "" },
    perfilesFacturacion: {
      type: [
        new Schema<IPerfilFacturacion>(
          {
            etiqueta: { type: String, default: "" },
            identificacion: { type: String, default: "" },
            razonSocial: { type: String, default: "" },
            email: { type: String, default: "" },
            telefono: { type: String, default: "" },
            direccion: { type: String, default: "" },
          },
          { _id: true }
        ),
      ],
      default: [],
    },
    subagencyId: { type: String, default: "" },
    notas: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false }
);

masterClienteSchema.index({ cedulaRuc: 1 });
masterClienteSchema.index({ nombreOficial: "text" });

// Índice disperso para nuevas altas y cambios, sin reescribir clientes históricos.
async function verificarDocumento(valor: string, id: unknown) {
  const doc = valor.trim().toUpperCase().replace(/[.\s-]/g, "");
  if (!doc || !/^[A-Z0-9]+$/.test(doc)) return undefined;
  const separador = "[.\\s-]*";
  const patron = new RegExp("^" + separador + doc.split("").join(separador) + separador + "$", "i");
  const existe = await MasterCliente.exists({ cedulaRuc: patron, _id: { $ne: String(id) } });
  if (existe) throw Object.assign(new Error("Ya existe un cliente con ese documento."), { status: 409 });
  return doc;
}

masterClienteSchema.pre("save", async function () {
  if (this.isModified("cedulaRuc")) this.documentoUnico = await verificarDocumento(this.cedulaRuc, this._id);
});

masterClienteSchema.pre("findOneAndUpdate", async function () {
  const cambio = this.getUpdate();
  if (!cambio || Array.isArray(cambio) || typeof cambio.$set?.cedulaRuc !== "string") return;
  const doc = await verificarDocumento(cambio.$set.cedulaRuc, this.getFilter()._id);
  if (doc) cambio.$set.documentoUnico = doc;
  else cambio.$unset = { ...cambio.$unset, documentoUnico: 1 };
});

export const MasterCliente = mongoose.model<IMasterCliente>("MasterCliente", masterClienteSchema);
