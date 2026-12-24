# Flyers y piezas para redes

## Ciclo
1. Leé `creative-direction` y fijá la dirección: identidad guardada si la hay (`design_identity`), si no estilo, tipografías (`design_fonts`) y paleta elegidos por vos, y el formato (`formatos`).
2. Elegí formato: `post-4x5` (1080×1350, el de Instagram), `cuadrado` (1080×1080), `historia` (1080×1920), `a4` (1240×1754, para imprimir), `horizontal` (1920×1080) o `personalizado`.
3. Escribí el SVG con `viewBox` igual al lienzo (por ejemplo `0 0 1080 1350`), texto real con `<text>` (nunca curvas ni imágenes de texto) y `font-family` de las que hay.
4. Llamá `flyer_render` sin `final`, MIRÁ la imagen, corregí. Hasta 3 vueltas; con `final: true` guardás el PNG a doble resolución y el SVG editable.
5. Si piden cambios, no empieces de cero: `design_edit` con los fragmentos a cambiar, o editás el SVG anterior.

## Fotos del dueño
Una foto del chat va como `<image href="attach:ID" x y width height preserveAspectRatio="xMidYMid slice"/>` (el ID es su attachmentId). De Archivos o Creaciones, `href="transfer:ID"`. La herramienta las achica y las embebe. Para un recorte redondeado o con forma usá `<clipPath>` con su `<image clip-path="url(#id)">`. Si la foto es el fondo, poné encima una capa de color con opacidad para que el texto se lea.
Para sacarle el fondo a un producto o un logo antes, usá `png_edit`.

## Reglas de composición
- Márgenes de al menos 7 % del ancho (la herramienta avisa por debajo de 4 %). Todo texto adentro.
- Titular entre 8 % y 14 % del ancho en tamaño, interlineado 1.05 a 1.15, máximo 3 líneas. Cortá las líneas vos a mano (el SVG no ajusta solo): un `<text>` o un `<tspan x dy>` por línea.
- Texto de apoyo de 3 % a 3.5 % del ancho; nada menor a 2.2 % (se lee en el celular).
- Anchos de texto: serif ocupa más o menos 0.5 × tamaño por letra; sans 0.55 ×; Bebas Neue 0.4 ×. Estimá antes de dibujar para no cortar en el borde.
- Contraste fuerte entre texto y fondo; si el fondo es una foto, una capa de color detrás del texto.
- Dispositivos: `<device tipo="iphone" …>` (ver `design_devices`).
- Formas simples: rectángulos con `rx`, círculos, líneas finas. Sin filtros salvo la sombra de los dispositivos.

## Estructuras que funcionan
- **Titular gigante**: dos o tres líneas arriba, imagen o dispositivo abajo, dato de contacto en una esquina.
- **Foto a sangre**: la foto ocupa todo, un panel de color con el titular, una línea de apoyo y el dato de contacto.
- **Cifra**: un número enorme con una frase corta al lado.
- **Editorial**: columna de texto, fila fina de datos, logo chico.
- **Producto**: dos dispositivos con distinta escala y un titular corto.

## Errores comunes
Texto pegado al borde, apoyo largo como un párrafo, tres tamaños de título parecidos, colores o tipografías que no son las de la marca, logo deformado, dispositivo con pantalla vacía, `href` externos (no se permiten: solo `attach:`, `transfer:` o `data:image/…;base64`).
