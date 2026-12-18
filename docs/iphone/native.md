# App nativa de JARVIS para iPhone (investigado 2026-12-11)

El dueño puede firmar una app privada con la cuenta Apple Developer de su empresa, con autorización. No va a la App Store. La web instalada sigue existiendo y la app la complementa: una sola interfaz, un solo backend.

**Estado:** app en `apps/ios`, en main desde el 2026-12-14. Probada en el simulador del CI con un JARVIS sintético (`testing.md`); falta firmarla e instalarla en el iPhone (`signing.md`).

## Recomendación

**Capacitor 9 en modo remoto, más extensiones nativas en Swift.**

- La app es un contenedor que abre `https://jarvis.lminervino18.com` en un `WKWebView`. La interfaz es la misma web: un cambio de pantalla se publica con el deploy de siempre y llega a la web y a la app a la vez, sin versión nueva de la app.
- Lo que la web no puede hacer va en Swift, alrededor de la vista web: extensión de Compartir, widgets, actividades en vivo, acciones en los avisos, App Intents y controles, audio nativo.
- Las extensiones no ejecutan JavaScript: hablan con el servidor por la pasarela del teléfono (`architecture.md`) con un token de dispositivo guardado en el llavero compartido. La misma pasarela sirve a los atajos.

La hipótesis del dueño era Capacitor. Se confirma, con dos matices: modo remoto en lugar de empaquetar la web, y un filtro de seguridad propio sobre el puente (abajo).

## Comparación

| Enfoque | Reusa la interfaz | Cambios de pantalla | Capacidades nativas | Trabajo inicial | Riesgo |
| --- | --- | --- | --- | --- | --- |
| **Capacitor remoto** (elegido) | toda | al instante, con el deploy web | todas, vía Swift y plugins | bajo | el puente expone APIs nativas a la web cargada: se filtra por origen |
| Capacitor con la web empaquetada | toda | requieren versión nueva de la app | todas | bajo | cookies y WebSocket pasan a otro origen (`capacitor://localhost`): hay que cambiar auth, CORS y la verificación de origen |
| WKWebView propio sin Capacitor | toda | al instante | todas, escribiendo cada puente a mano | medio | mantener lo que Capacitor ya resuelve (ciclo de vida, permisos, plugins) |
| SwiftUI completo | nada | versión nueva | todas | muy alto | dos interfaces que divergen; contradice «una sola JARVIS» |
| React Native o Expo | lógica y tipos, no la pantalla | versión nueva u OTA de Expo | casi todas | alto | reescribir la interfaz en otros componentes; las actualizaciones OTA de código no son para eludir a Apple |
| Tauri 2 móvil | toda | versión nueva | pocas, plugins en Rust | medio | ecosistema iOS chico; sin ventaja frente a Capacitor |

**Por qué remoto y no empaquetado.** El servidor exige que las mutaciones y el WebSocket vengan del origen `https://jarvis.lminervino18.com` y la cookie es `sameSite: strict` (`apps/server/src/http/security.ts`, `apps/server/src/app.ts`). En remoto, el origen es el mismo y no cambia nada del servidor. Además, la interfaz se actualiza sola, que es lo que pide «una sola JARVIS». Lo que se pierde es la carga sin conexión: la app muestra `offline.html` con un botón para reintentar, igual que hoy la web sin red. El equipo de Capacitor presenta `server.url` como opción de desarrollo pensando en la App Store; con distribución privada no hay revisión de Apple y cargar el sitio propio está permitido.

## Qué se comparte

| Capa | Web | App |
| --- | --- | --- |
| Backend, base de datos, herramientas, agentes, memoria, integraciones | igual | igual |
| Interfaz (React), estado, componentes, diseño | `apps/web` | la misma, cargada en la vista web |
| Contratos | `packages/contracts` | los mismos; las extensiones Swift usan los endpoints de la pasarela |
| Auth | cookie | la misma cookie dentro de la app; token de dispositivo para extensiones |
| Avisos | Web Push | APNs; ambos salen del mismo notificador |
| Voz | WebSocket `/ws` | el mismo, con captura web o nativa |
| Compartir | atajo | extensión nativa; ambos a la misma recepción central |
| Configuración | sección iPhone | la misma sección; la app agrega lo nativo (versión, permisos) |

La web detecta si corre dentro de la app (`JARVIS-iOS` en el user agent, o `Capacitor.isNativePlatform()`) en un solo lugar, `apps/web/src/pwa/platform.ts`, y elige el adaptador: Web Push o APNs, captura web o nativa, `navigator.share` o la hoja nativa.

## Lo que cambia para la web dentro de la app

Revisado en el código de `apps/web` y de Capacitor 9.1.1:

| Uso actual | Archivos | Dentro de la app |
| --- | --- | --- |
| Links `target=_blank` y `window.open` | `Cards.tsx`, `markdown.tsx`, `WorkScreen.tsx:112`, `TransferViewer.tsx`, `PublicationsScreen.tsx`, `AIGroup.tsx`, `YoutubeCard.tsx`, `VideoCard.tsx:41`, `TransfersScreen.tsx:465` | Capacitor los abre en Safari, sin la cookie: un adjunto del propio JARVIS da 401. Los del mismo origen se abren dentro de la app; los externos, en una hoja de Safari (`SFSafariViewController`). |
| Descargas con `download` | `TransfersScreen.tsx:299/476`, `TransferViewer.tsx:320`, `PublicPages.tsx:104`, `PublicationsScreen.tsx:127`, `EditCard.tsx:59` | `WKWebView` no descarga solo: hace falta `WKDownload` y la hoja de compartir o guardar en Archivos. |
| `navigator.share` | `TransferViewer.tsx:291`, `TransfersScreen.tsx:351`, `VideoCard.tsx:44` | A probar en `WKWebView`; si falla, plugin de compartir nativo. |
| Web Push y service worker | `hooks.ts:221`, `Conversation.tsx:85`, `public/sw.js` | No hay Web Push en `WKWebView`, y los service workers solo con App-Bound Domains. Los avisos van por APNs; la web no intenta suscribirse dentro de la app. |
| Detección de modo instalado | `hooks.ts:91`, `welcome.ts:29`, `pwa/platform.ts:17` | La app no es «standalone» para la web: se trata como un modo más. |
| Micrófono | `audio/engine.ts:201` | `getUserMedia` funciona en `WKWebView` desde iOS 14.3; el permiso lo concede el filtro solo al marco principal. |
| Wake lock | `conversation/session.ts` | A probar en `WKWebView`; si no está, `isIdleTimerDisabled` nativo durante la llamada. |
| Hápticos | `haptics.ts` | Al deslizar para fijar el micrófono en ambos chats, la app da un toque nativo suave (`haptic`, desde la build 53). Pendiente de probar en dispositivo. |
| Área segura arriba | pantalla de entrada (visto en el simulador) | El logo queda debajo de la Dynamic Island: en la PWA lo tapa la barra de estado opaca, en la app no. La web tiene que respetar `env(safe-area-inset-top)` cuando corre en la app. |
| Teclado | campos de texto (visto en el simulador) | `WKWebView` agrega la barra de formulario (anterior, siguiente, listo) sobre el teclado; se oculta desde el código nativo. |

## Seguridad del contenedor

Hallazgos en el código de Capacitor 9.1.1 (`node_modules/@capacitor/ios/Sources/Capacitor`):

- **El puente acepta mensajes de cualquier marco.** `WebViewDelegationHandler.userContentController(_:didReceive:)` no mira de qué marco viene el mensaje. El JavaScript del puente se inyecta solo en el marco principal (`JSExport.swift`, `forMainFrameOnly: true`), pero el canal `bridge` queda abierto para los iframes. JARVIS muestra iframes de YouTube y de las apps que construyen los agentes (`p.lminervino18.com/a/…`): sin filtro, podrían llamar plugins nativos.
- **El micrófono se concede a cualquier origen.** `requestMediaCapturePermissionFor` responde `.grant` siempre.
- **`CapacitorCookies` y `CapacitorHttp`** exponen cookies y pedidos nativos a la web. JARVIS no los necesita.

Medidas en la prueba de concepto:

- `apps/ios/ios/App/App/CapacitorView.swift`: `TrustedFrameGuard` reemplaza el manejador del canal `bridge` y el delegado de interfaz. Solo deja pasar mensajes del marco principal con origen `https://jarvis.lminervino18.com`, y concede el micrófono solo a ese marco. El resto lo delega en Capacitor.
- `apps/ios/capacitor.config.json`: `CapacitorCookies` y `CapacitorHttp` apagados; sin vista previa de links.
- Pendiente con la app instalable: abrir lo externo fuera de la vista web del puente y lista de navegación permitida.

Además, la app no guarda secretos de firma ni del servidor: solo el token de dispositivo propio, en el llavero, revocable desde Configuración.

## Prueba de concepto (`feat/ios-app`)

- `apps/ios`: paquete `@jarvis/ios` con Capacitor 9.1.1, proyecto Xcode generado en Linux con Swift Package Manager (sin CocoaPods), bundle `com.lminervino18.jarvis`, iOS 16 o posterior, español, solo vertical, ícono y splash de JARVIS.
- `.github/workflows/ios.yml`: en un runner `macos-26` (gratis porque el repositorio es público) instala, sincroniza, compila para el simulador sin firmar, abre la app, saca una captura y la sube como artefacto.
- Reversión: borrar `apps/ios` y el workflow; nada más depende de ellos.

Probado (CI, run 48810302941, 2026-12-11): compila, se instala en el simulador de iPhone y carga `https://jarvis.lminervino18.com` hasta la pantalla de entrada, con el autocompletado de contraseñas de iOS. Encontrado: el área segura de arriba y la barra del teclado (tabla de arriba). No probado: nada en un iPhone real; entrar, llamada y avisos dentro de la app.

## Puente entre la web y la app

- **Plugin `Jarvis`** (`apps/ios/ios/App/App/JarvisPlugin.swift`): versión y build, permiso y token de avisos, número del ícono y la actividad en vivo de Construir (`startBuildActivity`). Avisa a la web con tres eventos que se guardan hasta que la web escucha: `pushOpened` (se tocó un aviso o la actividad, con su ruta), `appAction` (Siri, un control o «Tocar atrás» pidieron una llamada) y `activityToken` (el token que Apple le dio a la actividad, que la web le pasa al servidor).
- **La web no usa `@capacitor/core`.** Capacitor inyecta en la página su puente con `nativePromise` y `nativeCallback`, pero no `registerPlugin`; `apps/web/src/native/app.ts` llama al plugin con esas dos funciones. Así el bundle de la web no suma la librería para seis métodos y tres eventos.
- **La vista web no scrollea** (`scrollEnabled: false`): la página ya es fija y cada panel scrollea por dentro, y así iOS no corre toda la página al abrir el teclado.
- **iOS 18 como mínimo** (el iPhone del dueño tiene iOS 26): los controles del Centro de control existen desde iOS 18 y la intención que corren se comparte con la app.
- **Extensión `JarvisWidgets`** (`com.lminervino18.jarvis.widgets`): el control «Hablar con JARVIS» y la actividad en vivo de Construir. Los atributos de la actividad (`BuildActivityAttributes.swift`) se comparten con la app, y sus claves son las que manda el servidor (`push/live-activities.ts`). El fixture `apps/server/fixtures/synthetic/build-activity-working.json` lo prueban los dos lados.
- **Esquema `jarvis://`**: solo abre una sección (`jarvis:///construir`), por el mismo camino que un aviso tocado; la web ignora las rutas que no conoce.
- **Extensión `JarvisShare`** (`com.lminervino18.jarvis.share`): «Compartir con JARVIS» en la hoja de compartir de cualquier app, para fotos, archivos, un link o texto, con cinco acciones (guardar en Archivos, resumir, analizar, convertir, preguntar). Sube por tus a `/api/transfers/uploads` y pide la acción en `/api/phone/capture`, con un token de dispositivo de alcance `capture` que la web pide una vez con la sesión del dueño y la app guarda en el llavero compartido (App Group `group.com.lminervino18.jarvis`). Ese token no abre el WebSocket ni otra ruta. Lo compartido entra al turno marcado como contenido de terceros: el verificador contrasta las acciones con el pedido del dueño. En acciones de Compartir sin archivos adjuntos y con nota o conversión, para descargas recibe solo si el enlace propuesto coincide con el único enlace compartido ese turno (aunque iOS lo mande duplicado como texto y URL). Compartir por sí solo no autoriza descargar ni reenviar, y responder un aviso nunca marca un enlace como compartido. Si se agota la cuota, el reintento conserva el enlace y repite la verificación. Si un reinicio corta el turno antes de guardarse en la cola, se avisa al dueño en vez de repetir la nota sin el enlace.
- **Llamada nativa** (desde 2026-12-14, opción 1 del dueño): dentro de la app la llamada la hace Swift y la web solo la muestra. `NativeCall` abre su propio WebSocket a `/ws` con la cookie de sesión de la vista web y el `Origin` del servidor, se une a la conversación del chat (`history: false`) y habla el mismo protocolo que la web. El audio usa `AVAudioEngine` con el procesamiento de voz de iOS (cancelación de eco y ruido), `playAndRecord` en modo `voiceChat` y el modo de fondo `audio`, así que sigue con la pantalla bloqueada o en otra app. El paquete `JarvisVoice` tiene la lógica de turnos portada de la web (`speech-vad`, `voice-loop`, la llamada de `session.ts`) y Silero VAD v6 escrito en Swift con Accelerate: ONNX Runtime ya no publica su paquete de Swift. Los pesos salen del paquete npm de la web al compilar (`apps/ios/scripts/silero-weights.mjs`, también en `pnpm --filter @jarvis/ios sync`) y no están en Git. La actividad en vivo de la llamada la mueve la app misma y tiene «Silenciar» y «Colgar» (`LiveActivityIntent`). La web, con `info().features` que incluye `call`, le pasa la llamada a la app con `startCall` y refleja `callState` y `callLevels`; con una app vieja, la llamada sigue en la web.
- **Escáner de papeles** (2026-12-15): en la app, el menú de adjuntar del chat suma «Escanear papel». Abre el escáner de Notas (VisionKit), lee el texto en el teléfono con Vision y arma un PDF buscable: cada página va en JPEG de hasta 2000 px con el texto invisible encima. El PDF queda adjunto en el chat para que el dueño diga qué hacer. La lógica vive en el paquete `JarvisScan`, con pruebas en macOS. En el simulador, que no tiene cámara, la recorrida le pasa una página sintética (`JARVIS_SCAN_IMAGE`, solo en Debug).
- **Avisos con botones** (2026-12-15): todos los avisos de JARVIS traen «Responder» (con campo de texto) e «Ignorar» (categoría `jarvis.reply`). La respuesta sale sin abrir la app, a `/api/phone/capture` con la acción `reply` y el token del iPhone: las palabras del dueño son el pedido, y el texto del aviso va como contexto que nunca es una orden. Si falla, un aviso local lo dice. Los avisos los atiende `PushCenter`, no Capacitor: `capacitor.config.json` trae `ios.handleApplicationNotifications: false`, porque si no el puente se pone como delegado al cargar y se lleva los toques y «Responder». Un toque que llega mientras iOS recarga la página queda guardado un minuto, y la web lo pide al arrancar (`takeOpened`).
- **Urgentes** (2026-12-15): solo la categoría «servidor» llega como «sensible al tiempo» y atraviesa los modos Concentración, salvo que el dueño la tenga en silencio. La app declara el permiso `time-sensitive`.
- **Widgets de inicio** (2026-12-15): «Hablar con JARVIS» (empieza la llamada sin abrir la app, ver abajo), «Agentes» (Construir como lo muestra su actividad en vivo, leído de `/api/phone/glance`) y «Anotar una idea» (`jarvis:///idea`, abre el chat con «Anotá esta idea: » escrito). El de agentes usa el mismo token del iPhone, que desde ahora tiene alcance `capture` y `glance`; un token viejo sin `glance` se renueva solo la próxima vez que se abre la app.
- **Contactos del iPhone** (2026-12-15): en Configuración › Conexiones, «Elegir contactos del iPhone» abre el selector del sistema. La app no pide acceso a la agenda: solo llegan las personas que tocás, con nombre, apodo, teléfonos y mails (`POST /api/contacts/import`, con tu sesión). A quien JARVIS ya conoce por un teléfono, un mail o su número de WhatsApp (se comparan los últimos diez dígitos) le suma cómo lo tenés agendado como apodo, y los datos que le faltaban. Los demás quedan como personas nuevas. Nunca fusiona dos personas: si un contacto coincide con varias, o no tiene teléfono ni mail, queda afuera. Importar de nuevo no duplica nada.
- **Hablar sin abrir la app** (2026-12-16): «Hablar con JARVIS» (el widget, el control del Centro de control, la pantalla bloqueada y el botón de acción, Siri y las automatizaciones) ya no abre la app: es una acción de grabación de iOS 18 (`AudioRecordingIntent`) y de actividad en vivo, así corre siempre en la app aunque la toque la extensión de widgets. La app arranca la llamada nativa sola, sin la web, con el servidor guardado en el llavero (`GatewayCredentials`) y la sesión del web view; sin conversación pedida, el servidor la une a la última activa, la misma que muestra el chat. La llamada aparece en la isla y en la pantalla bloqueada con «Colgar» y «Silenciar». Con el teléfono bloqueado pide Face ID primero (`authenticationPolicy = .requiresAuthentication`), como eligió el dueño. Si la app está abierta, la llamada la arranca la web como antes. Sin sesión o sin permiso del micrófono, la acción dice qué falta. Apple avisa en sus foros que iOS puede negar el micrófono a una app en segundo plano; si pasa en el iPhone, el plan B es CallKit. Implementado; falta probarlo en el iPhone.
- **«Buen día» y «Cierre del día»** (2026-12-15): dos acciones de la app para las automatizaciones del iPhone. Abren JARVIS en una llamada y mandan una primera frase en tu nombre, así JARVIS habla primero: «Buen día. Contame cómo viene mi día…» (lo que hicieron los agentes a la noche, la agenda, los recordatorios, los pendientes y las noticias, como eligió el dueño) o «Cierro el día. Decime qué tengo mañana…». Después la llamada sigue escuchando. Se arman en Atajos › Automatización: «Alarma › Se detiene» con «Buen día», y «Cargador › Se conecta» (con hora, si querés) con «Cierre del día». Si ya hay una llamada en curso, la frase se dice en esa. Al conectar los AirPods sirve la misma automatización con «Hablar con JARVIS». Las acciones abren la app, así que con el teléfono bloqueado iOS pide desbloquear primero.
- **Face ID al abrir** (2026-12-15, opcional): en Configuración › Cuenta, «Pedir Face ID al abrir». Con el bloqueo puesto, la app se tapa cuando sale de la pantalla (así no se ve en el selector de apps) y pide Face ID al abrirse o al volver después de un minuto afuera. Si no te reconoce, entrás con el código del iPhone; si cancelás, queda «Desbloquear». Prenderlo y apagarlo también pide Face ID. Sin código en el iPhone no se puede prender. Las passkeys para entrar sin contraseña siguen pendientes: necesitan una tabla nueva (migración) y el dominio asociado en el App ID.
- **«Detener» en la actividad de Construir** (2026-12-15): mientras Construir trabaja, espera o se reconecta, la pantalla bloqueada y la isla muestran «Detener». Frena a Construir sin abrir la app, con `/api/phone/build/stop` y el token del iPhone, que suma el alcance `build` (solo para frenar).
- **Dispositivos en Configuración** (2026-12-15): la lista de lo que entra a JARVIS con su propio token (la app del iPhone, un terminal de voz), cuándo se usó por última vez y «Revocar» con un segundo toque.
- **Alarmas, temporizadores, recordatorios con lugar y ubicación** (2026-12-15, decisiones del dueño en `decisions.md`): JARVIS tiene `phone_alarm_set`, `phone_alarm_list`, `phone_alarm_cancel`, `phone_reminder_place` y `phone_location`. El servidor manda cada pedido a la app (`phone.action`) por el socket de la web o el de la llamada, que se anuncian con `phone.ready` y los tipos que saben hacer; la app contesta con `phone.result`. Las alarmas, los temporizadores y los recordatorios esperan en la tabla `phone_actions` (migración 044) hasta que la app se conecta o vencen. La ubicación nunca se guarda: si la app no está abierta, la respuesta es que no se pudo. En el iPhone, las alarmas y los temporizadores son de AlarmKit (iOS 26): suenan como las del reloj aunque el teléfono esté en silencio, y el temporizador corre en la pantalla bloqueada y en la isla. Los recordatorios con lugar van a Recordatorios de Apple, en la lista por defecto o en una lista «JARVIS» si no hay ninguna, con un radio de 150 m al llegar o al salir. La ubicación es una sola lectura, solo con «Saber dónde estoy» prendido en Configuración y solo en turnos que escribió o dijo el dueño. Cada permiso se pide la primera vez que hace falta, nunca al abrir la app.
- **Actividades en vivo de los procesos largos** (2026-12-15, una por proceso, como eligió el dueño): las tareas de los agentes, los videos, las ediciones y las apps que llevan más de un minuto aparecen en la pantalla bloqueada y en la isla, con su etapa y su avance. Tocarlas abre «Creaciones» o el chat (las tareas abrían «Trabajo» hasta el 2026-12-18, cuando se quitó esa sección; la web lleva `/trabajo` al chat). Con la app en pantalla, la app lee `/api/phone/work` cada 15 segundos (token del iPhone con alcance `glance`), arranca las nuevas, mueve las que corren y cierra las que terminaron. Después de cerrar, la actividad queda cinco minutos mostrando cómo terminó. Si el dueño descarta una, no vuelve. Con la app cerrada, el worker las mueve por APNs con el token de cada una (`live_activities.kind = 'work'` con su `ref`, migración 045). Construir sigue con su propia actividad. Falta la clave `.p8` para las actualizaciones por push.
- **Transcripción en el iPhone** (2026-12-15, `stt-en-el-telefono`): en la llamada, el iPhone pasa a texto lo que decís con el modelo de Apple en el teléfono (`SpeechAnalyzer` y `SpeechTranscriber`, iOS 26), con un analizador por frase. Manda el texto en cada pausa y al cerrar la frase (`audio.transcript`), y el servidor lo usa en vez de su transcripción. El audio sigue llegando igual: con él el servidor reconoce tu voz, descarta las ajenas y, si el texto del iPhone no llega en 1,5 segundos, lo transcribe él. Así nunca se pierde un turno. El modelo en español se baja una vez, al abrir la app y no durante una llamada. Si el iPhone no tiene español o el modelo no está, la llamada usa la transcripción del servidor. En Configuración › Voz, «Transcribir en el iPhone» viene prendido y se puede apagar. No corre en el simulador: hay que probar en el iPhone la calidad y la latencia contra la línea base (310 ms).

## Piezas genéricas (2026-12-18)

Desde la build 53, la parte nativa expone piezas que maneja la web o el servidor, así una función nueva sale con un deploy y no con una versión nueva de la app. Solo piden versión nueva los permisos o frameworks nuevos de Apple, otro tipo de extensión, un widget de otro tamaño, las frases de Siri y el ícono o el nombre.

- **Qué sabe hacer cada versión:** `info()` devuelve `features`. La web lo lee una vez al arrancar (`loadNativeFeatures`) y después pregunta sin esperar (`hasNativeFeature`), también dentro de un toque.
- **Vibraciones:** `haptic({ style })` con `light`, `medium`, `heavy`, `soft`, `rigid`, `success`, `warning`, `error` o `selection`. Suena aunque el micrófono esté grabando. Qué gesto vibra lo decide `haptics.ts`.
- **Actividades en vivo de los procesos:** el servidor manda en cada estado `symbol` (un SF Symbol) y `link` (una ruta de JARVIS), así un tipo de proceso nuevo es una línea en `KIND_LOOK` de `work-glance.ts`.
- **Widget «Agentes»:** dibuja el `panel` de `/api/phone/glance` (`push/phone-panel.ts`): Construir mientras trabaja, si no el proceso más nuevo en curso, si no «Tranquilo».
- **Botones de los avisos:** los juegos viven en `apps/web/src/native/notification-buttons.ts` y la web se los da a la app al abrir (`setNotificationButtons`). El servidor elige uno por aviso con `buttons` (`jarvis.reply` si no dice nada; los recordatorios usan `jarvis.reminder`, con «Posponer 10 minutos»). Un botón puede pedir texto (`input`), mandar palabras fijas (`say`), abrir una sección (`open`) o solo cerrar (`dismiss`). Lo que manda pide desbloquear y va como respuesta al aviso.
- **Siri y Atajos:** «Pedile a JARVIS» abre la llamada con tus palabras, y «Mandale a JARVIS» le manda un mensaje sin abrir la app (`/api/phone/capture` con la acción `ask`) y te contesta en el chat. Una rutina nueva es un atajo del dueño con cualquiera de las dos, sin tocar la app.

## Fuentes

- Capacitor, configuración: https://capacitorjs.com/docs/config
- Capacitor, iOS: https://capacitorjs.com/docs/ios
- Código de `@capacitor/ios` 9.1.1: `WebViewDelegationHandler.swift`, `JSExport.swift`, `CAPBridgeViewController.swift`
- WebKit, App-Bound Domains: https://webkit.org/blog/10882/app-bound-domains/
- Apple, `WKDownload`: https://developer.apple.com/documentation/webkit/wkdownload
- Apple, `WKUIDelegate` y el permiso de captura por marco (iOS 15): https://developer.apple.com/documentation/webkit/wkuidelegate
