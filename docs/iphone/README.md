# JARVIS en el iPhone

Plan para llevar JARVIS al iPhone por tres puertas que comparten todo: la web instalada (PWA), una app privada firmada con la cuenta Apple Developer de la empresa del dueño y los atajos. Sin App Store.

**Estado (2026-12-11):**
- Selección del dueño registrada en `decisions.md`; las fases de `roadmap.md` siguen su orden.
- La firma espera los pasos del titular de la cuenta de Apple de la empresa, que es individual (`signing.md`).
- Prueba de concepto de la app en la rama `feat/ios-app`: compila y abre en el simulador en CI. No está instalada en un iPhone.
- Nada más implementado.

## Conclusión

- **Arquitectura:** Capacitor 9 en modo remoto. La app carga la misma web, así que cada cambio de pantalla llega a la web y a la app con el deploy de siempre. Lo que la web no puede hacer va en Swift: Compartir, widgets, actividades en vivo, avisos con botones, Siri y audio en segundo plano (`native.md`).
- **Una implementación por función:** un notificador central con adaptadores Web Push y APNs, una recepción central de contenido y una pasarela del teléfono que usan los atajos y la app (`architecture.md`, `roadmap.md`).
- **Antes de la app, tres arreglos que sirven a ambas:** cada aviso se manda 4 veces, los avisos probablemente no llevan a su destino y las llamadas pierden el micrófono cuando se apaga la pantalla, sin medirlo.
- **Firma:** compilar sin secretos en el repositorio público y firmar aparte, con aprobación del dueño, fuera del alcance de los agentes (`signing.md`).

## Documentos

| Archivo | Qué tiene |
| --- | --- |
| `audit.md` | Estado de cada componente con evidencia del código y de producción |
| `compatibility.md` | Qué permite iOS en la web, en Atajos y en una app nativa, con límites y fuentes |
| `native.md` | Comparación de enfoques, recomendación, qué se comparte, seguridad del contenedor y la prueba de concepto |
| `architecture.md` | Pasarela del teléfono, notificador central, atajo intérprete, eventos, cola de acciones, seguridad y reversión |
| `azure-pipelines.md` | Azure Pipelines como proveedor de compilación y entrega, el respaldo de GitHub y los pasos del dueño |
| `signing.md` | Cuenta de la empresa, TestFlight o Ad Hoc, dónde viven los secretos, tipos de cambio y actualizaciones |
| `roadmap.md` | Fases, regla de una sola implementación y reclasificación del plan anterior |
| `proposals.json` | Fuente única: capítulos, 42 propuestas, 12 piezas base, descartadas, preferencias y preguntas |
| `proposals.md` | Lo mismo en Markdown, generado desde el JSON |
| `testing.md` | Línea base, objetivos, pruebas en el teléfono y checklist de la app |
| `decisions.md` | Decisiones tomadas, pendientes y registro |

## Página de decisiones

- **Página:** «JARVIS en el iPhone», artifact `e60dbd7a-be66-42a0-ac34-d62a87a9982f`, privada del dueño.
- **Qué guarda**, en su base de datos, con los IDs de `proposals.json`:
  - `decisions/<id de propuesta>`: `{ decision, platform, priority, order, note, at }`, con `decision` en `si`, `no`, `probar`, `despues` o `entender`, y `platform` en `auto`, `ambas`, `app` o `atajos`;
  - `prefs/<id de preferencia>`: `{ values, other, at }`;
  - `answers/<id de pregunta>`: `{ value, other, at }`.
- La página también exporta todo como Markdown y JSON para pegar en otra sesión.

**Para retomar en otra sesión:**
1. Leer `decisions`, `prefs` y `answers` con `db_list` sobre ese artifact, o pedirle al dueño la exportación.
2. Registrar las decisiones en `decisions.md`.
3. Seguir `roadmap.md` en el orden que resulte, una rama por fase. La app sigue en `feat/ios-app`.

**Si cambia una propuesta:**
1. Editar `proposals.json`.
2. Regenerar: `node docs/iphone/proposals-md.mjs docs/iphone/proposals.json docs/iphone/proposals.md`.
3. Republicar la página reemplazando el JSON embebido (`<script type="application/json" id="data">`), con cada `<` escrito como `<`.
