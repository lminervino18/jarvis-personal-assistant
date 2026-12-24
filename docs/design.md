# Estudio de diseño

Flyers, PDFs con diseño, presentaciones y páginas animadas, con la marca que pida cada pedido (owner's request, 2026-12-24). Desde el mismo día JARVIS trabaja como director de arte global (owner's request, 2026-12-24): decide solo la dirección visual de cada pedido, con una biblioteca de estilos, tipografías e identidades guardadas, descritas más abajo. Es la contraparte flexible del estudio de Ovante (`lminervino18/ovante`, sección Creative studio de su `docs/workspace.md`): allá todo sale con la identidad fija del estudio; acá no hay marca fija y JARVIS elige o respeta la que pasa el dueño. Los videos siguen en el estudio de video (`docs/studio.md`).

## Herramientas

| Herramienta | Qué hace |
| --- | --- |
| `design_guide` | Trece guías para leer antes de diseñar (`apps/server/design-assets/skills`): `creative-direction` (el proceso, siempre primero), `color`, `tipografia`, `formatos`, `anti-generico`, `referencias`, `identidades`, `motion`, `flyers`, `pdf-comercial`, `presentacion-interactiva`, `dispositivos` y `control-visual`. |
| `design_style` | Los 24 estilos combinables (`design-assets/styles.json`): cuándo usar cada uno, pares tipográficos, paletas, composición, jerarquía, espaciado, recursos, imágenes, íconos, texturas, movimiento, errores y con qué se mezcla. Son punto de partida, no plantillas. |
| `design_fonts` | La biblioteca de 51 familias (`design-assets/fonts/catalog.json`): categoría, usos, pares, qué evitar, pesos y licencia; con `text` comprueba que una familia escribe el texto. |
| `design_identity` | Identidades visuales independientes (marca, persona, cliente, proyecto o gustos generales) en la tabla `design_identities` (migración 053). Ovante viene cargada y es solo para piezas de Ovante. Solo se guarda cuando el dueño lo pide o lo aprueba. |
| `design_reference` | Mide una imagen de referencia: paleta con proporciones y roles, brillo, contraste, saturación y temperatura. Lo demás lo mira el modelo; nunca se afirma una tipografía exacta. |
| `design_devices` | Los dispositivos (iPhone, Android, tablet, MacBook, monitor, navegador), sus tonos y las tipografías. |
| `flyer_render` | SVG a PNG con resvg. Devuelve la imagen para que el modelo la mire y avisos automáticos; con `final` guarda el PNG a 2× y el SVG editable. Las fotos del dueño entran con `href="attach:ID"` o `transfer:ID` (se achican a 1600 px y se embeben). |
| `document_render` | Typst a PDF. Devuelve las primeras 4 páginas como imagen; con `final` guarda el PDF. `estudio.typ` trae colores, fuentes, portada, tarjeta, cifra y precio de la marca pedida. Las fotos entran como `imagen-1`, `imagen-2`… |
| `page_review` | Revisa un HTML en un navegador real, en celular y computadora, y devuelve capturas más los problemas que detecta; con `final` guarda el HTML. |
| `design_edit` | Retoca un `.svg` o `.html` ya hecho cambiando fragmentos (cada uno tiene que aparecer una sola vez); de un SVG rehace el PNG. El original no se toca. |

## Marca e identidades

Cada herramienta recibe `brand` (fondo, texto, acento, apoyo, extras, tipografía de títulos y de textos), siempre opcional. Con paleta o tipografías, los avisos del flyer marcan lo que se sale; sin ellas no controlan colores. El documento arma `estudio.typ` con esos valores o con una paleta neutra. Si no hay marca, el modelo inventa una dirección coherente con el pedido; si la hay (nombrada, pasada o guardada con `design_identity`), se respeta entera y no se mezcla con la de otro proyecto.

## Tipografías

51 familias libres de Google Fonts (OFL, con su texto en `design-assets/fonts/licenses`), en archivos estáticos subconjuntados a latín, latín-1 y latín extendido A, con los signos del español. Una prueba comprueba que todas escriben acentos, ñ, ¿ ¡ « » — … y que resvg dibuja cada una con sus letras y no con otra. Se usan igual en:

- flyers (resvg, fuentes cargadas por archivo) y PDFs (Typst, `--font-path`);
- páginas y presentaciones: `<fuentes usar="Sora:400,800;Newsreader:400i"/>` se reemplaza por `@font-face` con los archivos embebidos, y la revisión avisa si una familia usada no cargó;
- videos de Remotion: `packages/video/src/studio/font-library.ts` se genera con `infra/scripts/generate-video-fonts.mjs` desde el catálogo (una prueba lo mantiene al día) y cada escena carga solo las familias de su estilo. `StudioFont` en contratos tiene los mismos nombres que el catálogo.

Para agregar una: sumar los archivos y su entrada en `catalog.json`, correr el generador y la lista de `StudioFont`.

## Avisos automáticos del flyer

Texto que sale del lienzo o queda a menos del 4% del borde (se mide con resvg), letras que la tipografía no tiene, familias desconocidas o más de tres, más de seis tamaños, texto menor al 1,8% del ancho, contraste WCAG medido contra la pieza dibujada sin texto y zonas que tapa la interfaz de historias y reels (13% arriba, 22% abajo).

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

Estado: tested with fixtures (revisiones con el navegador de Remotion, PDFs reales con Typst, cuadros reales de Remotion con tipografías nuevas y piezas de muestra de contextos distintos); no probado todavía con el asistente en producción. El render completo de un video con audio no se corrió fuera de producción.
