# Paridad con Tracking Premium (TP)

Objetivo (audio de Oscar, 2026-12-08): dejar CourierBox 1-1 con TP en **ingreso de carga, facturación, conciliación de pagos e impresión de etiquetas** para dar de baja TP.
Relevado en vivo en `courierboxlog.multitrack.trackingpremium.us` el 2026-12-08.

## Navegación de TP (sidebar)
Home · Marketplace · Paquetes · Warehouses · Loadunits · Consolidado · Casilleros · Inventarios · Pickups · Lista de Entregas · **Facturación** · **Pagos** · Gráficos/Reportes · Marketing · Contabilidad (proveedores, gastos) · Recursos de ayuda.
Header: buscador global, calculadora, buzón de mensajes, reloj de sesión, menú de usuario.
Home: tarjetas grandes con ícono → Paquetes, Warehouses, Pickups, Pagos, Facturas, Alertas, Reempaques, Consolidados, Dashboard, Búsquedas, Casilleros.

## 1. Ingreso de carga = "Crear Warehouse" (`/whrec/0/new`)
- **Shipper*** y **Destinatario***: buscador (mín. 2 caracteres) + botón buscar + botón crear cliente nuevo (modal: Persona/Empresa/Agencia, Primer nombre*, Apellido, Email, Documento de identidad*, Address*, Auxiliar 1/2). Check "Notificación Email" en cada uno. Opción "Usar destinatarios de Courier Box", direcciones del remitente.
- Tabs: **Básicos** | Documentos | Firma Declaraciones.
- Básicos: Agencia*, Instrucciones* (Ninguna/Aéreo/Marítimo/Terrestre), Tipo* (Ninguno/Refrigerado/Express), Nota, Imagen (jpg/png), Agente (lista de asesores), Auxiliar, Agencia destino, COD, Campo auxiliar, Persona que firma* + firma digital.
- **Paquetes**: tabla por pieza → Fecha*, Carrier, Tracking, Descripción, Valor, L*, W*, H*, Wt*, Pcs*, Vol*. Peso global / Volumen global, unidad de peso y volumen. Paquetes predeterminados (plantillas con medidas). Escáner con pistola o con cámara para el tracking. Toggle Reempacable.
- Check **Facturar** (factura al guardar): Tarifa global, tipo de producto, impuesto, arancel, seguro, servicios adicionales (precio, cantidad, costo, ganancia), otros cargos, descuento. Resumen: Volumen (CF), Peso (Lb), PVol, Piezas.
- **Agregar Gastos**: proveedor*, categoría*, descripción*, monto*.
- Notificación WhatsApp. Acciones: Cancelar · **Guardar y Nuevo** · Save.

### Listado de warehouses (`/whrec/index`)
Filtros: búsqueda (número/shipper/destinatario), tipo de búsqueda, desde/hasta, tipo de envío, finalizado, estatus de anulación, reempacados, consolidado, país/estado destino, agencia, agente, username. Acciones: reempacar, consolidar, reportes, acciones en lote, "solo no procesados", limpiar filtros.
Columnas: Número (+ botones: facturar/editar/anular/etiqueta), Ubicación, Shipper, Destinatario, Destino (bandera + ciudad), Fecha, Piezas, Volumen, Peso, Factura.

## 2. Etiqueta (`/format/{id}/COURIERBOX/WHrec/printlabel`) — PDF 4×6
Logo + "WAREHOUSE" + nombre destinatario + tipo de envío · CONSIGNEE (nombre, ciudad) · WAREHOUSE nº grande + **código de barras** + FECHA · DESTINO (ciudad) · PESO · TRACKING · ITEM (`{wh}XP1`) · DESCRIPCIÓN · pie: Instagram `courierbox_ec` y WA +13478248937.

## 3. Facturación
Menú: Listar facturas · **Crear factura** · Warehouses con factura · **Warehouses sin factura** · Facturas anuladas · Logs de facturación.
Crear factura (`/bill/thenew`): cliente (buscar/crear), enviar email, notificación WhatsApp, fechas creación/vencimiento, elementos (Item, Descripción, Tarifa, Precio, A cobrar, Total), botones **Incluir servicio / Incluir warehouses / Incluir guías / Incluir item**, tarifa global, aproximación por volumen/peso, SubTotal, Impuesto %, Monto a facturar (+ exchange rate), agencia, resumen (#WH, #guías, piezas, volumen, peso, PVol, peso tarifado), **pagos** dentro de la factura (fecha, verificado, tipo, monto, moneda, cuenta, nota).
Ver factura: número `INVOICE#####` + monto + estado (PENDIENTE), fechas, agencia, impuestos, total, nº de pagos, pagado, pendiente, cliente, dirección, procesado por; opciones, PDF, enviar email; elementos facturados (WH agrupador + línea `WH P1`: tarifa "Courier Express | Aéreo", precio por lb, cantidad en Lb, total).

## 4. Pagos / conciliación
Menú: Nuevo pago (multipago) · Pagos verificados · Pagos devueltos · **Pagos por verificar** · Pagos anulados.
Pagos por verificar: filtros (búsqueda número/factura/cliente/currency, cuenta, username, desde/hasta, agencia, agente, tipo de pago), acciones en lote, reportes. Columnas: Procesar (`PAYMENT-…` + verificar, imprimir, anular, devolver, email), Factura, Cliente, Items (WH), Fecha, Tipo de pago, Monto, Currency, Tasa, Cuenta, Agencia, Última actividad, Agente, Nota, Creado por, Consolidado. Pie: nº de pagos por verificar y monto total.
