# Estudio de video

Genera y edita videos a partir de un pedido en lenguaje natural. Vive en `apps/server/src/studio`, el motor de escenas en `packages/video/src/studio` y corre en el contenedor `video` (mismo worker que los videos narrados y las ediciones).

## Flujo

1. `studio_create` guarda el pedido (formato, duración, voz, subtítulos, música, adjuntos). El worker lo toma y un modelo escribe un **plan JSON declarativo** (guion + línea de tiempo: escenas, capas, cámara, transiciones, texto, narración, audio). El modelo nunca escribe código: usa un vocabulario cerrado, así lo que se ejecuta está aislado por construcción (sin secretos, sin archivos, con límites de tiempo y recursos del contenedor).
2. El plan se valida antes de renderizar (`planIssues`: tamaños legibles en celular, contraste, bordes, narración que no entra, adjuntos que existen). Con `reviewFirst` el video queda en borrador hasta `studio_approve`.
3. Voz: ElevenLabs (tiempos exactos de palabra) y, sin créditos, Piper (tiempos estimados del audio). Si una escena queda corta para su narración se alarga y se avisa.
4. Cada escena se renderiza sola a un MP4 mudo. Su clave es un hash de la escena, el formato, la paleta, las fuentes, los subtítulos y los archivos usados: la misma clave se reutiliza. Por eso un cambio («cambiá el cierre») solo vuelve a renderizar lo que cambió y el inicio queda idéntico (se verifica cuadro por cuadro).
5. Se concatena, se mezcla el sonido (voz, música y efectos sintetizados por código, con ducking y limitador) y se exporta MP4 H.264 + AAC con `faststart`. Control de calidad: compatibilidad iPhone, resolución, fluidez, duración, cuadros negros, saturación, sonido y legibilidad.
6. Se guarda en Creaciones (transferencias), se avisa en el chat y aparece en Proyectos. Cada cambio es una versión nueva; las anteriores se conservan.

## Motores

- 2D: Remotion (texto cinético, formas, trazos, diagramas, fotos y clips propios).
- 3D: rasterizador propio sobre canvas (`Product3d.tsx`) con auriculares procedurales, texturas, órbita de cámara, sombra y reflejo. Se eligió porque no se pudo sumar three.js al lockfile.
- Video generado por IA (cámara real): no está en el estudio; sigue en `ai_video_create`, que cuesta créditos y pide autorización con la estimación.
- Modelo que interpreta: Claude por el `ProviderRouter` (rol `planner`, `STUDIO_MODEL` para cambiarlo). Astra no existe en este servidor.

## Marca

`studio_brand` guarda logo, colores, tipografías, tono, datos confirmados y ejemplos aprobados. Sin perfil se usa un estilo provisorio y el estudio no inventa datos del proyecto.

## Pruebas de aceptación

`studio_samples` (o `pnpm --filter @jarvis/server studio:samples`) genera las cuatro con material propio y sin costo: Lorenzo+Juan vertical 12 s, eclipse horizontal 30 s con voz, auriculares 3D vertical 10 s y la edición «Próximamente» de la primera.

Medido en un sandbox de 2 núcleos (no en el VPS), voz Piper:

| Prueba | Duración | Render | Total | Tamaño | Costo |
|---|---|---|---|---|---|
| Lorenzo+Juan 1080x1920 | 12,0 s | 72 s | 77 s | 2,3 MB | 0 USD |
| Eclipse 1920x1080 | 30,0 s | 85 s | 95 s | 2,9 MB | 0 USD |
| Auriculares 3D 1080x1920 | 10,0 s | 1379 s | 1390 s | 11 MB | 0 USD |
| Edición «Próximamente» | 12,0 s | 6 s (1 escena nueva, 2 reutilizadas) | 14 s | 2,4 MB | 0 USD |

El 3D es lento (unos 4,6 s por cuadro). Con ElevenLabs el costo estimado (no medido) es de 0,04 USD cada 1000 caracteres.

## Límites

Estado: tested with fixtures. El planificador no se probó con un modelo real; las pruebas usan planes escritos a mano. Sin ElevenLabs la voz es Piper.
