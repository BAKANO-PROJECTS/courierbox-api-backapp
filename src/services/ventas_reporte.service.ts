import { toMoney } from "./venta_producto.service";

/**
 * Lo que Oscar descarga y sube en Excel del módulo de ventas de productos:
 * el reporte de ventas con costo, comisión y margen, y el stock con el mismo
 * formato que se usa para reiniciarlo (descargas, editas, vuelves a subir).
 */

type VentaReporte = {
  fecha: Date | string;
  vendedorNombre?: string;
  clienteNombre?: string;
  productoNombre?: string;
  cantidad: number;
  precioUnitario: number;
  items?: unknown[];
  subtotal: number;
  valorEnvio?: number;
  metodoEntrega?: string;
  total: number;
  costoUnitario: number;
  comisionUnitaria: number;
  valorPagado: number;
  saldo: number;
  estadoPago: string;
  metodoPago?: string;
  esCredito?: boolean;
  observacion?: string;
};

/** Margen de una venta: lo que queda del precio (sin envío) después de costo y comisión. */
export function margenVenta(v: Pick<VentaReporte, "subtotal" | "cantidad" | "costoUnitario" | "comisionUnitaria">) {
  const costo = toMoney((v.costoUnitario || 0) * (v.cantidad || 0));
  const comision = toMoney((v.comisionUnitaria || 0) * (v.cantidad || 0));
  const margen = toMoney((v.subtotal || 0) - costo - comision);
  return { costo, comision, margen, margenPct: v.subtotal ? Math.round((margen / v.subtotal) * 1000) / 10 : 0 };
}

const dia = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

export function filaReporteVenta(v: VentaReporte) {
  const m = margenVenta(v);
  return {
    Fecha: dia(v.fecha),
    Vendedor: v.vendedorNombre || "",
    Cliente: v.clienteNombre || "",
    Producto: v.productoNombre || "",
    Cantidad: v.cantidad,
    // Con varios items el precio es de cada uno; el producto ya los lista.
    "Precio unitario": (v.items?.length ?? 0) > 1 ? "" : toMoney(v.precioUnitario),
    Subtotal: toMoney(v.subtotal),
    Envío: v.metodoEntrega === "envio" ? toMoney(v.valorEnvio) : 0,
    Total: toMoney(v.total),
    Costo: m.costo,
    Comisión: m.comision,
    Margen: m.margen,
    "Margen %": m.margenPct,
    Pagado: toMoney(v.valorPagado),
    Saldo: toMoney(v.saldo),
    Estado: v.estadoPago,
    "Método de pago": v.metodoPago || "",
    Crédito: v.esCredito ? "Sí" : "No",
    Observación: v.observacion || "",
  };
}

type Producto = {
  nombre: string;
  descripcion?: string;
  stock: number;
  precio: number;
  precioMayorista: number;
  costo: number;
  comision: number;
  activo: boolean;
};

/** Las primeras seis columnas son las del ingreso de stock; las demás se ignoran al subirlo. */
export function filaInventario(p: Producto) {
  return {
    Item: p.nombre,
    Descripción: p.descripcion || "",
    Cantidad: p.stock,
    Precio: toMoney(p.precio),
    Costo: toMoney(p.costo),
    Comisión: toMoney(p.comision),
    "Precio mayorista": toMoney(p.precioMayorista),
    "Margen unitario": toMoney(p.precio - p.costo - p.comision),
    "Valor del stock (costo)": toMoney(Math.max(p.stock, 0) * p.costo),
    Activo: p.activo ? "Sí" : "No",
  };
}

// ——— Lectura del Excel de ingreso de stock ———

export type FilaStock = {
  nombre: string;
  descripcion: string;
  stock: number;
  precio: number;
  costo: number;
  comision: number;
  precioMayorista?: number;
};

const clave = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

const COLUMNAS: Record<string, keyof FilaStock> = {
  item: "nombre",
  producto: "nombre",
  nombre: "nombre",
  descripcion: "descripcion",
  cantidad: "stock",
  stock: "stock",
  precio: "precio",
  costo: "costo",
  comision: "comision",
  preciomayorista: "precioMayorista",
  mayorista: "precioMayorista",
};

/** Nombre del producto tal como se compara: sin mayúsculas, tildes ni espacios de más. */
export const nombreClave = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

function numero(v: unknown): number {
  if (typeof v === "number") return v;
  const s = String(v ?? "").replace(/[$\s]/g, "");
  if (!s) return 0;
  // "1.250,50" → coma decimal; "1,250.50" → punto decimal.
  const normal = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  return Number(normal);
}

/**
 * Valida todas las filas antes de tocar nada: si una está mal, no se sube ninguna
 * y se devuelve la lista de errores con su número de fila del Excel.
 */
export function leerFilasStock(filas: Record<string, unknown>[]) {
  const errores: string[] = [];
  const items: FilaStock[] = [];
  const vistos = new Map<string, number>();

  filas.forEach((cruda, i) => {
    const filaExcel = i + 2; // la 1 es la cabecera
    const f: Record<string, unknown> = {};
    for (const [col, valor] of Object.entries(cruda)) {
      const campo = COLUMNAS[clave(col)];
      if (campo && f[campo] === undefined) f[campo] = valor;
    }
    const nombre = String(f.nombre ?? "").trim();
    const vacia = !nombre && Object.values(f).every((v) => v === "" || v === undefined || v === null);
    if (vacia) return;
    if (!nombre) return void errores.push(`Fila ${filaExcel}: falta el item`);
    if (nombre.length > 200) return void errores.push(`Fila ${filaExcel}: el item es demasiado largo`);

    const previa = vistos.get(nombreClave(nombre));
    if (previa) return void errores.push(`Fila ${filaExcel}: "${nombre}" ya está en la fila ${previa}`);
    vistos.set(nombreClave(nombre), filaExcel);

    const stock = numero(f.stock);
    if (!Number.isInteger(stock) || stock < 0) return void errores.push(`Fila ${filaExcel}: la cantidad debe ser un número entero de 0 o más`);
    const montos = { precio: numero(f.precio), costo: numero(f.costo), comision: numero(f.comision) };
    const malo = Object.entries(montos).find(([, v]) => !Number.isFinite(v) || v < 0);
    if (malo) return void errores.push(`Fila ${filaExcel}: ${malo[0]} inválido`);

    const item: FilaStock = {
      nombre,
      descripcion: String(f.descripcion ?? "").trim().slice(0, 1000),
      stock,
      precio: toMoney(montos.precio),
      costo: toMoney(montos.costo),
      comision: toMoney(montos.comision),
    };
    if (f.precioMayorista !== undefined && f.precioMayorista !== "") {
      const pm = numero(f.precioMayorista);
      if (!Number.isFinite(pm) || pm < 0) return void errores.push(`Fila ${filaExcel}: precio mayorista inválido`);
      item.precioMayorista = toMoney(pm);
    }
    items.push(item);
  });

  if (!items.length && !errores.length) errores.push("El archivo no tiene productos");
  return { items, errores };
}
