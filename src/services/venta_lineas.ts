import { toMoney } from "./venta_producto.service";

/**
 * Una venta puede llevar varios items. Cada línea guarda su propio precio, costo
 * y comisión; la venta guarda además los totales en los campos de siempre
 * (cantidad, subtotal, costoUnitario, comisionUnitaria), así reportes, comisiones
 * y cuentas por cobrar siguen leyendo una sola venta sin saber de líneas.
 */

export type ProductoParaLinea = { _id: unknown; nombre: string; precio?: number; costo?: number; comision?: number };

export type LineaVenta = {
  productoId?: string;
  productoNombre: string;
  cantidad: number;
  precioModo: "automatico" | "manual";
  precioUnitario: number;
  costoUnitario: number;
  comisionUnitaria: number;
  subtotal: number;
};

const positivo = (v: unknown) => Math.max(Number(v) || 0, 0);

/** Arma las líneas del body. Acepta `items` o, como antes, un solo producto suelto. */
export function armarLineas(
  body: Record<string, any>,
  productos: Map<string, ProductoParaLinea>
): { lineas: LineaVenta[] } | { error: string } {
  const crudas: Record<string, any>[] = Array.isArray(body.items) && body.items.length ? body.items : [body];
  if (crudas.length > 50) return { error: "Una venta puede tener hasta 50 items" };

  const lineas: LineaVenta[] = [];
  for (const [i, l] of crudas.entries()) {
    const producto = l.productoId ? productos.get(String(l.productoId)) : undefined;
    if (l.productoId && !producto) return { error: `El producto del item ${i + 1} ya no existe en el inventario` };
    const productoNombre = producto?.nombre || String(l.productoNombre ?? "").trim();
    if (!productoNombre) return { error: `Escoge el producto del item ${i + 1}` };

    const cantidad = Number(l.cantidad ?? 1);
    if (!Number.isInteger(cantidad) || cantidad < 1) return { error: `La cantidad de ${productoNombre} debe ser un entero de 1 o más` };

    // El precio sale del inventario salvo que el vendedor lo haya cambiado a mano.
    const precioModo = l.precioModo === "manual" ? "manual" : "automatico";
    const precioUnitario = toMoney(
      precioModo === "manual" ? positivo(l.precioUnitario) : positivo(producto?.precio) || positivo(l.precioUnitario)
    );
    lineas.push({
      productoId: producto ? String(producto._id) : undefined,
      productoNombre,
      cantidad,
      precioModo,
      precioUnitario,
      costoUnitario: toMoney(positivo(producto?.costo) || positivo(l.costoUnitario)),
      comisionUnitaria: toMoney(positivo(producto?.comision) || positivo(l.comisionUnitaria)),
      subtotal: toMoney(precioUnitario * cantidad),
    });
  }
  return { lineas };
}

/** Los totales de la venta, en los campos que ya usa todo el sistema. */
export function totalesLineas(lineas: LineaVenta[]) {
  const cantidad = lineas.reduce((a, l) => a + l.cantidad, 0);
  const subtotal = toMoney(lineas.reduce((a, l) => a + l.subtotal, 0));
  const costo = lineas.reduce((a, l) => a + l.costoUnitario * l.cantidad, 0);
  const comision = lineas.reduce((a, l) => a + l.comisionUnitaria * l.cantidad, 0);
  const una = lineas.length === 1 ? lineas[0] : undefined;
  return {
    cantidad,
    subtotal,
    productoId: una?.productoId,
    productoNombre: una ? una.productoNombre : lineas.map((l) => (l.cantidad > 1 ? `${l.productoNombre} × ${l.cantidad}` : l.productoNombre)).join(", "),
    precioModo: una ? una.precioModo : ("manual" as const),
    // Con varios items son promedios por unidad sin redondear: × cantidad da el total exacto.
    precioUnitario: una ? una.precioUnitario : subtotal / cantidad,
    costoUnitario: una ? una.costoUnitario : costo / cantidad,
    comisionUnitaria: una ? una.comisionUnitaria : comision / cantidad,
  };
}

/** Unidades por producto, para descontar el stock una sola vez aunque se repita en dos líneas. */
export function unidadesPorProducto(lineas: LineaVenta[]): Map<string, { nombre: string; cantidad: number }> {
  const out = new Map<string, { nombre: string; cantidad: number }>();
  for (const l of lineas) {
    if (!l.productoId) continue;
    const prev = out.get(l.productoId);
    out.set(l.productoId, { nombre: l.productoNombre, cantidad: (prev?.cantidad ?? 0) + l.cantidad });
  }
  return out;
}
