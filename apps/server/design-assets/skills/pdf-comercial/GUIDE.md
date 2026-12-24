# PDF comerciales

Motor: Typst (texto seleccionable, tipografías incrustadas). `document_render` compila, te devuelve las primeras 4 páginas como imagen para revisar y, con `final: true`, guarda el PDF. Para un PDF simple de texto y tablas sin diseño alcanza `pdf_create`.

## Biblioteca `estudio.typ`
Siempre arrancá con:
```
#import "estudio.typ": *
#show: estudio.with(pie: [Nombre · Propuesta para …])
```
Trae los colores de la marca pedida (`fondo`, `tinta`, `acento`, `apoyo`), las fuentes (`titulos`, `textos`) y: `kicker("texto")`, `portada(titulo, subtitulo:, para:, fecha:)`, `tarjeta(titulo, cuerpo)`, `cifra(valor, etiqueta)`, `precio(concepto, monto, detalle:)`. Los encabezados `= …` y `== …` salen en la tipografía de títulos. Sin `brand`, usa una paleta neutra (blanco, tinta oscura, azul): pasá `brand` para cualquier cosa con identidad.

## Fotos
`attachmentIds` y `transferIds` entran al documento como `imagen-1.png` o `imagen-1.jpg` (en ese orden; la herramienta te dice los nombres). Se usan con `#image("imagen-1.jpg", width: 100%)`. Para un logo, igual.

## Estructura de una propuesta (6 a 8 páginas, no más)
1. Portada.
2. Lo que entendimos (con las palabras del cliente, 4 a 6 líneas).
3. Qué proponemos: 3 a 5 tarjetas.
4. Cómo se ve: imágenes o dispositivos.
5. Plazos: una línea de tiempo simple.
6. Inversión: filas `precio(...)` y un total; condiciones de pago en una línea.
7. Próximo paso: un dato de contacto y una acción.

Un menú, un catálogo o un informe siguen la misma idea: portada, una idea por página, mucho margen.

## Estilo
- Cuerpo de 10 pt, títulos de sección de 26 pt. Una idea por página.
- Nada de tablas de relleno ni viñetas de seis niveles: frases cortas y tarjetas.
- Cifras con `cifra` cuando ayudan; no más de tres por página.
- Para mostrar un producto dibujalo con un SVG: `#image(bytes("<svg …>…</svg>"), format: "svg", width: 100%)`.
- No importes paquetes (`@preview`): no hay red.

## Antes de entregar
Revisá portada, saltos de página (títulos huérfanos, tarjetas cortadas), alineación de montos, ortografía y que las cifras coincidan con lo acordado. La cantidad de páginas que informa la herramienta debe ser la esperada.
