import { describe, expect, it } from "vitest";
import { calcularRol, mesesEntre, obligacionesDelMes } from "./pagos_gerencia.service";

const base = { valor: 100, diaPago: 5, letras: null, meses: [] as any[] };

describe("obligacionesDelMes", () => {
  it("fija sale todos los meses desde que empieza; eventual solo su mes", () => {
    const docs = [
      { ...base, obligacion: "fija", mesInicio: "2026-10" },
      { ...base, obligacion: "eventual", mesInicio: "2026-10" },
    ] as any[];
    expect(obligacionesDelMes(docs, "2026-09")).toHaveLength(0);
    expect(obligacionesDelMes(docs, "2026-10")).toHaveLength(2);
    expect(obligacionesDelMes(docs, "2027-03").map((o) => o.obligacion)).toEqual(["fija"]);
  });

  it("diferida cuenta la letra y se acaba al terminar las letras", () => {
    const docs = [{ ...base, obligacion: "diferida", letras: 3, mesInicio: "2026-11", meses: [{ mes: "2026-11", pagado: true, valor: null }] }] as any[];
    const [dic] = obligacionesDelMes(docs, "2026-12");
    expect(dic.letra).toBe(2);
    expect(dic.letrasPagadas).toBe(1);
    expect(obligacionesDelMes(docs, "2027-01")[0].letra).toBe(3);
    expect(obligacionesDelMes(docs, "2027-02")).toHaveLength(0);
  });

  it("el valor del mes pisa al base", () => {
    const docs = [{ ...base, obligacion: "variable", mesInicio: "2026-01", meses: [{ mes: "2026-05", pagado: true, valor: 80.5 }] }] as any[];
    expect(obligacionesDelMes(docs, "2026-05")[0]).toMatchObject({ valorMes: 80.5, pagado: true });
    expect(obligacionesDelMes(docs, "2026-06")[0]).toMatchObject({ valorMes: 100, pagado: false });
  });

  it("los abonos dejan el saldo pendiente; pagado deja saldo 0", () => {
    const abonos = [{ monto: 30, fecha: "2026-12-01", nota: "" }, { monto: 20.5, fecha: "2026-12-02", nota: "" }];
    const docs = [{ ...base, obligacion: "fija", mesInicio: "2026-01", meses: [{ mes: "2026-12", pagado: false, valor: null, abonos }] }] as any[];
    expect(obligacionesDelMes(docs, "2026-12")[0]).toMatchObject({ abonado: 50.5, saldo: 49.5, pagado: false });
    docs[0].meses[0].pagado = true;
    expect(obligacionesDelMes(docs, "2026-12")[0].saldo).toBe(0);
    expect(obligacionesDelMes(docs, "2027-01")[0]).toMatchObject({ abonado: 0, saldo: 100 });
  });

  it("mesesEntre cruza años", () => expect(mesesEntre("2026-11", "2027-02")).toBe(3));
});

describe("calcularRol", () => {
  it("ingresos - egresos", () => {
    const e = (valor: number) => ({ valor, detalle: "" });
    expect(
      calcularRol({ base: 460, ventas: [{ comision: 10.1 }, { comision: 0.2 }], gestiones: [{ comision: 5 }], prestamos: e(50), adelantos: e(20), multas: e(0), descuentos: e(5.3) })
    ).toEqual({ totalVentas: 10.3, totalGestiones: 5, totalIngresos: 475.3, totalEgresos: 75.3, aPagar: 400 });
  });
});
