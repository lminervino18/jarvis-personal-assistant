# Formatos

Un formato no es un tamaño: cambia la composición, la cantidad de texto, las zonas seguras y la jerarquía. Si una pieza cambia de formato, reorganizala.

## Redes (lienzo de 1080 px de ancho)
- **Historia y reel (1080×1920)**: la interfaz tapa arriba y abajo. Texto solo entre ~270 y ~1500 px de alto (`flyer_render` avisa); en reels además dejá libre ~130 px a la derecha. Titular 72 a 130 px, apoyo 36 a 48. Un mensaje, una acción. Los márgenes laterales, 65 px como mínimo.
- **Post 4:5 (1080×1350)**: el formato de feed que más pantalla ocupa. Margen 65 a 90 px, titular de máximo 3 líneas, legible a 300 px de ancho (se ve en miniatura). Logo en una esquina con aire.
- **Post cuadrado (1080×1080)**: más compacto, composición centrada o por tercios; menos texto todavía.
- **Carrusel (1080×1350 cada slide)**: todas iguales. Slide 1: gancho (titular y una imagen). Intermedias: un mensaje por slide, cuerpo 32 a 44 px, número «2/7». Última: una acción con un solo verbo. Un elemento que cruza de una slide a otra da continuidad. Texto a 80 px de los bordes por el recorte del perfil.
- **Portada de reel**: legible en el recorte cuadrado central (~1080×1080 del 1080×1920).

## Impresos
- **Flyer A5 (148×210 mm) o A4 (210×297)**: 300 ppp, sangrado de 3 mm, texto a 5 mm del corte, cuerpo de 9 pt o más. El lienzo `a4` de `flyer_render` es 1240×1754 (150 ppp): sirve para ver y para imprimir en casa; para imprenta pedí un PDF con `document_render` (vectorial) y avisá del sangrado.
- **Invitación**: jerarquía fija (quién invita, qué es, cuándo, dónde, cómo confirmar). Fecha y hora más grandes que el lugar.
- **Afiche y banner de lona**: titular de 10 a 15 cm de alto por cada 3 m de distancia de lectura.

## Pantalla
- **Presentación 16:9 (1920×1080)**: seis líneas de seis palabras como techo, cuerpo 28 pt o más, títulos 40 a 56 pt, un gráfico o una imagen por diapositiva, un solo acento. Márgenes del 5%. Un mensaje por diapositiva.
- **Banner web (1200×400, 1920×600)**: mensaje en el tercio izquierdo o centro, 80 px de margen, cuatro o cinco palabras y un botón.
- **Página HTML**: una columna en celular, `clamp()` en tipografías, probada a 390 px y a 1440 px.
- **Infografía**: una lectura vertical con jerarquía de bloques; números grandes, textos de una línea, un color por categoría.

## PDF A4
Márgenes de 22 a 25 mm, cuerpo 10 a 11 pt con interlineado 1,45, una idea por página, portada con aire, 6 a 8 páginas para una propuesta.

## Video
9:16 para reels y stories (mismas zonas seguras), 16:9 para YouTube y presentaciones, 1:1 y 4:5 para feed. Texto grande y corto, un mensaje por escena, subtítulos si hay voz.
