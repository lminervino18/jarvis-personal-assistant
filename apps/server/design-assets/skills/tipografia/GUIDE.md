# Tipografía

La biblioteca instalada está en `design_fonts` (51 familias libres, todas con acentos, eñes y signos del español). No uses una que no esté ahí: se vería con otra letra sin avisarte.

## Elegí por función
- **Titular**: lleva la personalidad. Sans geométrica o grotesca de peso alto (Bricolage, Sora, Outfit, Syne), condensada de impacto (Anton, Bebas Neue, Barlow Condensed, Oswald), serif editorial o didona (Playfair, Fraunces, Bodoni Moda, Instrument Serif), display especial (Unbounded, Abril Fatface, Alfa Slab One).
- **Cuerpo**: lleva la legibilidad. Inter, Manrope, DM Sans, Source Sans 3, Work Sans, Figtree, Lato, IBM Plex Sans; o una serif de texto (Newsreader, Lora, Libre Baskerville, EB Garamond) para lectura larga.
- **Datos y etiquetas**: una mono o una sans con cifras limpias (JetBrains Mono, Space Mono).
- **Acento manual**: Caveat, solo para palabras sueltas.

## Combinar
- Máximo dos familias por pieza (tres si una es mono de datos). Más variedad se logra con peso, tamaño y mayúsculas, no con otra familia.
- Contraste entre las dos: personalidad arriba y neutralidad abajo, o serif contra sans. Dos sans parecidas (Poppins con Montserrat, Outfit con DM Sans) se leen como un error.
- Pares probados: Playfair Display + Source Sans 3 (editorial); Cormorant Garamond + Montserrat (elegante); DM Serif Display + DM Sans (cálido); Fraunces + Inter; Instrument Serif + Instrument Sans (contemporáneo); Space Grotesk + IBM Plex Sans (tecnología); Barlow Condensed + Inter (deporte); Bebas Neue + Work Sans (cartel); Archivo Black + Archivo (comercial); Bricolage Grotesque + Figtree (juvenil); Syne + Manrope (artístico); Unbounded + Work Sans (música); Abril Fatface + Karla (festivo); Alfa Slab One + Karla (barrial y retro); Josefin Sans + Lora (vintage); Libre Baskerville + Lato (académico); Caveat + Nunito (informal). `design_fonts` con `family` da más pares.

## Números
- Escala: razón 1,25 a 1,5 entre niveles. En un lienzo de 1080 px: titular 90 a 150 px, subtítulo 40 a 60 px, cuerpo 28 a 38 px, pie 22 a 26 px. Nada de texto de más de 3 a 4 tamaños distintos.
- Interlineado: titulares 1,05 a 1,2; cuerpo 1,4 a 1,6. Medida de línea en texto corrido: 45 a 75 caracteres. En posts, titulares de 3 líneas de 15 a 30 caracteres.
- Tracking: mayúsculas +4 a +10%; titulares grandes en minúscula -1 a -3%; cuerpo 0.
- Sin justificar columnas angostas, sin mayúsculas en párrafos, sin cursiva falsa (solo las familias con itálica propia: Playfair, Cormorant, Newsreader, EB Garamond, Instrument Serif).
- Anchos aproximados por letra (para cortar líneas a mano en SVG): sans 0,52 a 0,58 × tamaño; serif 0,48 a 0,52; condensadas 0,38 a 0,42; mono 0,6; Unbounded 0,72.
- Verificá siempre los acentos y la «ñ» en lo que escribís: `flyer_render` avisa si la fuente no tiene un carácter.

## En cada herramienta
- SVG: `font-family="Sora" font-weight="800"`.
- Typst: pasá `brand.displayFont` y `brand.bodyFont` o escribí `#set text(font: "Sora")` directo.
- HTML: antes de `<style>` poné `<fuentes usar="Sora:400,800;Newsreader:400,400i"/>`; el servidor la reemplaza por las tipografías embebidas. Sin eso la página usa la letra del sistema.
- Video: pasá las familias por nombre en el pedido.
