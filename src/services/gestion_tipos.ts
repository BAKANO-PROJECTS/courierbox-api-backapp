export type GestionCompraEstado = "borrador" | "activa" | "completado" | "cancelado";
export type GestionCompraStage = "solicitada" | "revisando" | "comprada" | "en_transito" | "entregada";

export interface GestionCompraFotoInput {
  url: string;
  title?: string;
  createdAt?: string | Date;
}

export interface CreateGestionCompraInput {
  asesorId: string;
  contactoId: string;
  valorTotal: number;
  valorReserva: number;
  reservaConfirmada?: boolean;
  cuentaBancariaId: string;
  costoVenta: number;
  valorComision: number;
  feeConfigId?: string;
  paginaCompra: string;
  fechaEntregaTentativa: string; // ISO string
  imagenCompraUrl?: string;
  fotosRelacionadas?: GestionCompraFotoInput[];
  stage?: GestionCompraStage;
  notas?: string;
  estado?: GestionCompraEstado;
  tipoServicio?: "logistica" | "compra_total";
  prioridad?: "normal" | "alta" | "urgente";
  fechaLimiteCompra?: string;
  productos?: Array<{
    tienda: string;
    enlace?: string;
    descripcion: string;
    cantidad?: number;
    variante?: string;
    valorUnitario?: number;
    valorEnvio?: number;
    peso?: number;
  }>;
  createdByUserId: string;
  createdByUserName: string;
}

export interface UpdateGestionCompraInput {
  // Financials — admin only
  valorTotal?: number;
  valorReserva?: number;
  cuentaBancariaId?: string;
  costoVenta?: number;
  valorComision?: number;
  // Asesor can edit these
  paginaCompra?: string;
  fechaEntregaTentativa?: string;
  imagenCompraUrl?: string;
  fotosRelacionadas?: GestionCompraFotoInput[];
  stage?: GestionCompraStage;
  notas?: string;
  estado?: GestionCompraEstado;
}
