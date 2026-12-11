# JARVIS en el iPhone

Investigación del 2026-12-11 para llevar JARVIS al iPhone sin app nativa ni Apple Developer Program: PWA, Safari, Atajos, Siri, automatizaciones y Web Push.

**Estado: propuestas publicadas, esperando la selección del dueño. No hay nada implementado.**

## Conclusión

Casi todo lo pedido se puede sin app nativa. Hace falta una pieza nueva: una pasarela HTTP para Atajos, con tokens por dispositivo sobre `devices/`. Con ella funcionan Siri, el botón de acción, el menú Compartir y las automatizaciones.

Antes conviene arreglar tres fallas actuales:
- cada aviso se manda 4 veces, a 4 suscripciones del mismo iPhone;
- los avisos probablemente no llevan a su destino en iOS;
- las llamadas pierden el micrófono cuando la pantalla se apaga, y nadie lo mide.

## Documentos

| Archivo | Qué tiene |
| --- | --- |
| `audit.md` | Estado de cada componente con evidencia del código y de producción |
| `compatibility.md` | Qué permite iOS de verdad, con versión mínima, condiciones y fuentes |
| `architecture.md` | Pasarela del teléfono, atajo intérprete, eventos, cola de acciones, política de avisos, seguridad y reversión |
| `proposals.json` | Las 34 propuestas: la fuente única de la página y de `proposals.md` |
| `proposals.md` | Matriz y detalle generados desde el JSON |
| `testing.md` | Línea base medida, objetivos provisionales y prueba de 10 minutos en el teléfono |
| `decisions.md` | Decisiones tomadas, pendientes y registro |

## Página de decisiones

- **Página:** «JARVIS en el iPhone», artifact `e60dbd7a-be66-42a0-ac34-d62a87a9982f`, privada del dueño.
- **Qué guarda.** Por cada propuesta: decisión, orden y nota. También las respuestas a las preguntas abiertas.
- **Dónde lo guarda.** En su base de datos:
  - `decisions/<id de propuesta>`: `{ decision, order, note, at }`;
  - `answers/<id de pregunta>`: `{ value, at }`.

**Para retomar en otra sesión:**
1. Leer las decisiones con `db_list` sobre `decisions` y `answers` de ese artifact.
2. Registrarlas en `decisions.md`.
3. Crear la rama `feat/iphone-pwa-integration`, si no existe.
4. Implementar por módulos en el orden elegido.

**Si cambia una propuesta:**
1. Editar `proposals.json`.
2. Regenerar la matriz: `node docs/iphone/proposals-md.mjs docs/iphone/proposals.json docs/iphone/proposals.md`.
3. Republicar la página: leerla con `read_artifact` y reemplazar el array `const P = [...]` por el JSON nuevo, con cada `<` escrito como `\u003c`.
