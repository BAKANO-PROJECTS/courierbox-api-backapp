import mongoose from "mongoose";
import {
  Obligacion,
  RolPago,
  TIPOS_GASTO,
  TIPOS_OBLIGACION,
  type IEgreso,
  type ILineaComision,
  type IObligacion,
} from "../models/pagos_gerencia.model";

/** Pagos de Oscar (obligaciones con check mensual) y roles de pago del equipo. */

const MES = /^\d{4}-\d{2}$/;
const PERIODO = /^\d{4}-\d{2}(-Q[12])?$/;

const falla = (mensaje: string, status = 400) => Object.assign(new Error(mensaje), { status });
const redondear = (n: number) => Math.round(n * 100) / 100;

function texto(v: unknown, campo: string, max = 200) {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw falla(`${campo} inválido`);
  const t = v.trim();
  if (t.length > max) throw falla(`${campo} es demasiado largo`);
  return t;
}

function dinero(v: unknown, campo: string) {
  if (v === undefined || v === null || v === "") return 0;
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw falla(`${campo} inválido`);
  return redondear(n);
}

function buscarId(id: string) {
  if (!mongoose.isValidObjectId(id)) throw falla("No encontrado", 404);
  return id;
}

/** Meses entre dos YYYY-MM (b - a). */
export function mesesEntre(a: string, b: string) {
  const [ya, ma] = a.split("-").map(Number);
  const [yb, mb] = b.split("-").map(Number);
  return (yb - ya) * 12 + (mb - ma);
}

// ——— Obligaciones ———

type ObligacionPlana = Pick<IObligacion, "obligacion" | "mesInicio" | "letras" | "valor" | "meses"> & Record<string, any>;

/** Qué obligaciones tocan en un mes y con qué valor/estado. */
export function obligacionesDelMes<T extends ObligacionPlana>(docs: T[], mes: string) {
  const fila = [];
  for (const o of docs) {
    const n = mesesEntre(o.mesInicio, mes);
    if (n < 0) continue;
    if (o.obligacion === "eventual" && n > 0) continue;
    if (o.obligacion === "diferida" && n >= (o.letras ?? 1)) continue;
    const m = o.meses.find((x) => x.mes === mes);
    fila.push({
      ...o,
      mes,
      valorMes: m?.valor ?? o.valor,
      pagado: m?.pagado ?? false,
      letra: o.obligacion === "diferida" ? n + 1 : null,
      letrasPagadas: o.obligacion === "diferida" ? o.meses.filter((x) => x.pagado).length : null,
    });
  }
  return fila.sort((a, b) => a.diaPago - b.diaPago);
}

function camposObligacion(body: Record<string, unknown>) {
  const tipo = body.tipo as (typeof TIPOS_GASTO)[number];
  if (!TIPOS_GASTO.includes(tipo)) throw falla("Tipo inválido");
  const obligacion = body.obligacion as (typeof TIPOS_OBLIGACION)[number];
  if (!TIPOS_OBLIGACION.includes(obligacion)) throw falla("Tipo de obligación inválido");
  const titulo = texto(body.titulo, "Título");
  if (!titulo) throw falla("El título es obligatorio");
  const diaPago = Number(body.diaPago);
  if (!Number.isInteger(diaPago) || diaPago < 1 || diaPago > 31) throw falla("El día de pago va de 1 a 31");
  const mesInicio = String(body.mesInicio ?? "");
  if (!MES.test(mesInicio)) throw falla("Mes de inicio inválido");
  let letras: number | null = null;
  if (obligacion === "diferida") {
    letras = Number(body.letras);
    if (!Number.isInteger(letras) || letras < 1 || letras > 600) throw falla("Indica cuántas letras son");
  }
  return {
    tipo,
    titulo,
    destinatario: texto(body.destinatario, "Destinatario"),
    valor: dinero(body.valor, "Valor"),
    diaPago,
    obligacion,
    letras,
    mesInicio,
  };
}

export async function listarObligaciones(mes: string) {
  if (!MES.test(mes)) throw falla("Mes inválido");
  const docs = await Obligacion.find().lean();
  return obligacionesDelMes(docs as unknown as ObligacionPlana[], mes);
}

export async function crearObligacion(body: Record<string, unknown>) {
  return (await Obligacion.create(camposObligacion(body))).toObject();
}

export async function actualizarObligacion(id: string, body: Record<string, unknown>) {
  const doc = await Obligacion.findByIdAndUpdate(buscarId(id), camposObligacion(body), { new: true, runValidators: true }).lean();
  if (!doc) throw falla("No encontrado", 404);
  return doc;
}

export async function eliminarObligacion(id: string) {
  await Obligacion.findByIdAndDelete(buscarId(id));
}

/** El check de pagado y/o el valor de ese mes (valor null = vuelve al base). */
export async function marcarMes(id: string, mes: string, body: Record<string, unknown>) {
  if (!MES.test(mes)) throw falla("Mes inválido");
  const doc = await Obligacion.findById(buscarId(id));
  if (!doc) throw falla("No encontrado", 404);
  let m = doc.meses.find((x) => x.mes === mes);
  if (!m) {
    doc.meses.push({ mes, pagado: false, valor: null });
    m = doc.meses[doc.meses.length - 1];
  }
  if (body.pagado !== undefined) {
    if (typeof body.pagado !== "boolean") throw falla("Pagado inválido");
    m.pagado = body.pagado;
  }
  if (body.valor !== undefined) m.valor = body.valor === null || body.valor === "" ? null : dinero(body.valor, "Valor");
  await doc.save();
  return obligacionesDelMes([doc.toObject() as unknown as ObligacionPlana], mes)[0] ?? null;
}

// ——— Roles de pago ———

function lineas(v: unknown, campo: string): ILineaComision[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 300) throw falla(`${campo} inválido`);
  return v.map((l: any) => ({
    cliente: texto(l?.cliente, "Cliente"),
    item: texto(l?.item, "Ítem"),
    valorPagado: dinero(l?.valorPagado, "Valor pagado"),
    comision: dinero(l?.comision, "Comisión"),
    status: l?.status === "finalizado" ? "finalizado" : "pendiente",
  }));
}

function egreso(v: any, campo: string): IEgreso {
  return { valor: dinero(v?.valor, campo), detalle: texto(v?.detalle, `Detalle de ${campo}`, 500) };
}

/** Totales del rol: ingresos (base + comisiones) - egresos. */
export function calcularRol(r: {
  base: number;
  ventas: { comision: number }[];
  gestiones: { comision: number }[];
  prestamos: IEgreso;
  adelantos: IEgreso;
  multas: IEgreso;
  descuentos: IEgreso;
}) {
  const suma = (xs: { comision: number }[]) => redondear(xs.reduce((s, x) => s + x.comision, 0));
  const totalVentas = suma(r.ventas);
  const totalGestiones = suma(r.gestiones);
  const totalIngresos = redondear(r.base + totalVentas + totalGestiones);
  const totalEgresos = redondear(r.prestamos.valor + r.adelantos.valor + r.multas.valor + r.descuentos.valor);
  return { totalVentas, totalGestiones, totalIngresos, totalEgresos, aPagar: redondear(totalIngresos - totalEgresos) };
}

/** Lo que manda el colaborador desde el link público. Reenviar el mismo periodo lo reemplaza. */
export async function recibirRol(body: Record<string, any>) {
  const nombre = texto(body.nombre, "Nombre");
  if (nombre.length < 3) throw falla("Escribe tu nombre completo");
  const cedula = texto(body.cedula, "Cédula").replace(/\D/g, "");
  if (!/^\d{10}$/.test(cedula)) throw falla("La cédula debe tener 10 dígitos");
  const periodo = String(body.periodo ?? "");
  if (!PERIODO.test(periodo)) throw falla("Periodo inválido");

  const datos = {
    nombre,
    cedula,
    periodo,
    base: dinero(body.base, "Base"),
    ventas: lineas(body.ventas, "Ventas"),
    gestiones: lineas(body.gestiones, "Gestiones de compra"),
    prestamos: egreso(body.prestamos, "préstamos"),
    adelantos: egreso(body.adelantos, "adelantos"),
    multas: egreso(body.multas, "multas"),
    descuentos: egreso(body.descuentos, "descuentos"),
    banco: texto(body.banco, "Banco"),
    cuenta: texto(body.cuenta, "Cuenta"),
    tipoCuenta: texto(body.tipoCuenta, "Tipo de cuenta"),
    numero: texto(body.numero, "Número"),
    titular: texto(body.titular, "Titular"),
  };
  const previo = await RolPago.findOne({ cedula, periodo }).select("estado").lean();
  if (previo?.estado === "pagado") throw falla("Este rol ya fue pagado; si hay un error, avisa a gerencia.", 409);

  const doc = await RolPago.findOneAndUpdate(
    { cedula, periodo },
    { ...datos, ...calcularRol(datos), estado: "recibido" },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
  ).lean();
  // Al colaborador solo le devolvemos su total, nada más del registro.
  return { aPagar: doc!.aPagar, reemplazado: !!previo };
}

export async function listarRoles(periodo?: string) {
  const filtro = periodo && /^\d{4}-\d{2}$/.test(periodo) ? { periodo: { $regex: `^${periodo}` } } : {};
  return RolPago.find(filtro).sort({ periodo: -1, nombre: 1 }).lean();
}

export async function cambiarEstadoRol(id: string, estado: unknown) {
  if (estado !== "recibido" && estado !== "pagado") throw falla("Estado inválido");
  const doc = await RolPago.findByIdAndUpdate(buscarId(id), { estado }, { new: true }).lean();
  if (!doc) throw falla("No encontrado", 404);
  return doc;
}

export async function eliminarRol(id: string) {
  await RolPago.findByIdAndDelete(buscarId(id));
}
