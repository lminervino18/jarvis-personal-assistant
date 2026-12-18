# Facturas E con ARCA

JARVIS prepara, muestra y emite Facturas E (exportación de servicios, comprobante 19, servicio WSFEX de ARCA) para los clientes del exterior del dueño, sobre todo Socio Virtual. También consulta facturas ya autorizadas y arma su PDF.

Estado: **integración preparada, no verificada contra ARCA**. Está *implementada* y *probada con fixtures* (mocks, sin ninguna llamada a ARCA). Queda *pendiente de que el dueño conecte* las credenciales de homologación; hasta que una factura de prueba salga autorizada en homologación, nada de esto está validado con el servicio real.

## Cómo funciona

1. **Datos.** El dueño pide la factura en el chat. `arca_invoice_prepare` arma un borrador (`invoice_drafts`, migración 048). Toma de la última factura autorizada a ese cliente sus datos, el concepto, la moneda, la forma de pago y el idioma. Nunca toma el importe, el período ni las fechas. Si falta algo, devuelve la lista y JARVIS pregunta solo eso.
2. **Vista previa.** Con el borrador completo:
   - trae de ARCA la cotización del día hábil anterior (`FEXGetPARAM_Ctz`);
   - resuelve el país por nombre en la tabla de ARCA;
   - valida todo con `preview()` del SDK, sin red;
   - calcula un hash de los datos exactos que llegarían a ARCA, más el entorno y la CUIT.

   La tarjeta muestra cada campo y el botón «Emitir factura».
3. **OK del dueño.** Se emite solo de dos maneras, y las dos llaman al mismo `InvoiceService.issue(draftId, hash)`:
   - el botón de la tarjeta, que manda `invoice.issue` por el WebSocket sin pasar por el modelo;
   - `arca_invoice_issue`, solo en un turno que escribió el dueño.

   Si los datos cambiaron después de la vista previa, el hash ya no coincide y se niega con «Los datos cambiaron: revisá la nueva vista previa».
4. **Emisión única.** `issue()` del SDK recibe el id del borrador como `idempotencyKey`. El SDK reserva el número y el `Id` de WSFEX en `arca_store` antes de enviar. Además, un lock por punto de venta (lease en `arca_locks`) deja un solo envío a la vez. Por eso un doble toque emite una sola factura y el segundo toque recibe la misma.
5. **Resultado incierto.** Ante un timeout o un corte, el borrador queda «sin resultado confirmado» y no se reintenta solo. El próximo toque o pedido del dueño primero llama a `recover()`, que consulta a ARCA. Solo si ARCA confirma que el número sigue libre se vuelve a enviar, con la misma clave y el mismo `Id`. Un envío que se cortó por un reinicio queda en ese mismo estado al arrancar.
6. **Estados.** Cada estado se guarda: `draft`, `previewed`, `issuing`, `authorized`, `rejected`, `indeterminate` y `conflict`. Un rechazo o un conflicto muestran el texto de ARCA. Corregir uno de esos borradores crea uno nuevo, porque ARCA ya vio el anterior.
7. **Consulta y PDF.** `arca_invoice_get` busca por número, primero en la base y si no en ARCA (`FEXGetCMP`). `arca_invoice_last` usa `FEXGetLast_CMP`. El PDF sale de `GET /api/invoices/:id/pdf`, solo para el dueño. Lleva el CAE, su vencimiento y el QR oficial (`https://www.arca.gob.ar/fe/qr/?p=…` con `tipoCodAut: "E"`).

Código: `apps/server/src/arca/` (store, borradores, servicio, PDF, rutas), `apps/server/src/tools/arca-tools.ts` y `apps/web/src/cards/InvoiceCard.tsx`. El SDK es `facturas` 0.29.0 (LaPyme, Apache-2.0), fijado en esa versión exacta.

## Configuración del servidor

Van en `/etc/jarvis/jarvis.env`. Nunca en Git.

| Variable | Valor |
| --- | --- |
| `ARCA_ENVIRONMENT` | `test` (homologación, por defecto) o `production` |
| `ARCA_TAX_ID` | CUIT del dueño, 11 dígitos sin guiones |
| `ARCA_CERTIFICATE_FILE` | `/data/arca/arca.crt` |
| `ARCA_PRIVATE_KEY_FILE` | `/data/arca/arca.key` (PEM sin contraseña) |
| `ARCA_POINT_OF_SALE` | número del punto de venta de exportación por web services |
| `ARCA_ISSUER_NAME` | opcional: nombre o razón social impresa en el PDF |
| `ARCA_ISSUER_ADDRESS` | opcional: domicilio impreso en el PDF |

- Los archivos se leen una sola vez, al arrancar. Si falta algo, las herramientas contestan «La facturación con ARCA no está configurada. Falta: …» con los nombres de las variables. El log de arranque dice lo mismo, solo con nombres.
- El SDK corre con sus logs apagados. JARVIS nunca registra el certificado, la clave, los tickets ni el contenido de las facturas.
- `/data` es el volumen `jarvis-data`. Los archivos van con dueño `10001` (el usuario del contenedor), carpeta en modo `700` y archivos en modo `600`.
- Los backups de restic guardan solo las bases y `memory/`: el certificado y la clave no entran. Guardá el par en tu gestor de contraseñas; si lo perdés, generá uno nuevo en ARCA.

## Pasos manuales del dueño

### Homologación (pruebas, sin validez fiscal)

1. En tu máquina: `npx facturas@0.29.0 init --cuit <CUIT> --env test`. Genera la clave privada y el CSR y no escribe nada en ARCA.
2. Entrá a ARCA con clave fiscal de persona física y abrí «WSASS - Autogestión Certificados Homologación». Si no aparece, adherilo en Administrador de Relaciones → Adherir Servicio → ARCA → Servicios Interactivos → WSASS, y volvé a entrar.
3. En WSASS, «Nuevo Certificado»: un alias y el CSR entero. Copiá el certificado que aparece en pantalla y pegalo en el pedido de `init` (o en `npx facturas@0.29.0 cert`).
4. En WSASS, «Crear autorización a servicio»: el alias, tu CUIT y el servicio **wsfex - Factura Electrónica de exportación**.
5. Copiá el par al servidor:

   ```sh
   DATA=$(docker volume inspect jarvis_jarvis-data --format '{{ .Mountpoint }}')
   sudo install -d -m 700 -o 10001 -g 10001 "$DATA/arca"
   sudo install -m 600 -o 10001 -g 10001 arca-test.crt "$DATA/arca/arca.crt"
   sudo install -m 600 -o 10001 -g 10001 arca-test.key "$DATA/arca/arca.key"
   ```

   Borrá las copias locales cuando no las necesites.
6. Cargá las variables con `ARCA_ENVIRONMENT=test` y reiniciá el servidor (`docker compose up -d server`).
7. Pedile a JARVIS una factura de prueba. La tarjeta muestra el cartel «HOMOLOGACIÓN — no es una factura real». Si ARCA rechaza con 1510 o 1607, el punto de venta no es de exportación por web services.

### Producción

1. Clave fiscal **nivel 3**.
2. En tu máquina: `npx facturas@0.29.0 init --cuit <CUIT> --env production`. Genera la clave y el CSR.
3. «Administración de Certificados Digitales»: «Agregar alias» con el CSR y descargá el certificado. Si el servicio no está, habilitalo en Administrador de Relaciones → Nueva Relación → Servicios Interactivos.
4. Administrador de Relaciones → Nueva Relación → Servicio → Webservices → **Factura Electrónica de exportación (wsfex)**, con representante el alias del paso 3. Confirmá dos veces.
5. «Administración de Puntos de Venta y Domicilios» → nuevo punto de venta del sistema **«Comprobantes de Exportación – Web Services»**. Es distinto del de «Comprobantes en línea».
6. Copiá el par al servidor como en homologación. Usá otros archivos: el certificado de homologación no sirve en producción.
7. Cambiá `ARCA_ENVIRONMENT=production` y `ARCA_POINT_OF_SALE` al punto nuevo, y reiniciá el servidor.

## Límites

- **Historial.** WSFEX no lista facturas: solo responde por número y cuál es el último. El historial de JARVIS es lo que pasó por él más lo que se consultó por número.
- **Comprobantes en línea.** Las facturas hechas ahí viven en otro punto de venta. Probablemente no se puedan consultar por WSFEX (no verificado), así que la primera factura por JARVIS pide los datos del cliente a mano.
- **PDF.** ARCA no devuelve el PDF original. El de JARVIS es una representación generada con los datos autorizados, con el CAE y el QR oficial. No incluye condición frente al IVA, ingresos brutos ni inicio de actividades.
- **Cotización.** Se pide la del día hábil anterior, contando solo los fines de semana: un feriado puede hacer que ARCA rechace con 2053. En homologación ARCA devuelve una cotización de prueba, así que esa regla solo se verifica en producción.
- **Alcance.** Solo Factura E de servicios, con una línea (concepto y período). No emite notas de crédito ni de débito E: una factura autorizada no se corrige desde JARVIS.

## Pruebas

`apps/server/src/arca/arca.test.ts` usa el `preview()` real del SDK, que no tiene red, y respuestas armadas para todo lo que iría a ARCA. Cubre:

- campos faltantes y valores por defecto sin importe ni período;
- errores de validación;
- rechazo por hash distinto;
- doble toque con una sola emisión;
- timeout que se resuelve con `recover` sin reenviar;
- reenvío con la misma clave solo si el número sigue libre;
- conflicto y rechazo con el texto de ARCA;
- error previo al envío;
- borrador que sobrevive a un reinicio;
- consulta de una factura que trae ARCA;
- PDF con CAE, vencimiento y QR decodificado;
- ruta solo para el dueño;
- store con lock y lease vencida;
- configuración faltante;
- herramientas solo en turnos del dueño.

La tarjeta se prueba en `apps/web/src/cards/Cards.test.tsx`: vista previa, cartel de homologación, autorizada, rechazada y sin confirmar.

## Revertir

Las tablas nuevas (`arca_store`, `arca_locks`, `invoice_drafts`) solo se agregan. Una versión anterior del servidor las ignora. Sacar las variables `ARCA_*` apaga las herramientas sin tocar lo guardado. Una factura autorizada no se puede anular desde JARVIS ni con un rollback: hace falta una nota de crédito E en ARCA.
