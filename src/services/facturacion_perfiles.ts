import mongoose from "mongoose";
import { models } from "../models/index";
import { clienteFacturable, identificacionValida, soloDigitos, type ClienteFacturable } from "./facturacion_cliente";
// ---------------------------------------------------------------------------
// Perfiles de facturación (a quién se factura)
// ---------------------------------------------------------------------------

export const PERFIL_PRINCIPAL = "principal";

export interface PerfilFacturacion {
  id: string;
  etiqueta: string;
  identificacion: string;
  razonSocial: string;
  email: string;
  telefono: string;
  direccion: string;
  principal: boolean;
}

function perfilPrincipalDe(c: any): PerfilFacturacion {
  return {
    id: PERFIL_PRINCIPAL,
    etiqueta: "Datos del cliente",
    identificacion: String(c?.cedulaRuc ?? ""),
    razonSocial: String(c?.nombreOficial ?? ""),
    email: String(c?.email ?? ""),
    telefono: String(c?.telefono ?? ""),
    direccion: String(c?.direccion ?? ""),
    principal: true,
  };
}

function todos(c: any): PerfilFacturacion[] {
  const extras = (Array.isArray(c?.perfilesFacturacion) ? c.perfilesFacturacion : []).map((p: any) => ({
    id: String(p._id),
    etiqueta: String(p.etiqueta ?? ""),
    identificacion: String(p.identificacion ?? ""),
    razonSocial: String(p.razonSocial ?? ""),
    email: String(p.email ?? ""),
    telefono: String(p.telefono ?? ""),
    direccion: String(p.direccion ?? ""),
    principal: false,
  }));
  return [perfilPrincipalDe(c), ...extras];
}

const texto = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
function clave(p: Omit<PerfilFacturacion, "id" | "principal">) {
  return JSON.stringify([texto(p.razonSocial), texto(p.identificacion).replace(/[. -]/g, ""),
    texto(p.email), texto(p.telefono).replace(/[() .-]/g, ""), texto(p.direccion)]);
}

export function perfilesDe(c: any): PerfilFacturacion[] {
  const vistos = new Set<string>();
  return todos(c).filter(p => {
    const k = clave(p);
    if (vistos.has(k)) return false;
    vistos.add(k);
    return true;
  });
}

/** Los datos con los que sale la factura, según el perfil elegido (principal si no se indica). */
export function datosSegunPerfil(c: any, perfilId?: string): { datos: ClienteFacturable; perfil: PerfilFacturacion } | null {
  const perfiles = perfilesDe(c);
  const elegido = todos(c).find(p => p.id === (perfilId || PERFIL_PRINCIPAL));
  const perfil = elegido && perfiles.find(p => clave(p) === clave(elegido));
  if (!perfil) return null;
  const base = clienteFacturable(c);
  return {
    perfil,
    datos: {
      ...base,
      nombreOficial: perfil.razonSocial || base.nombreOficial,
      cedulaRuc: perfil.identificacion,
      email: perfil.email,
      telefono: perfil.telefono,
      direccion: perfil.direccion,
    },
  };
}

export async function listarPerfiles(clienteId: string): Promise<{ exito: true; perfiles: PerfilFacturacion[] } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(clienteId)) return { exito: false, error: "Cliente inválido" };
  const c = await models.masterClientes.findById(clienteId).lean();
  if (!c) return { exito: false, error: "Cliente no encontrado" };
  return { exito: true, perfiles: perfilesDe(c) };
}

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function limpiarPerfil(datos: Partial<Omit<PerfilFacturacion, "id" | "principal">>): { ok: true; valor: Omit<PerfilFacturacion, "id" | "principal"> } | { ok: false; error: string } {
  const identificacion = soloDigitos(datos.identificacion);
  if (identificacion && !identificacionValida(identificacion)) return { ok: false, error: "Esa cédula o RUC no es válido." };
  const razonSocial = String(datos.razonSocial ?? "").trim();
  if (!razonSocial) return { ok: false, error: "El nombre o razón social no puede quedar vacío." };
  const email = String(datos.email ?? "").trim().toLowerCase();
  if (email && !EMAIL_RX.test(email)) return { ok: false, error: `"${email}" no es un correo válido. Revísalo o déjalo vacío.` };
  return {
    ok: true,
    valor: {
      etiqueta: String(datos.etiqueta ?? "").trim().slice(0, 60),
      identificacion,
      razonSocial,
      email,
      telefono: String(datos.telefono ?? "").trim(),
      direccion: String(datos.direccion ?? "").trim(),
    },
  };
}

/**
 * Crea o edita un perfil de facturación. `perfilId` vacío crea uno nuevo;
 * "principal" edita los datos del propio cliente.
 */
export async function guardarPerfil(
  clienteId: string,
  perfilId: string | null,
  datos: Partial<Omit<PerfilFacturacion, "id" | "principal">>
): Promise<{ exito: true; perfil: PerfilFacturacion; perfiles: PerfilFacturacion[] } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(clienteId)) return { exito: false, error: "Cliente inválido" };
  const limpio = limpiarPerfil(datos);
  if (!limpio.ok) return { exito: false, error: limpio.error };
  const v = limpio.valor;

  const actual = await models.masterClientes.findById(clienteId).lean();
  if (!actual) return { exito: false, error: "Cliente no encontrado" };
  const perfiles = perfilesDe(actual);
  const igual = perfiles.find(p => clave(p) === clave(v));
  if (igual && !perfilId) return { exito: true, perfil: igual, perfiles };
  if (igual && igual.id !== perfilId) return { exito: false, error: "Estos datos ya están guardados. Selecciona el perfil existente." };

  if (perfilId === PERFIL_PRINCIPAL) {
    const r = await completarDatosCliente(clienteId, {
      nombreOficial: v.razonSocial, cedulaRuc: v.identificacion,
      email: v.email, telefono: v.telefono, direccion: v.direccion,
    });
    if (!r.exito) return r;
  } else {
    if (perfilId && (!mongoose.isValidObjectId(perfilId) || !perfiles.some(p => p.id === perfilId)))
      return { exito: false, error: "Perfil inválido" };
    const registro = { _id: new mongoose.Types.ObjectId(perfilId || undefined), ...v };
    const filtro = { _id: clienteId, updatedAt: actual.updatedAt ?? null };
    const r = perfilId
      ? await models.masterClientes.updateOne({ ...filtro, "perfilesFacturacion._id": perfilId },
          { $set: { "perfilesFacturacion.$": registro } })
      : await models.masterClientes.updateOne(filtro, { $push: { perfilesFacturacion: registro } });
    if (!r.matchedCount) return { exito: false, error: "Los datos cambiaron. Vuelve a abrir la factura." };
    perfilId = String(registro._id);
  }
  const lista = await listarPerfiles(clienteId);
  if (!lista.exito) return lista;
  const perfil = lista.perfiles.find(p => p.id === perfilId) ?? lista.perfiles.find(p => clave(p) === clave(v));
  if (!perfil) return { exito: false, error: "El perfil cambió. Revisa los datos." };
  return { ...lista, perfil };
}

export async function eliminarPerfil(clienteId: string, perfilId: string): Promise<{ exito: true; perfiles: PerfilFacturacion[] } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(clienteId) || !mongoose.isValidObjectId(perfilId)) return { exito: false, error: "Perfil inválido" };
  await models.masterClientes.updateOne({ _id: clienteId }, { $pull: { perfilesFacturacion: { _id: new mongoose.Types.ObjectId(perfilId) } } });
  const c = await models.masterClientes.findById(clienteId).lean();
  if (!c) return { exito: false, error: "Cliente no encontrado" };
  return { exito: true, perfiles: perfilesDe(c) };
}

/**
 * Completa los datos de facturación del cliente desde el counter. La cédula o
 * RUC se valida como lo hará el SRI, y no puede pertenecer a otro cliente.
 */
export async function completarDatosCliente(
  id: string,
  datos: Partial<Pick<ClienteFacturable, "nombreOficial" | "cedulaRuc" | "email" | "telefono" | "direccion">>
): Promise<{ exito: true; cliente: ClienteFacturable } | { exito: false; error: string }> {
  if (!mongoose.isValidObjectId(id)) return { exito: false, error: "Cliente inválido" };
  const set: Record<string, string> = {};

  if (datos.cedulaRuc !== undefined) {
    const idn = soloDigitos(datos.cedulaRuc);
    if (idn && !identificacionValida(idn)) return { exito: false, error: "Esa cédula o RUC no es válido." };
    if (idn) {
      const otro = await models.masterClientes.findOne({ cedulaRuc: idn, _id: { $ne: id } }).lean();
      if (otro) {
        return { exito: false, error: `Esa cédula/RUC ya pertenece a ${(otro as any).nombreOficial} (${(otro as any).codigoCasillero}).` };
      }
    }
    set.cedulaRuc = idn;
  }
  if (datos.nombreOficial !== undefined) {
    const n = String(datos.nombreOficial).trim();
    if (!n) return { exito: false, error: "El nombre no puede quedar vacío." };
    set.nombreOficial = n;
  }
  if (datos.email !== undefined) {
    const email = String(datos.email).trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return { exito: false, error: `"${email}" no es un correo válido. Revísalo o déjalo vacío.` };
    }
    set.email = email;
  }
  if (datos.telefono !== undefined) set.telefono = String(datos.telefono).trim();
  if (datos.direccion !== undefined) set.direccion = String(datos.direccion).trim();

  const actualizado = await models.masterClientes.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
  if (!actualizado) return { exito: false, error: "Cliente no encontrado" };
  return { exito: true, cliente: clienteFacturable(actualizado) };
}

// ---------------------------------------------------------------------------
