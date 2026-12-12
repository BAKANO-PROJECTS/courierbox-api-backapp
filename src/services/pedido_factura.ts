interface Paquete {
  wr?: string;
  sh?: string;
  trackingOriginal?: string;
  contenido?: string;
  pesoLb?: number;
  piezas?: { tracking?: string }[];
}

export function pedidoFactura(p: Paquete) {
  const piezas = p.piezas?.map(x => x.tracking?.trim()).filter(Boolean) ?? [];
  const tracking = piezas.length ? [...new Set(piezas)].join(", ") : p.trackingOriginal?.trim() || "";
  const referencia = p.wr?.trim() || p.sh?.trim() || "";
  return { referencia, tracking, descripcion: p.contenido, pesoLb: p.pesoLb };
}

// Contífico permite 1000 caracteres. Primero los códigos completos y luego el detalle.
export function descripcionPedido(paquetes: Paquete[], detalles: string[]) {
  const codigos = [...new Set(paquetes.map(p => pedidoFactura(p).tracking).filter(Boolean))];
  const lineas: string[] = [];
  if (codigos.length) {
    let texto = "Tracking: ";
    for (const codigo of codigos) {
      if (texto.length + codigo.length > 950) {
        texto += "… ver detalle en el correo";
        break;
      }
      texto += codigo + " · ";
    }
    lineas.push(texto.replace(/ · $/, ""));
  }
  return [...lineas, ...detalles].join("\n");
}
