# Dispositivos

`design_devices` lista los dispositivos y el tamaño de su pantalla. En un SVG o un HTML escribís:

`<device tipo="iphone" x="560" y="300" ancho="360" tono="negro" giro="0" sombra="si" barra="si"> …contenido de la pantalla… </device>`

- `tipo`: iphone, android, tablet, macbook, monitor, navegador. `ancho` es el ancho final del dispositivo en el lienzo; el alto sale de su proporción real.
- `tono`: negro, grafito, plata, blanco, o un color propio en hexadecimal (por ejemplo `tono="#3A7D6B"`, con el borde y los detalles calculados solos).
- `giro` en grados. `sombra="no"` y `barra="no"` (hora y batería) apagan esos detalles. En `navegador`, `direccion="mi-sitio.com"` pone la dirección de la barra.
- El contenido se dibuja en las unidades propias de la pantalla (iPhone 390×844, Android 412×915, tablet 820×1180, MacBook 1440×900, monitor 1600×900, navegador 1280×760). Se recorta a la pantalla redondeada, así que dibujá a sangre.
- Sin contenido muestra una pantalla gris clara vacía: nunca la entregues así.

## Qué mostrar
- La interfaz real si existe (una captura embebida con `<image href="attach:ID">`); si no, una pantalla armada con formas y texto con datos ficticios y plausibles, claramente de ejemplo. No inventes funciones que el producto no tiene.
- Una pantalla muestra un solo momento: la lista de productos, el pedido confirmado, el calendario, el panel. Texto de interfaz de 15 a 18 unidades como mínimo.

## Composición
- Un dispositivo solo, grande y recortado por el borde; o dos de distinta escala con el celular adelante y la computadora detrás.
- Empezá siempre por 2D (estos `<device>`). Perspectiva y 3D solo si el 2D no logra lo mismo.
- Si dos dispositivos se superponen, dejá `sombra="si"` solo en el de adelante.

## Reutilizar
El mismo bloque `<device>` sirve en un flyer (`flyer_render`) y en una página HTML (`page_review`). Para un video con la aplicación funcionando dentro de un celular, `studio_create`. Los tonos y colores de los dispositivos acompañan la paleta de la pieza.
