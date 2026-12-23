import { EstadoResultados, RUBROS_RESULTADOS } from "../models/pagos_gerencia.model";
import { operacionDelMes, periodoResultados } from "./resultados_operativos.service";
import { falla, texto, dinero } from "./validacion_gerencia";

/** Las filas de gastos del Excel de Oscar; un mes nuevo arranca con estas en 0. */
export const GASTOS_BASE = [
  "Administración", "Supervisor", "Jefe de bodega", "Asistente de bodega", "Asesor comercial", "Vendedor 2",
  "Asistente de gerencia", "Redes sociales / RRSS", "Alquiler", "Dominio", "Internet móvil", "Internet fijo",
  "Luz", "Agua", "Contador", "IESS", "Pauta / Ads", "Amazon Prime", "Insumos", "Combustible", "Mantenimiento",
];

const LINEAS_COMISION = ["courier", "gestiones", "ventas"] as const;

function comisiones(v: unknown, campo: string) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 100) throw falla(`${campo} inválido`);
  return v.map((c: any) => ({ asesor: texto(c?.asesor, "Asesor", 120), valor: dinero(c?.valor, `Comisión de ${campo}`) }));
}

export async function leerEstado(mes: string) {
  periodoResultados(mes);
  const [doc, operacion] = await Promise.all([EstadoResultados.findOne({ mes }).lean(), operacionDelMes(mes)]);
  if (doc) return { ...doc, operacion };
  return {
    mes,
    ingresos: { courier: 0, gestiones: 0, ventas: 0 },
    costos: { courier: 0, envios: 0, gestiones: 0, productos: 0 },
    comisiones: { courier: [], gestiones: [], ventas: [] },
    gastos: GASTOS_BASE.map((concepto) => ({ concepto, valor: 0 })),
    nuevo: true,
    operacion,
  };
}

export async function guardarEstado(mes: string, body: Record<string, any>) {
  periodoResultados(mes);
  const i = body.ingresos ?? {};
  const c = body.costos ?? {};
  const k = body.comisiones ?? {};
  if (!Array.isArray(body.gastos ?? []) || (body.gastos ?? []).length > 100) throw falla("Gastos inválidos");
  const { manuales } = body;
  if (manuales !== undefined && (!Array.isArray(manuales) || manuales.length > RUBROS_RESULTADOS.length
    || manuales.some(campo => !RUBROS_RESULTADOS.includes(campo)))) throw falla("Rubros manuales inválidos");
  const datos = {
    ...(manuales !== undefined ? { manuales } : {}),
    mes,
    ingresos: { courier: dinero(i.courier, "Courier"), gestiones: dinero(i.gestiones, "Gestiones"), ventas: dinero(i.ventas, "Ventas") },
    costos: {
      courier: dinero(c.courier, "Costo courier"),
      envios: dinero(c.envios, "Envíos"),
      gestiones: dinero(c.gestiones, "Costo gestiones"),
      productos: dinero(c.productos, "Costo productos"),
    },
    comisiones: Object.fromEntries(LINEAS_COMISION.map((l) => [l, comisiones(k[l], l)])),
    gastos: (body.gastos ?? [])
      .map((g: any) => ({ concepto: texto(g?.concepto, "Concepto", 120), valor: dinero(g?.valor, "Gasto") }))
      .filter((g: { concepto: string }) => g.concepto),
  };
  // Las cifras vinculadas nunca se guardan como importes manuales.
  const operacion = await operacionDelMes(mes);
  const doc = await EstadoResultados.findOneAndUpdate({ mes }, datos, { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }).lean();
  return { ...doc, operacion };
}
