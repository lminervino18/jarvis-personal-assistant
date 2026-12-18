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
| Links profundos | rutas de la web (`/agenda`, `/t/<id>`) | `navigate` del aviso | links universales a la misma ruta | «Abrir URL» |

## Fases

Ordenadas por la selección del dueño del 2026-12-11 (`decisions.md`): sus tres prioridades son hablarle desde cualquier lado, compartirle cosas y ver lo que hacen los agentes. Hoy las llamadas no le sirven: se cortan y toman el ruido de fondo como si le hablara.

**Fase 0. Sin app, ya.** Sirve hoy a la web y después a la app.
- `avisos-centrales`, `avisos-sin-duplicados`, `avisos-al-lugar-exacto`
- `avisos-inteligentes` con sus categorías (`leads-que-valen` se quitó con la búsqueda de clientes el 2026-12-18)
- `llamadas-estables`: medir por qué termina cada llamada y cuántos turnos dispara el ruido, como línea base del audio nativo

Estado al 2026-12-11 (implementado, probado con tests y desplegado; falta validarlo en el iPhone):
- Cada aviso lleva su categoría y el despachador aplica la tabla del dueño (`CATEGORY_LEVELS` en `push/notification.ts`): los estudios de chats no suenan; urgente y al instante se distinguen recién con APNs.
- Una suscripción por tipo de teléfono: la app reenvía la suya al conectarse y el servidor borra las viejas del mismo iPhone.
- El número del ícono cuenta las aprobaciones pendientes y se limpia al abrir la app.
- Pedidos de 80 puntos o más avisan al momento; el resto sigue en el resumen de las 10.
- Llamadas: pantalla encendida toda la llamada y micrófono reabierto si iOS lo cortó.
- Cada llamada queda en `voice_calls`: por qué terminó y cuántos turnos fueron ruido, otras voces o sin verificar (`docs/voice-call.md`).

**Fase 1. App instalable (MVP).** Espera los pasos del titular de la cuenta de Apple (`signing.md`).
- `firma-y-entrega`, `app-instalable`
- Corregir lo visto en el simulador: área segura de arriba y barra del teclado

Estado al 2026-12-14:
- Pantalla completa en la app (rama `feat/ios-native`, probado en el simulador del CI): el fondo pasa debajo de la isla y del indicador de inicio, la app fuerza el modo oscuro (también el teclado), la barra de formulario se oculta desde el código nativo y la entrada sigue al área visible con el teclado abierto, igual que la conversación.
- Canal APNs en el servidor (probado con un APNs falso por HTTP/2): tabla `apns_devices`, mensaje `device.register`, token ES256 renovado antes de los 50 minutos, `apns-collapse-id` desde la etiqueta del aviso, hilos por categoría y relevancia mayor para las urgentes. Con la app instalada los avisos van solo a la app, como eligió el dueño; si la app no está o Apple dice que se desinstaló, vuelven a la web. Falta la clave `.p8` de la cuenta de Apple.
- Avisos dentro de la app: la app pide el permiso, se registra en APNs y le pasa el token al servidor; tocar un aviso abre la sección a la que apunta y el número del ícono se limpia al abrir. La primera vez que arranca algo que termina después (un recordatorio, una tarea, una creación), el chat ofrece activar los avisos. Configuración tiene los niveles por categoría y «Mandarme un aviso de prueba».
- Pasada automática en el simulador (`ios.yml`, `testing.md`): entrar, chatear, recorrer cada sección y Configuración, aceptar el permiso, recibir un aviso simulado y abrirlo desde el banner.

**Fase 2. Hablarle desde cualquier lado.**
- `audio-nativo` con el procesamiento de voz del sistema (cancelación de eco y de ruido, que Safari no tiene) y `llamada-en-segundo-plano`
- Abrir la llamada desde el Centro de control, la pantalla bloqueada y «Tocar atrás» (el iPhone 15 no tiene botón de acción): `boton-accion`, `widgets-bloqueo`
- La llamada como actividad en vivo en la isla

Estado al 2026-12-14: «Hablar con JARVIS» abre la app directo en una llamada desde Siri («Hablar con JARVIS», «Llamar a JARVIS»), Atajos, «Tocar atrás» (se elige en Ajustes › Accesibilidad › Tocar › Tocar atrás) y un control para el Centro de control, la pantalla bloqueada y el botón de acción. Si la app todavía no conectó, la llamada arranca apenas conecta. Implementado y probado con tests; la pasada del simulador lo prueba con un arranque equivalente al del control, y el control y Siri se prueban solo en el iPhone.

Estado al 2026-12-14, rama `feat/ios-call`: llamada nativa (`native.md`). Swift hace el micrófono con el procesamiento de voz de iOS, la voz de JARVIS y su propio socket, así que la llamada sigue en segundo plano y con la pantalla bloqueada; su actividad en vivo muestra si escucha, piensa o habla, con «Silenciar» y «Colgar». Implementado y probado con tests (`swift test` y Vitest); la pasada del simulador la prueba con una voz sintética. Falta probarla en el iPhone: el micrófono real, la cancelación de eco y los AirPods.
- `voz-mas-rapida`, `stt-en-el-telefono` (a probar en el iPhone 15)

Estado al 2026-12-15: `stt-en-el-telefono` implementado (`native.md`). El iPhone transcribe y el audio sigue llegando para reconocer la voz; si el texto no llega a tiempo, transcribe el servidor. Probado con tests (Vitest y `swift test`). No corre en el simulador: falta probarlo en el iPhone.

**Fase 3. Compartirle cosas.**
- `pasarela-telefono`, `recepcion-central`, `seccion-iphone`
- `compartir-con-jarvis` (modo C, destino Transferencias), `escaner-documentos`, `camara-bloqueada`

Estado al 2026-12-14, rama `feat/ios-share`: «Compartir con JARVIS» desde la hoja de compartir (`native.md`), con migración 043 (`devices.scopes`) y las rutas `/api/phone/*`. Implementado y probado con tests; la pasada del simulador comparte una foto sintética desde Fotos. Desde el 2026-12-15 también el escáner de papeles y la sección «Dispositivos» en Configuración. Falta la cámara con el teléfono bloqueado: necesita un App ID propio (`.camera`) que registra el titular, y el simulador no tiene cámara.

**Fase 4. Ver lo que hacen los agentes.**
- `actividades-en-vivo` para Construir, agentes y creaciones; `widgets-inicio`
- `avisos-con-botones` (abrir, responder, ignorar), `avisos-urgentes` (servidor caído), `face-id` para entrar

Estado al 2026-12-14: actividad en vivo de Construir (en main). Cada pedido que sale desde la app la arranca, o sigue la que ya está, en la pantalla bloqueada y en la isla: qué está haciendo, los pasos hechos sobre el total, la espera del plan con la hora en que sigue y la publicación. Tocarla abre Construir. El worker la mueve por APNs con el token que Apple le da a cada actividad (tabla `live_activities`, mensaje `activity.register`) y la cierra cuando Construir queda quieto sin pedidos en cola y la publicación terminó. Si espera el plan o el runner se reconecta, la deja abierta. El servidor está probado con un APNs falso por HTTP/2. La pasada del simulador arranca la actividad, revisa que el token llegue al servidor, aplica una actualización con el mismo JSON que arma el servidor y la abre desde el Centro de notificaciones. Falta la clave `.p8` para que las actualizaciones viajen de verdad. Agentes y creaciones vienen después, sobre la misma tabla. Desde el 2026-12-15: avisos con «Responder» e «Ignorar», «servidor» atraviesa los modos Concentración, y widgets de inicio para hablar, ver a Construir y anotar una idea. Más tarde, la misma noche: «Detener» en la actividad de Construir y Face ID opcional al abrir la app. Faltan las passkeys (migración y dominio asociado) y las actividades en vivo de creaciones.

**Fase 5. El resto de lo elegido.**
- `buen-dia`, `cierre-del-dia`, `alarmas-reales`, `recordatorios-apple`, `agenda-en-calendario`
- `spotlight`, `contactos`, `ubicacion-puntual`, `salud-en-resumen`, `airpods-conectar`, `esp32-bluetooth` (cuando exista el ARC)

Estado al 2026-12-15: `spotlight` (archivos y publicaciones en la búsqueda del iPhone), `contactos` con el selector del sistema (sin leer la agenda entera), y `buen-dia` y `cierre-del-dia` como acciones para las automatizaciones; `airpods-conectar` usa «Hablar con JARVIS». `agenda-en-calendario` ya llega por el calendario «JARVIS» de Google (`google-calendar-sync.ts`) si esa cuenta está en el iPhone; escribirlo además por EventKit lo duplicaría. Más tarde, el mismo día, con la migración y los contratos autorizados por el dueño: `alarmas-reales` (alarmas y temporizadores de AlarmKit), `recordatorios-apple` (solo los que tienen lugar), `ubicacion-puntual` (una lectura cuando sirve, con el interruptor de Configuración) y una actividad en vivo por proceso largo (tareas, videos, ediciones y apps). Ver `native.md`. Probado con tests; la pasada del simulador pone un temporizador y un recordatorio que JARVIS dejó en cola y ve el temporizador y un video en curso en la pantalla bloqueada. Falta probarlo en el iPhone: que la alarma suene de verdad, el recordatorio al llegar a un lugar y la ubicación real.

Fuera del plan por decisión o por el modelo de iPhone: ver `decisions.md`.

## Reclasificación del plan anterior

Cada ID está en `proposals.json`; una propuesta puede estar en más de una categoría.

| Categoría | Propuestas |
| --- | --- |
| Compartida (web y app) | pasarela-telefono, avisos-centrales, avisos-sin-duplicados, avisos-al-lugar-exacto, recepcion-central, cola-telefono, seccion-iphone, llamadas-estables, instrucciones-agentes, siri, compartir-con-jarvis, avisos-inteligentes, buen-dia, cierre-del-dia, modo-auto, agenda-en-calendario, agentes-por-siri, ubicacion-puntual, voz-mas-rapida, face-id |
| Solo web instalada | llamadas-estables (wake lock y micrófono de Safari) |
| Solo app | app-instalable, firma-y-entrega, boton-accion, siri, llamada-en-segundo-plano, compartir-con-jarvis, escaner-documentos, camara-bloqueada, capturas-a-jarvis, avisos-con-botones, avisos-urgentes, airpods-anuncian, widgets-inicio, actividades-en-vivo, widgets-bloqueo, contexto-trabajo-personal, nfc-botones, airpods-conectar, agenda-en-calendario, recordatorios-apple, alarmas-reales, agentes-por-siri, spotlight, salud-en-resumen, contactos, apple-watch, carplay-voz, esp32-bluetooth, casa-homekit, audio-nativo, stt-en-el-telefono, voz-jarvis-en-siri, modelo-local |
| Backend | pasarela-telefono, avisos-centrales, avisos-sin-duplicados, recepcion-central, eventos-iphone, cola-telefono, avisos-inteligentes, agenda-en-calendario, voz-mas-rapida |
| Atajos | eventos-iphone, boton-accion, siri, compartir-con-jarvis, capturas-a-jarvis, buen-dia, cierre-del-dia, contexto-trabajo-personal, modo-auto, llegar-a-casa, nfc-botones, airpods-conectar, recordatorios-apple, alarmas-reales, gimnasio, gastos-apple-pay, voz-jarvis-en-siri |
| Sustituida | manifest-extras (lo reemplazan la app y los atajos) |
| Reconsiderar o descartada | salud-en-resumen (datos sensibles: un dato por vez), palabra-activacion, app-store, alertas-criticas, webrtc, mcp-iphone-aparte |

Fusionadas desde la versión 1: `atajo-jarvis` → `siri`, `abrir-app-desde-atajo` → `boton-accion`, `recordatorios-ubicacion` → `recordatorios-apple`, `audio-de-llamada` → `llamadas-estables`, `pantalla-bloqueada-media` → `llamada-en-segundo-plano`.

## Coordinación

- La app vive en `apps/ios` y en la rama `feat/ios-native`; las fases 0 y 2 tocan `apps/server` y `apps/web` en ramas propias.
- Migraciones y `packages/contracts` tienen un solo dueño: los cambios de la fase 0 y 2 se le piden antes (`architecture.md`, «Cambios con dueño único»).
- Dos agentes no tocan a la vez el notificador, la pasarela o `apps/ios`: cada uno toma su rama y se integra por rebase.
- Después de aprobada la arquitectura, `CLAUDE.md` (la única fuente de instrucciones; no hay `AGENTS.md`) suma la regla de considerar web de escritorio, web móvil e iOS en todo cambio compartido, con el checklist de `testing.md` como parte de la definición de terminado (`instrucciones-agentes`). Construir y las tareas de desarrollo la leen del mismo archivo.
