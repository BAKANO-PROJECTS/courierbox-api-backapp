import * as XLSX from "xlsx";

// En el manifiesto TMA el segundo campo del destinatario identifica la agencia.
const equivalencias: Record<string, string> = {
  NOTE: "MASTER",
  "SHIPPER | NAME": "BOX ID",
  "SHIPPER CITY": "ORIGEN",
  "CONSIGNEE NAME": "CLIENTE",
  "CONSIGNEE LAST NAME": "AGENCIA",
  "CONSIGNE ADDRESS": "DIRECCION",
  "CONSIGNEE ADDRESS": "DIRECCION",
  "CONSIGNEE CITY": "CIUDAD",
  "CONSIGNEE COUNTRY": "PAIS",
  "PACKAGE TRACKING": "TRACKING",
  "PACKAGE DESCRIPTION": "DESCRIPCION",
  "PACKAGE WEIGHT": "PESO",
};

export function adaptarTma(buffer: Buffer): Buffer {
  const book = XLSX.read(buffer, { type: "buffer" });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) return buffer;
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: false });
  for (const row of rows) {
    const headers = row.map(value => String(value ?? "").trim().toUpperCase().replace(/\s+/g, " "));
    if (!["SHIPPER | NAME", "CONSIGNEE NAME", "PACKAGE TRACKING"].every(key => headers.includes(key))) continue;
    headers.forEach((key, i) => {
      if (Object.prototype.hasOwnProperty.call(equivalencias, key)) row[i] = equivalencias[key];
    });
    const out = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(out, XLSX.utils.aoa_to_sheet(rows), "Carga");
    return XLSX.write(out, { type: "buffer", bookType: "xlsx" });
  }
  return buffer;
}
