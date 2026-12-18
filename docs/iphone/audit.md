# Auditoría: JARVIS en el iPhone (2026-12-11)

Estado del repositorio en `00fa778` y datos de producción del 2026-12-11. Las cifras de producción salen de consultas de solo lectura a `jarvis.db`, sin leer cuerpos de mensajes.

Vocabulario de estado: *implementada y verificada*, *implementada parcialmente*, *implementada sin verificar*, *pendiente*, *experimental*, *no viable*.

## Datos de partida

- **Teléfono.** El dueño usa la app instalada en la pantalla de inicio (standalone).
  - El último user agent sin congelar (Chrome iOS, 2026-11-21) dice iOS 26.6.1.
  - Safari 26 congela la versión del sistema en `18_7`, así que no se puede detectar la versión por user agent: hay que detectar funciones.
  - El modelo no está registrado. La barra de estado de 59 pt indica un iPhone con Dynamic Island.
- **Uso en 30 días** (`turns`):

  | Entrada | Respuesta | Turnos |
  | --- | --- | --- |
  | texto | voz | 296 |
  | texto | texto | 74 |
  | voz | voz | 95 |

  Se escribe y se escucha. Las llamadas casi desaparecieron: hubo 6 turnos de voz desde el 01-12.
- **Avisos en 30 días** (outbox, `kind = push`): 158 enviados, 0 muertos, unos 5 por día con picos de 23. La primera versión decía 175 por un error de suma; la consulta del 2026-12-11 confirma 158.

  | Fuente | Avisos | Fuente | Avisos |
  | --- | --- | --- | --- |
  | download | 28 | transfers | 8 |
  | task-event | 26 | reminder | 5 |
  | whatsapp-down | 17 | page-ready | 4 |
  | whatsapp-code | 15 | chat-study | 3 |
  | edit | 12 | lead | 3 |
  | video | 12 | lead-digest | 2 |
  | app | 10 | otros cuatro | 1 cada uno |
  | abajo | 9 | | |

  `lead` y `lead-digest` eran de la búsqueda de clientes, quitada el 2026-12-18.

- **Suscripciones push:** 4, todas iPhone, creadas el 22-11, 24-11, 25-11 y 04-12. Las 4 tuvieron un envío correcto el 11-12 a las 11:50 y ninguna falla.
- **Dispositivos emparejados** (`devices`): 0.

## Por componente

### PWA, manifest e instalación

- **Implementado.** `apps/web/public/manifest.webmanifest` (standalone, íconos 192/512/maskable, colores) e `index.html` (`apple-mobile-web-app-*`, barra de estado `black` opaca desde 471ff8a, `viewport-fit=cover`).
- **Evidencia de que funciona.** Sesiones y suscripciones push desde la app instalada.
- **Problemas en iPhone.**
  - Cada reinstalación es otro almacenamiento: pide login de nuevo y crea otra suscripción push (de ahí las 4).
  - `orientation` no tiene efecto en iOS.
  - Falta `id` (soportado desde iOS 16.4).
- **Mejoras.** Sección de instalación y diagnóstico; `id` en el manifest.
- **Sin efecto en iOS.** `shortcuts`, `share_target`, `file_handlers`, `protocol_handlers` y `launch_handler`.

### Service worker (`apps/web/public/sw.js`)

- **Implementado.**
  - Shell en red primero, assets en caché primero; `/api` y `/ws` sin caché.
  - En `push` siempre muestra un aviso (bien: evita la penalidad por push silencioso).
  - En `notificationclick` enfoca la ventana o abre `#aviso` con `data.url`.
- **Problemas en iPhone, sin verificar.**
  - Según la base de compatibilidad de MDN, Safari iOS no soporta las opciones `data`, `tag`, `renotify` ni `badge` de `showNotification`, ni el evento `notificationclick`.
  - Si es así, los destinos (`/creaciones`, tareas) se pierden y todo aviso abre el inicio, y los `tag` no reemplazan avisos anteriores.
  - `navigate` sí está soportado desde iOS 18.5.
  - Declarative Web Push (iOS 18.4) resuelve el destino y el badge sin JavaScript.
- **Mejoras.** `navigate` o Declarative Web Push y `setAppBadge`.

### Notificaciones del servidor (`apps/server/src/push`, `worker/outbox.ts`)

- **Implementado.**
  - VAPID y `web-push`.
  - Outbox con `dedupe_key`, reintentos y borrado de suscripciones 404/410.
  - Guardia SSRF sobre el endpoint.
  - Cuerpo genérico para recordatorios sensibles.
  - Estado en Configuración (`PushStatusSource`).
- **Evidencia.** 158 entregas en 30 días sin muertos.
- **Parcial.**
  - Todo sale con `urgency: high` y TTL de 6 h (`sender.ts`).
  - No hay niveles, horario de silencio, resumen ni agrupación.
  - Se manda push aunque el dueño esté mirando la app.
  - Las suscripciones no están atadas a un dispositivo, y en Configuración no se ven ni se pueden quitar.
- **Problema concreto.** Cada aviso se envía a 4 suscripciones del mismo teléfono.

### Autenticación (`auth/`, `app.ts`)

- **Implementado.**
  - Una contraseña y sesión opaca con hash SHA-256 en cookie `httpOnly`, `SameSite=strict`, con vencimiento deslizante.
  - Login limitado a 5 intentos cada 15 minutos.
  - Control de `Origin` en las mutaciones.
- **Evidencia.** Sesiones activas desde iPhone y Linux.
- **Mejoras.** Passkeys con Face ID (WebAuthn está soportado en Safari iOS).

### Dispositivos (`devices/`)

- **Implementado.**
  - Tokens por dispositivo, guardados con hash.
  - Alta, lista y revocación con sesión del dueño.
  - `/ws/device` con `Authorization: Bearer`.
- **Parcial.** El token da una `ClientConnection` completa, con acceso de dueño, y no hay permisos por token ni API HTTP. Atajos no habla WebSocket.
- **Reuso.** Es la base natural de los tokens para Atajos, agregando permisos.

### WebSocket, reconexión y retorno

- **Implementado.**
  - `ProtocolClient`: reconexión con backoff con jitter que retoma la misma conversación, y ping.
  - `Conversation.tsx` llama a `session.wake()` en `visibilitychange` y `online`: reintenta y reanuda el `AudioContext`.
- **En iPhone.** Al volver de segundo plano se reconecta. Lo que se perdió mientras estaba en fondo llega como historial.

### Voz (`apps/web/src/audio`, `conversation/session.ts`, `docs/voice-call.md`)

- **Implementado.**
  - Captura con AudioWorklet.
  - VAD Silero v6 en WASM en el teléfono.
  - PCM por WebSocket.
  - Whisper (Groq) en las pausas, con cierre de turno en el servidor.
  - TTS de ElevenLabs por streaming.
  - Interrupción con atenuación (la huella de voz CAM++ se quitó el 2026-12-18).
  - Acuses hablados y pedido de wake lock al dictar.
- **Línea base en producción** (`infra/scripts/voice-report.mjs`, los 95 turnos de voz desde el 21-11):

  | Medida | p50 | p95 |
  | --- | --- | --- |
  | Transcripción | 310 ms | 514 ms |
  | Oído en el teléfono, todos (n=58) | 3,25 s | 16 s |
  | Oído en el teléfono, sin herramientas (n=39) | 2,34 s | 8,4 s |

  - Cancelados: 32 de 95 (34 %).
  - Acuse hablado: en 4 de 63 completados.
- **Problemas específicos de iPhone.**
  - En la llamada no se pide wake lock: solo al dictar (`session.ts` 380–410). Si la pantalla se apaga, iOS manda la app al fondo y corta el micrófono (WebKit 239602 y 236509). La llamada queda sorda sin avisar.
  - No se escuchan `mute` ni `ended` de la pista del micrófono, ni el estado `interrupted` del `AudioContext` (Siri, llamadas, alarmas).
  - No se registra por qué termina una llamada: no se pueden medir los cortes.
  - iOS no aplica supresión de ruido ni control de ganancia; sí cancelación de eco (medido).
  - Hay un reporte de WebKit en iOS 26 de `AudioContext.resume()` colgado en lanzamientos posteriores de apps instaladas.
- **No viable en web.** Seguir la llamada con la pantalla bloqueada, y palabra de activación.

### Hápticos (`apps/web/src/haptics.ts`)

- **Implementado.** Vibration API en Android. En iPhone usa el truco del `<input switch>` (iOS 18+), dentro del toque. Es legítimo y se conserva.

### Diseño en iPhone

- **Implementado.**
  - Teclado con `visualViewport`.
  - Safe areas.
  - Cajón de secciones con gesto (`SectionDrawer`).
  - Barra de estado opaca contra el hueco inferior.
- **Sin verificar en el teléfono.** El arreglo del hueco (471ff8a) y el cajón (e1202f2) se probaron en Chromium, no en el iPhone del dueño.

### Compartir

- **Enviar.** `navigator.share` con archivos (TransferViewer, VideoCard, `transfers/save.ts`): *implementada*.
- **Recibir.** iOS no tiene Web Share Target, así que la app no aparece en el menú Compartir: *no viable sin un atajo*.
- **Entradas que ya existen.**
  - `POST /api/attachments` hasta 64 MB.
  - Links de subida de Transferencias (`/api/public/upload-links/:token`).
  - Descargas por link con yt-dlp.

### Agenda y recordatorios

- **Implementado.** Agenda interna (`calendar_events`, recurrencias) y recordatorios con push.
- **Pendiente.** Exportación ICS: la agenda no se ve en el Calendario del iPhone.
- **Pendiente desde el 08-11.** Alarmas y temporizadores por `shortcuts://` y llamadas `tel:`: no hay tarjeta `phone_action` en contracts.

### Herramientas y MCP

- **Implementado.** MCP en proceso `jarvis` (`tools/index.ts`) con 89 herramientas: Gmail, Drive, WhatsApp, agenda, tareas, videos, páginas, apps, transferencias, imágenes y Tricount, entre otras.
- **Política.** Las herramientas que cambian estado esperan el OK en el chat cuando el turno leyó contenido de terceros (`tools/runner.ts`).
- **Ninguna habla con el teléfono.**

### Agentes, tareas y Construir

- **Implementado.** Ejecutor en el host, revisor y publicador firmado. Desde hoy las comprobaciones corren en GitHub Actions (`docs/build-mode.md`). Las tareas avisan por push (`task-event`, 26 en 30 días).
- **Para el iPhone.** Se pueden lanzar y consultar por Siri una vez que exista el atajo.

### Proveedores de IA

- **Implementado.** Orden de respaldo Codex → Claude → Antigravity para la conversación, y un aviso único al recuperarse un proveedor (`docs/ai-providers.md`).
- **No auditado en profundidad para iPhone.** No cambia con esta integración.

### Servidor

- **Estado.** VPS de 2 vCPU y 3,9 GB, sin trabajo pesado (decisión del 11-12). Imágenes construidas por CI y disco al 40 %.
- **Para esta integración.** Todo lo propuesto es liviano: endpoints HTTP, un ICS y reglas.

### Pruebas

- **Implementado.** Vitest en server y web. Hay pruebas de PWA (`pwa.test.ts`, `sw.test.ts`), de la sesión de voz y del push del servidor.
- **No hay pruebas sobre el iPhone real.** Este documento las reemplaza con un procedimiento manual (`testing.md`).

## Reverificación para la app nativa (2026-12-11, tarde)

Antes de diseñar la app se volvió a consultar producción y el repositorio:

- Sin commits nuevos en `main` después de `f605113`, sin otras sesiones de trabajo y sin decisiones guardadas en la página: la investigación anterior sigue vigente.
- 4 suscripciones push, todas con envío correcto el 11-12 y ninguna falla; 0 dispositivos emparejados.
- 158 avisos en 30 días; 6 turnos de voz desde el 01-12 (5 completos y 1 cancelado). El último turno de voz fue el 08-12.
- Lo que la web tiene que adaptar dentro de la app (links `_blank`, descargas, Web Push, micrófono, wake lock) está en `native.md`, con archivo y línea.
- Lo que el servidor reusa sin cambios: cookie y verificación de origen (la app carga el mismo origen), WebSocket y protocolo de voz, herramientas, outbox, adjuntos y Transferencias.

## Lo más importante

1. Las llamadas probablemente se cortan porque la pantalla se apaga, y nadie lo mide.
2. Los avisos llegan, pero sin destino en iPhone, sin prioridades y duplicados por 4 suscripciones.
3. Para Siri, Compartir y automatizaciones falta una sola pieza: una pasarela HTTP con tokens acotados sobre lo que ya existe en `devices/`.
