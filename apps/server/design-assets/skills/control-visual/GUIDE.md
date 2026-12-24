# Control visual

Nada se entrega porque «se generó el archivo». Se entrega cuando lo miraste.

## Ciclo
1. Renderizá (`flyer_render`, `document_render` o `page_review`, sin `final`). Recibís la imagen y los avisos automáticos.
2. Mirá la imagen con la lista de abajo y escribí los problemas concretos.
3. Corregí solo eso y volvé a renderizar. Máximo 3 vueltas de corrección por pieza; las herramientas cortan en 8 revisiones por pedido.
4. Entregá con `final: true` y contá en una línea qué revisaste. Si quedó algo sin resolver, decilo.

## Lista de mirada
- Alineaciones y márgenes parejos; nada pegado al borde.
- Jerarquía: se entiende en 2 segundos qué dice la pieza.
- Legibilidad en el celular: texto chico mayor al 2.2 % del ancho; contraste suficiente.
- Superposiciones involuntarias, texto cortado, líneas que se pisan.
- Fotos o dispositivos deformados; pantallas vacías.
- Tipografías y colores: los de la marca pedida, o una elección coherente si no hay marca. Que la letra sea de verdad la que elegiste y no una genérica.
- Señales de estética genérica de IA (guía `anti-generico`): degradés violetas, tarjetas iguales, íconos de relleno, cifras inventadas.
- Fidelidad a la identidad: logo sin deformar y con margen.
- En PDF: portada, saltos de página, títulos huérfanos, tarjetas cortadas, cantidad de páginas.
- Datos: cifras, nombres, fechas y precios coinciden con el pedido.

## Avisos automáticos
`flyer_render` avisa de: viewBox con otra proporción, contenido fuera del lienzo, falta de texto real, texto demasiado chico, texto a menos del 4 % del borde, texto en la zona que tapa la interfaz de historias y reels, poco contraste entre la letra y el fondo (medido sobre el fondo dibujado), más de 3 tipografías o más de 6 tamaños, tipografías que no existen, caracteres que la tipografía no tiene (acentos, ñ) y, si pasaste `brand`, colores y tipografías fuera de la marca. Un aviso no es una orden, pero hay que decidirlo a conciencia.

## Páginas y presentaciones
`page_review` devuelve capturas de la primera pantalla y de cada diapositiva o tramo de scroll, en celular y computadora, más los problemas que detectó solo. Mirá cada captura con la misma lista.

## Segunda mirada
En una pieza importante (para un cliente, para imprimir o para publicar), pedí una revisión independiente: dejá el archivo en el chat y pedile a otra persona o a un agente que la mire sin conocer tu intención, con la lista de arriba. No la presentes como hecha si no la hiciste.

## Límites
Las animaciones se ven como cuadros sueltos. No prometas haber visto algo que no viste.
