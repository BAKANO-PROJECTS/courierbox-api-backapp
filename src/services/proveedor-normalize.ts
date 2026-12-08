import { models } from "../models/index";

export function normalizeProveedorNombre(nombre: string): string {
  return String(nombre || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
}

export function canonicalProveedorNombre(nombre: string): string {
  return String(nombre || '')
    .trim()
    .replace(/\s+/g, ' ')
}

/** El proveedor del catálogo con ese nombre; si no existe, lo crea. Lo usan Centro de costos y los gastos del warehouse. */
export async function resolveProveedor(proveedor?: string) {
  const input = canonicalProveedorNombre(proveedor || "");
  if (!input) return null;

  const normalized = normalizeProveedorNombre(input);
  const existing = await models.proveedores.findOne({ nombreNormalizado: normalized }).lean();
  if (existing) return existing;

  const created = await models.proveedores.create({
    nombre: input,
    nombreNormalizado: normalized,
    tipo: "",
    pais: "",
    ciudad: "",
    contacto: "",
    telefono: "",
    email: "",
    notas: "",
  });

  return created.toObject();
}
