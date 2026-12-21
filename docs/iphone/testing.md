# Pruebas y métricas del iPhone

## Línea base (producción, 2026-12-11)

**Voz** (`infra/scripts/voice-report.mjs`, los 95 turnos de voz desde el 21-11):

| Medida | p50 | p95 | n |
| --- | --- | --- | --- |
| Transcripción | 310 ms | 514 ms | 63 |
| Primer texto, todos | 1,90 s | 14,1 s | 63 |
| Primer audio en el servidor, todos | 2,41 s | 14,9 s | 63 |
| Oído en el teléfono, todos | 3,25 s | 16,0 s | 58 |
| Oído en el teléfono, sin herramientas | 2,34 s | 8,4 s | 39 |

- Cancelados: 32 de 95 (34 %).
- Acuse hablado: 4 de 63 completados.
- Hasta el 2026-12-18 «primer audio» y «oído en el teléfono» contaban el acuse hablado como primer audio, y la llamada nativa no mandaba sus tiempos. Desde ese día cuentan solo la respuesta, y la llamada nativa los manda como la web. Para comparar antes y después: `SPLIT=<fecha del deploy>` en `voice-report.mjs`.
- Turnos de voz por día: 13, 17 y 30 entre el 21 y el 23-11; 6 en total desde el 01-12.

**Avisos.**
- 158 en 30 días y 0 muertos.
- Unos 5 por día, con picos de 23.
- 4 suscripciones del mismo teléfono.

**Sin medir todavía:**
- cortes de llamada y su causa;
- reconexiones exitosas;
- duración de las llamadas;
- tiempo hasta el primer feedback visual;
- tiempo de interrupción.

El módulo «Llamadas que no se cortan» agrega una línea `call end` con la causa (`user`, `hidden`, `track_ended`, `track_muted`, `socket`, `interrupted`), la duración y las reconexiones, y `voice-report.mjs` las resume.

## Objetivos provisionales

Se fijan después de dos semanas con las métricas nuevas:

| Medida | Hoy | Objetivo |
| --- | --- | --- |
| Oído en el teléfono, sin herramientas | p50 2,34 s / p95 8,4 s | p50 ≤ 1,8 s / p95 ≤ 5 s |
| Turnos de voz cancelados | 34 % | ≤ 15 % |
| Llamadas que terminan sin que cuelgues | sin medir | < 1 cada 10 minutos de llamada |
| Reconexión exitosa tras volver a la app | sin medir | ≥ 95 % |
| Avisos por día | 5, picos de 23 | ≤ 4 que interrumpan; el resto al resumen |
| Copias de cada aviso | 4 | 1 por dispositivo |

## Prueba en el teléfono (10 minutos)

Hacer cada paso con la app instalada y anotar el resultado en la página de decisiones o en el chat.

1. **Avisos repetidos.** Con el teléfono bloqueado, pedir en el chat «recordame algo en 1 minuto». ¿Llega 1 aviso o varios?
2. **Destino del aviso.** La próxima vez que llegue el aviso de una app lista (apunta a `/creaciones`), tocarlo con la app cerrada: ¿abre Creaciones o el inicio? Cuando exista la sección Integración iPhone, usar su botón «Aviso de prueba».
3. **Pantalla en llamada.** Empezar una llamada y no tocar nada durante más tiempo que el bloqueo automático (Ajustes › Pantalla › Bloqueo automático). ¿Se apaga la pantalla? ¿Sigue escuchando después?
4. **Interrupción.** En una llamada, invocar Siri y cancelarla. ¿JARVIS sigue escuchando?
5. **AirPods.** En Ajustes › Notificaciones › Anunciar notificaciones: ¿aparece J.A.R.V.IS en la lista de apps?
6. **Abrir la app desde un atajo.** Crear un atajo con «Abrir URL» y `webapp://jarvis.lminervino18.com`. ¿Abre la app instalada, Safari o nada?
7. **Siri con el teléfono bloqueado.** Atajo de prueba: «Dictar texto» → «Leer texto» con el texto dictado. Correrlo con «Oye Siri» y el teléfono bloqueado.

Los pasos 5 a 7 no requieren código; los resultados deciden las propuestas experimentales.

## Pruebas automáticas por módulo

- **Server (Vitest).**
  - Permisos y revocación de tokens, idempotencia, límite y ventana de tiempo de `/api/phone/*`.
  - Reglas de eventos.
  - Transiciones y vencimiento de la cola.
  - Niveles, agrupación, silencio y «app abierta» de la política de avisos.
  - ICS válido con recurrencias (incluido un `RRULE` de prueba sintético).
- **Web (Vitest).**
  - `navigate` y badge en `sw.js`.
  - Wake lock pedido y soltado con la llamada.
  - Reapertura del micrófono ante `mute`, `ended` e `interrupted` con un `AudioEngine` falso.
  - Visibilidad informada al servidor.
- **Fixtures.** Sintéticos, en `fixtures/`, sin datos reales.

## App nativa

**Qué prueba cada cosa.** Ninguna función se da por andando en el iPhone si solo pasó en Chromium, en tests o en el simulador.

| Herramienta | Qué demuestra | Qué no demuestra |
| --- | --- | --- |
| Vitest (server y web) | la lógica compartida: notificador, pasarela, cola, adaptadores | nada del iPhone |
| CI `ios.yml` en el simulador | diez pruebas independientes que comparten la sesión (si una falla, las demás corren igual), contra un JARVIS sintético por HTTPS: entrar, chatear, cada sección y Configuración (con el acceso de la app en «Dispositivos»), escanear un comprobante sintético y mandarlo al chat, el permiso de avisos, un aviso simulado tocado desde el banner, la versión de la app, compartir una foto sintética desde Fotos y encontrarla en Archivos, la llamada nativa pedida desde afuera (oye una voz sintética de `say` por un micrófono de prueba, contesta, sigue oyendo y contestando desde la pantalla bloqueada con la app en segundo plano, y cuelga desde su actividad en vivo) la actividad en vivo de Construir (arranque, token en el servidor, una actualización con el JSON del servidor, «Detener» y abrirla desde el Centro de notificaciones), «Buen día» con su frase de arranque, elegir un contacto de muestra en el selector del sistema, prender «Saber dónde estoy» con su permiso, un temporizador y un recordatorio en el lugar actual que JARVIS dejó en cola (el host los pone en la base y lee la respuesta de la app) con el temporizador y un video sintético en curso en la pantalla bloqueada, y el bloqueo con Face ID. El rostro simulado se registra recién en la prueba de Face ID, que corre última: con un rostro registrado, iOS puede pedirlo para completar la contraseña y tapar la entrada. Capturas, video, el log de la app (`jarvis.log`) y, si una prueba falla, su pantalla y el árbol del sistema, como artefacto | APNs real (las actualizaciones de la actividad por push), el micrófono y el parlante de verdad con su cancelación de eco, AirPods, el control y Siri, Face ID con una cara real, la alarma sonando, el recordatorio al llegar a un lugar, la ubicación real, la transcripción en el teléfono (`SpeechAnalyzer` no corre en el simulador) |
| `swift test` de `JarvisVoice` (en `ios.yml`) | Silero en Swift contra 64 ventanas de referencia de onnxruntime (tolerancia 1e-4), el detector de habla, el bucle de voz y la lógica de la llamada (interrupciones, silencio, colgar, reconexión) con un socket y un parlante falsos | el audio del iPhone |
| `swift test` de `JarvisScan` (en `ios.yml`) | el escáner en macOS: Vision lee un comprobante dibujado en la prueba, el PDF sale con una página por hoja y el texto buscable, y una foto grande queda en JPEG de 2000 px | la cámara de verdad y el recorte del escáner de Notas |
| XCUITest (solo si hace falta) | flujos nativos propios: la extensión de Compartir, los controles | comportamiento real de iOS con el teléfono bloqueado |
| iPhone del dueño con TestFlight | todo lo anterior en el uso real | — |

**Checklist en el iPhone por versión de la app** (unos 10 minutos, se anota en el chat):

1. **Instalar y entrar.** Instalar desde TestFlight, abrir y entrar. Cerrar la app del todo y volver a abrirla: ¿sigue la sesión?
2. **Chat.** Mandar un mensaje y ver la respuesta en streaming. Bloquear y desbloquear: ¿se reconecta solo?
3. **Llamada con la app abierta.** Empezar una llamada, hablar dos turnos e interrumpirlo una vez.
4. **Llamada con la pantalla bloqueada.** Bloquear en medio de la llamada y hablarle: contesta, la actividad en vivo muestra el estado y la isla también. Silenciar y colgar desde la actividad. Repetir con los AirPods.
5. **Compartir.** Desde Fotos y desde Safari, «Compartir con JARVIS»: guardar una foto en Archivos y pedir el resumen de un link.
6. **Links y archivos.** Abrir un adjunto propio, una transferencia y un link externo. ¿Se ven sin pedir login? ¿El externo abre en una hoja de Safari?
7. **Descargar.** Descargar una transferencia: ¿aparece la hoja para guardar en Archivos?
8. **Sin conexión.** Modo avión, abrir la app: ¿aparece «Sin conexión con JARVIS» y Reintentar vuelve?
9. **Iframes.** Abrir una app de Creaciones y un video de YouTube: se ven y no piden el micrófono.
10. **Versión.** Configuración muestra la versión y build instaladas.

Cada fase nueva suma sus pasos: avisos y sus botones, widgets y actividades en vivo.

## Estado en Configuración › App

Since 2026-12-21 Configuración has an «App» section (`GET /api/app/status`, `apps/server/src/app-status/app-status.ts`; the screen is `AppStatusGroup.tsx`). It reads GitHub Actions and answers one question in plain words: where is the owner's latest change to the iPhone app?

- One card says it: *Esperando una Mac* (GitHub has not found a macOS runner yet, with since when), *Probando tu cambio*, *Firmando para TestFlight*, *Todo al día*, *Algo falló* or *No se pudo firmar*, with the steps it is on (the same step list as Proyectos) and a button to the run in GitHub. Commit titles are shown without their type.
- When the tests fail it says why: *No había una Mac libre* (no step ever started; the server retries those by itself, see `ios-recovery`) or *Las pruebas no pasaron*, both with **Reintentar ahora** (`POST /api/app/retry`, which re-runs the failed jobs with the owner's GitHub token). A retry shows as the attempt number and «Reintentando las pruebas». Nothing lists older versions. The signing step only exists when GitHub is connected, because the signing repository is private.
- It refreshes every 45 s while open; the server caches one shared reading for 45 s, and says so when GitHub limits or refuses instead of showing an empty list. Status: *tested with fixtures*.
