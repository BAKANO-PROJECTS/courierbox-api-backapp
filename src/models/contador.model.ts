import mongoose, { Schema } from "mongoose";

/** Secuencias atómicas por clave (`_id`), p. ej. "wr" para la numeración de warehouses. */
export interface IContador {
  _id: string;
  seq: number;
}

const contadorSchema = new Schema<IContador>({ _id: { type: String }, seq: { type: Number, default: 0 } }, { versionKey: false });

export const Contador = mongoose.model<IContador>("Contador", contadorSchema, "contadores");
