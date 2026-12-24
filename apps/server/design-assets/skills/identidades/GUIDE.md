# Identidades y preferencias guardadas

`design_identity` guarda identidades independientes (una marca, una persona, un cliente, un proyecto) y las preferencias generales. Cada una tiene colores, tipografías, estilos, un tono en palabras, cosas para mantener, cosas para evitar y ejemplos aprobados.

## Cuándo usar cada una
- **Ovante** (`ovante`): solo para piezas del estudio Ovante. Nunca la apliques a un trabajo de un amigo, de otra empresa o personal, aunque sea el mismo dueño quien pida.
- **Identidades de otros** (`ana-panaderia`, `club-atletico`…): para esa marca o persona nada más.
- **`general`**: gustos del dueño que valen siempre («no me gusta el dorado», «prefiero letras pesadas»). Solo si lo dijo en términos generales («siempre», «nunca», «en general»).

## Cuándo guardar
Solo si el dueño lo pide o lo aprueba: «guardá este estilo», «usá esta estética para mis flyers personales», «esta tipografía me gusta», «no vuelvas a usar este recurso», «mantené esta identidad para este cliente». Una corrección de una pieza («ponelo en negro») es de esa pieza y no se guarda. Priorizá siempre lo que dice ahora por sobre lo guardado.

## Cómo guardar
- `save` con el `id` (en minúsculas y con guiones), `name`, `kind` (marca, persona, cliente, proyecto o general) y solo los campos que cambian: se mezclan con lo que había. `likes` y `avoid` se suman; `forget` quita reglas; `styles` y `examples` se reemplazan.
- Colores y tipografías guardados como `colors` (background, ink, accent, support, extra) y `fonts` (display, body, nombres de `design_fonts`).
- Contá en una línea qué quedó guardado y para qué.

## Cómo usar
Al empezar una pieza para un nombre conocido, `list` y `get`; aplicá colores y tipografías en el `brand` de cada herramienta, respetá `avoid` y mantené `likes`. Si lo que pide hoy choca con lo guardado, gana lo de hoy y no cambiás la identidad salvo que lo pida.
