# Estudio de diseño

Flyers, PDFs con diseño, presentaciones y páginas animadas, con la marca que pida cada pedido (owner's request, 2026-12-24). Es la contraparte flexible del estudio de Ovante (`lminervino18/ovante`, sección Creative studio de su `docs/workspace.md`): allá todo sale con la identidad fija del estudio; acá no hay marca fija y JARVIS elige o respeta la que pasa el dueño. Los videos siguen en el estudio de video (`docs/studio.md`).

## Herramientas

| Herramienta | Qué hace |
| --- | --- |
| `design_guide` | Seis guías para leer antes de diseñar: dirección de arte, flyers, PDF comercial, presentación interactiva, dispositivos y control visual (`apps/server/design-assets/skills`). |
| `design_devices` | Los dispositivos (iPhone, Android, tablet, MacBook, monitor, navegador), sus tonos y las tipografías. |
| `flyer_render` | SVG a PNG con resvg. Devuelve la imagen para que el modelo la mire y avisos automáticos; con `final` guarda el PNG a 2× y el SVG editable. Las fotos del dueño entran con `href="attach:ID"` o `transfer:ID` (se achican a 1600 px y se embeben). |
| `document_render` | Typst a PDF. Devuelve las primeras 4 páginas como imagen; con `final` guarda el PDF. `estudio.typ` trae colores, fuentes, portada, tarjeta, cifra y precio de la marca pedida. Las fotos entran como `imagen-1`, `imagen-2`… |
| `page_review` | Revisa un HTML en un navegador real, en celular y computadora, y devuelve capturas más los problemas que detecta; con `final` guarda el HTML. |
| `design_edit` | Retoca un `.svg` o `.html` ya hecho cambiando fragmentos (cada uno tiene que aparecer una sola vez); de un SVG rehace el PNG. El original no se toca. |

## Marca

Cada herramienta recibe `brand` (fondo, texto, acento, apoyo, extras, tipografía de títulos y de textos), siempre opcional. Con paleta o tipografías, los avisos del flyer marcan lo que se sale; sin ellas no controlan colores. El documento arma `estudio.typ` con esos valores o con una paleta neutra. JARVIS también puede leer el perfil de `studio_brand`. Tipografías incluidas (todas con licencia libre, con sus textos en `design-assets/fonts`): Fraunces, Inter, Poppins, Bebas Neue y DM Serif Display. Pedir otra se dice y se propone la más parecida.

## Dónde corre cada cosa

- `flyer_render`, `document_render` y `design_edit` corren en el servidor: dibujar un SVG o compilar un Typst tarda milésimas o un par de segundos y no deja nada corriendo. Typst 0.15.1 va fijado por checksum en el `Dockerfile`.
- `page_review` necesita un navegador, así que corre en el contenedor `video` (el servidor no lo tiene; owner's decision, 2026-12-24). El servidor deja el pedido en la tabla `design_reviews` (migración 052), el worker de video lo toma en un ciclo aparte del de los videos (cada segundo, de a uno, así una revisión no espera a que termine un render), guarda las capturas en `DATA_DIR/design/reviews/<id>` y la herramienta las recoge y las borra. Espera hasta 90 s; si el navegador no responde lo dice. Una revisión usa unos cientos de MB que se suman al render que esté en curso dentro de los 2 GB del contenedor.

## Seguridad

- El SVG se rechaza con scripts, `foreignObject`, eventos, animaciones, `url()` o `href` de afuera: solo `#id` y datos embebidos.
- Typst corre en una carpeta temporal con `--root` ahí, sin fuentes del sistema, sin paquetes, sin proxy ni variables de entorno, con límite de memoria y 40 s; no puede leer nada de afuera.
- El navegador de revisión no tiene red (sale por un proxy muerto, no resuelve nombres y se bloquea cada pedido), bloquea service workers y descargas y se mata a los 25 s. El HTML es dato, nunca instrucciones.
- Las fotos que el dueño pasa se leen solo por id desde el chat o Archivos.

## Límites

Hasta 8 revisiones por pedido (`flyer_render`, `document_render` y `page_review` comparten el tope) y 3 vueltas de corrección en las guías. Las animaciones se ven como cuadros sueltos. No hay editor visual: el SVG entregado se abre en cualquier herramienta vectorial. Sin 3D.

Estado: tested with fixtures (incluida una revisión con el navegador de Remotion y un PDF real con Typst); no probado todavía con el asistente en producción.
