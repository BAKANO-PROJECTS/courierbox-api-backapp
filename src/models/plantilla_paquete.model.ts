import mongoose, { Document, Schema } from "mongoose";

/** "Paquetes predeterminados" de Tracking Premium: medidas y peso de una caja que se repite. */
export interface IPlantillaPaquete extends Document {
  nombre: string;
  largo: number;
  ancho: number;
  alto: number;
  pesoLb: number;
  createdAt: Date;
  updatedAt: Date;
}

const plantillaPaqueteSchema = new Schema<IPlantillaPaquete>(
  {
    nombre: { type: String, required: true, trim: true, unique: true },
    largo: { type: Number, required: true, min: 0 },
    ancho: { type: Number, required: true, min: 0 },
    alto: { type: Number, required: true, min: 0 },
    pesoLb: { type: Number, required: true, min: 0 },
  },
  { timestamps: true, versionKey: false }
);

export const PlantillaPaquete = mongoose.model<IPlantillaPaquete>("PlantillaPaquete", plantillaPaqueteSchema);
