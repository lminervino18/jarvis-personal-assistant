# Plan unificado: web, app y Atajos (2026-12-11)

Un solo plan para las tres puertas al iPhone. El orden final depende de lo que el dueño elija en la página de decisiones; las fases dicen qué necesita qué. Nada de las fases 0 a 5 está implementado, salvo la prueba de concepto de la fase 1.

## Regla de una sola implementación

Cada función tiene un único núcleo en el servidor o en `apps/web`, y adaptadores finos por plataforma:

| Función | Núcleo | Web instalada | App | Atajos |
| --- | --- | --- | --- | --- |
| Avisos | notificador central: eventos, preferencias, silencio, agrupación, registro de dispositivos | adaptador Web Push | adaptador APNs (avisos, actividades en vivo, widgets) | — |
| Contenido compartido | recepción central `/api/phone/capture` | subir desde Transferencias | extensión de Compartir | atajo «Compartir con JARVIS» |
| Pedirle algo | turno en la conversación continua | chat y llamada | Siri, botón de acción, controles | atajo «JARVIS» |
| Acciones en el teléfono | cola `phone_actions` con confirmación | — | EventKit, AlarmKit | atajo intérprete |
| Automatizaciones | eventos y reglas con interruptor central | — | filtro de Concentración, intents | automatizaciones personales |
| Configuración | sección iPhone de Configuración | la misma | la misma, más versión y permisos nativos | — |
| Auth | sesión por cookie y tokens de dispositivo revocables | cookie | cookie en la vista web, token en el llavero para extensiones | token como pregunta de importación |
| Links profundos | rutas de la web (`/trabajo`, `/t/<id>`) | `navigate` del aviso | links universales a la misma ruta | «Abrir URL» |

## Fases

**Fase 0. Arreglos compartidos, sin firma.** Sirven hoy a la web y después a la app.
- `avisos-centrales`, `avisos-sin-duplicados`, `avisos-al-lugar-exacto`
- `llamadas-estables` (y empezar a medir por qué terminan las llamadas)
- si se aprueban: `avisos-inteligentes`, `leads-que-valen`, `agenda-en-calendario` por suscripción

**Fase 1. App instalable (MVP).** Sin funciones personales nuevas.
- `firma-y-entrega`: cuenta de la empresa, TestFlight, entorno de firma (`signing.md`)
- `app-instalable`: login y sesión persistente, conversaciones, agentes, Construir, respuestas en streaming, configuración, llamada con la app abierta, Transferencias con links y descargas que funcionen dentro de la app, versión visible
- Checklist de prueba en el iPhone (`testing.md`)

**Fase 2. La puerta del teléfono.**
- `pasarela-telefono`, `recepcion-central`, `seccion-iphone`, adaptador APNs
- Habilita: `compartir-con-jarvis`, `siri`, `boton-accion`, `avisos-con-botones`, `avisos-urgentes`, `airpods-anuncian`, `face-id`

**Fase 3. Lo que se ve sin abrir la app y lo que pasa solo.**
- `widgets-inicio`, `widgets-bloqueo`, `actividades-en-vivo`, `agentes-por-siri`
- `cola-telefono` → `alarmas-reales`, `recordatorios-apple`
- `eventos-iphone` → `buen-dia`, `cierre-del-dia`, `contexto-trabajo-personal`, `nfc-botones`, `airpods-conectar`, `modo-auto`, `llegar-a-casa`

**Fase 4. Voz nativa.** Después de medir la línea base de la fase 0.
- `audio-nativo`, `llamada-en-segundo-plano`, `voz-mas-rapida`
- Pruebas: `stt-en-el-telefono`, `voz-jarvis-en-siri`

**Fase 5. Experimentales y dispositivos.** Solo lo que el dueño marque.
- `camara-bloqueada`, `capturas-a-jarvis`, `escaner-documentos`, `spotlight`, `modelo-local`
- `apple-watch`, `carplay-voz` (pedir el permiso a Apple), `esp32-bluetooth` (cuando exista el ARC)
- `salud-en-resumen`, `gimnasio`, `gastos-apple-pay`, `ubicacion-puntual`

## Reclasificación del plan anterior

Cada ID está en `proposals.json`; una propuesta puede estar en más de una categoría.

| Categoría | Propuestas |
| --- | --- |
| Compartida (web y app) | pasarela-telefono, avisos-centrales, avisos-sin-duplicados, avisos-al-lugar-exacto, recepcion-central, cola-telefono, seccion-iphone, llamadas-estables, instrucciones-agentes, siri, compartir-con-jarvis, avisos-inteligentes, buen-dia, cierre-del-dia, modo-auto, agenda-en-calendario, agentes-por-siri, ubicacion-puntual, voz-mas-rapida, face-id |
| Solo web instalada | llamadas-estables (wake lock y micrófono de Safari) |
| Solo app | app-instalable, firma-y-entrega, boton-accion, siri, llamada-en-segundo-plano, compartir-con-jarvis, escaner-documentos, camara-bloqueada, capturas-a-jarvis, avisos-con-botones, avisos-urgentes, airpods-anuncian, widgets-inicio, actividades-en-vivo, widgets-bloqueo, contexto-trabajo-personal, nfc-botones, airpods-conectar, agenda-en-calendario, recordatorios-apple, alarmas-reales, agentes-por-siri, spotlight, salud-en-resumen, contactos, apple-watch, carplay-voz, esp32-bluetooth, casa-homekit, audio-nativo, stt-en-el-telefono, voz-jarvis-en-siri, modelo-local |
| Backend | pasarela-telefono, avisos-centrales, avisos-sin-duplicados, recepcion-central, eventos-iphone, cola-telefono, avisos-inteligentes, agenda-en-calendario, leads-que-valen, voz-mas-rapida |
| Atajos | eventos-iphone, boton-accion, siri, compartir-con-jarvis, capturas-a-jarvis, buen-dia, cierre-del-dia, contexto-trabajo-personal, modo-auto, llegar-a-casa, nfc-botones, airpods-conectar, recordatorios-apple, alarmas-reales, gimnasio, gastos-apple-pay, voz-jarvis-en-siri |
| Sustituida | manifest-extras (lo reemplazan la app y los atajos) |
| Reconsiderar o descartada | salud-en-resumen (datos sensibles: un dato por vez), palabra-activacion, app-store, alertas-criticas, webrtc, mcp-iphone-aparte |

Fusionadas desde la versión 1: `atajo-jarvis` → `siri`, `abrir-app-desde-atajo` → `boton-accion`, `recordatorios-ubicacion` → `recordatorios-apple`, `audio-de-llamada` → `llamadas-estables`, `pantalla-bloqueada-media` → `llamada-en-segundo-plano`.

## Coordinación

- La app vive en `apps/ios` y en la rama `feat/ios-app`; las fases 0 y 2 tocan `apps/server` y `apps/web` en ramas propias.
- Migraciones y `packages/contracts` tienen un solo dueño: los cambios de la fase 0 y 2 se le piden antes (`architecture.md`, «Cambios con dueño único»).
- Dos agentes no tocan a la vez el notificador, la pasarela o `apps/ios`: cada uno toma su rama y se integra por rebase.
- Después de aprobada la arquitectura, `CLAUDE.md` (la única fuente de instrucciones; no hay `AGENTS.md`) suma la regla de considerar web de escritorio, web móvil e iOS en todo cambio compartido, con el checklist de `testing.md` como parte de la definición de terminado (`instrucciones-agentes`). Construir y las tareas de desarrollo la leen del mismo archivo.
