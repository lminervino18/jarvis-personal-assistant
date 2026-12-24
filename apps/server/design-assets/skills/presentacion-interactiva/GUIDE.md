# Presentaciones y experiencias web

Se escriben vos mismo como un HTML autocontenido (sin recursos externos ni librerías de CDN: HTML + CSS + JavaScript propio), se miran con `page_review` y se entregan con `page_review` y `final: true`. El archivo queda en el chat y en Creaciones, y con `transfer_share_link` se comparte un link. Una app o un sitio real con servidor es otra cosa: `app_create`.

## Dos modalidades
- **Diapositivas** (`mode: slides` al revisar): cada `<section class="slide">` ocupa 100vw × 100vh; flechas del teclado, toque lateral y botones; una barra fina de progreso. Cambio de clase con transición de 500 ms o `scroll-snap`.
- **Experiencia vertical** (`mode: scroll`): secciones de pantalla completa con aparición progresiva (`IntersectionObserver` agrega una clase que anima `opacity` y `transform`). Un dispositivo `position: sticky` puede cambiar de pantalla según la sección.

## Reglas
- Identidad: variables CSS con los colores de la marca. Para tipografías de `design_fonts` poné al principio del `<head>` la etiqueta `<fuentes usar="Sora:400,800;Newsreader:400,400i"/>` (familia:pesos, la `i` marca la itálica): el servidor la cambia por las fuentes embebidas, así que la página se ve igual en cualquier lado. Declará siempre un `font-family` de respaldo (`Georgia, serif`, `system-ui`). `page_review` avisa si una tipografía no cargó.
- Fotos del dueño: no hay `attach:` en HTML; si hace falta una foto, pedila embebida como `data:` (poco frecuente) o dibujá la escena con SVG y CSS.
- Responsive de verdad: probalo a 390 px de ancho; `clamp()` para tipografías; una columna en el celular.
- Animar para explicar: aparecer en el orden en que se cuenta, mover la cámara para mostrar el detalle, nunca animar por animar. Respetá `prefers-reduced-motion`.
- Dispositivos: `<device tipo="iphone" …>` se expande a un `<svg>` en línea; dentro podés dibujar con SVG o con `<foreignObject>` + HTML.
- Interacciones simuladas (clic, escritura, notificación, pedido confirmado): una línea de tiempo con `setTimeout`, que se reinicia en bucle. Datos ficticios, claramente de ejemplo.
- Cuando existe la aplicación real, mostrá sus capturas; no inventes funciones.

## Revisión
`page_review` abre el HTML en un navegador de verdad, en celular y computadora, y avisa de scroll horizontal, texto cortado, imágenes rotas, texto minúsculo, errores de JavaScript y recursos de afuera. Mirá cada captura con la guía de control visual. Una presentación sin `mode: slides` solo mostraría la primera diapositiva.
