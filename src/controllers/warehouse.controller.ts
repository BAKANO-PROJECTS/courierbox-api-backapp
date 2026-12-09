import type { Request, Response, NextFunction } from "express";
import { crearClienteRapido, crearWarehouse, detalleWarehouse, editarWarehouse, listarAgentes } from "../services/warehouse.service";
import { borrarPlantilla, crearPlantilla, editarPlantilla, listarGastos, listarPlantillas } from "../services/warehouse_extras.service";
import { uploadWarehouseImagen } from "../services/upload.service";
import { anularWarehouse, reactivarWarehouse } from "../services/warehouse_anular.service";

const userId = (req: Request) => String(req.user?.userId ?? "");

/** Los errores con `status` (validación, 404, 409) van tal cual; el resto al manejador global. */
function responder(fn: (req: Request) => Promise<unknown>, status = 200) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(status).json(await fn(req));
    } catch (err: any) {
      if ([400, 404, 409].includes(err?.status)) return void res.status(err.status).json({ error: err.message });
      next(err);
    }
  };
}

export const postWarehouse = responder((req) => crearWarehouse(req.body, userId(req)), 201);

export const patchWarehouse = responder((req) => editarWarehouse(String(req.params.id), req.body, userId(req)));

export const getGastosWarehouse = responder(async (req) => ({ gastos: await listarGastos(String(req.params.id)) }));

export const getPlantillas = responder(async () => ({ plantillas: await listarPlantillas() }));
export const postPlantilla = responder(async (req) => ({ plantilla: await crearPlantilla(req.body) }), 201);
export const patchPlantilla = responder(async (req) => ({ plantilla: await editarPlantilla(String(req.params.id), req.body) }));
export const deletePlantilla = responder(async (req) => {
  await borrarPlantilla(String(req.params.id));
  return { ok: true };
});

export const getWarehouse = responder(async (req) => {
  const paquete = await detalleWarehouse(String(req.params.id));
  if (!paquete) throw Object.assign(new Error("Warehouse no encontrado"), { status: 404 });
  return { paquete };
});

export const postClienteRapido = responder(async (req) => ({ cliente: await crearClienteRapido(req.body) }), 201);

export const getAgentes = responder(async () => ({ agentes: await listarAgentes() }));

export const postImagenWarehouse = responder(async (req) => {
  const file = req.file;
  if (!file) throw Object.assign(new Error("Adjunta una imagen"), { status: 400 });
  if (!/^image\/(png|jpeg)$/.test(file.mimetype)) throw Object.assign(new Error("La imagen debe ser JPG o PNG"), { status: 400 });
  return { url: (await uploadWarehouseImagen(file.buffer)).url };
});

export const postAnularWarehouse = responder((req) => anularWarehouse(String(req.params.id), req.body?.motivo, userId(req)));
export const postReactivarWarehouse = responder((req) => reactivarWarehouse(String(req.params.id)));
