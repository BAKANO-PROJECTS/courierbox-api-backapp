import mongoose, { Schema } from "mongoose";

// El número conserva los ceros iniciales. El costo se registra una vez por
// recepción, aunque se hayan ingresado sus cajas en varios manifiestos.
interface IRecepcion {
  _id: string;
  costo: number;
  fechaIngreso: Date;
  actualizadoPor: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<IRecepcion>({
  _id: { type: String, required: true },
  costo: { type: Number, min: 0, required: true },
  fechaIngreso: { type: Date, required: true, index: true },
  actualizadoPor: { type: Schema.Types.ObjectId, ref: "User", required: true },
}, { timestamps: true, versionKey: false });

export const Recepcion = mongoose.model<IRecepcion>("Recepcion", schema);
