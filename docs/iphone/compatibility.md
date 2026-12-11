# Qué permite el iPhone: web, Atajos y app nativa (investigado 2026-12-11)

Verificado contra fuentes oficiales: WebKit, Apple Support y la base de compatibilidad de MDN (`mdn/browser-compat-data`, leída el 2026-12-11). Donde las fuentes no alcanzan, se marca *no verificado* y se prueba en el teléfono (`testing.md`).

**Contexto de versiones.**
- iOS 27 salió en septiembre de 2026. Safari 27 trae 58 funciones nuevas y ninguna para apps de inicio.
- El dueño seguía en iOS 26.6.1 el 2026-11-21.
- Todo lo marcado iOS 27 requiere actualizar.

Estados de la tabla: **confirmado**, **limitado** (anda con condiciones), **no verificado**, **imposible**.

## Web y app instalada

| Función | iOS mín. | App instalada | App cerrada | Bloqueado | Estado | Fuente |
| --- | --- | --- | --- | --- | --- | --- |
| Web Push | 16.4 | sí | sí | sí | confirmado (en uso) | WebKit 13878 |
| Declarative Web Push (sin service worker, con badge) | 18.4 | sí | sí | sí | confirmado | WebKit 16535, 16574 |
| `navigate` en avisos | 18.5 | sí | sí | — | confirmado | MDN BCD |
| `notificationclick` y opción `data` | — | — | — | — | no verificado (BCD dice no) | MDN BCD |
| Reemplazar avisos por `tag` | — | — | — | — | imposible (también en Declarative: WebKit 319860) | MDN BCD, WebKit bug 319860 |
| Botones de acción y respuesta en el aviso | — | — | — | — | imposible | MDN BCD, Apple Forums 726793 |
| Imagen o ícono propio en el aviso | — | — | — | — | imposible (usa el ícono de la app) | MDN BCD |
| Avisos sensibles al tiempo o críticos | — | — | — | — | imposible (no existe en la API web) | — |
| Avisos en Apple Watch | 16.4 | sí | sí | sí | confirmado | WebKit 13878 |
| Filtrado por modos de concentración | 16.4 | sí | sí | sí | confirmado | WebKit 13878 |
| Badging API (número en el ícono) | 16.4 | sí, con permiso de avisos | — | — | confirmado | MDN BCD |
| Screen Wake Lock | 18.4 | sí | — | — | confirmado | WebKit 16574 |
| Micrófono con la app en fondo o bloqueado | — | — | — | — | imposible en apps instaladas | WebKit 239602, 236509 |
| Reproducir audio con la pantalla bloqueada | — | — | — | — | limitado e inestable | WebKit 198277, Apple Forums 762582 |
| Media Session (metadatos y controles) | 15 | — | — | — | limitado (aparece de forma inconsistente) | MDN BCD, reportes |
| `setMicrophoneActive`, acción togglemicrophone | 18.4 | — | — | — | confirmado | WebKit 16574 |
| Eventos `mute`/`ended` de la pista, `AudioContext` `interrupted` | 11 | — | — | — | confirmado | MDN BCD |
| `navigator.audioSession.type` | 16.4 | — | — | — | no verificado en la práctica | MDN BCD |
| Cancelación de eco | — | — | — | — | confirmado en el teléfono del dueño | `client audio` |
| Supresión de ruido y control de ganancia | — | — | — | — | imposible en Safari iOS | `client audio` |
| Vibration API | — | — | — | — | imposible | MDN BCD |
| Háptico con `<input switch>` dentro de un toque | 18 | — | — | — | confirmado (en uso) | `apps/web/src/haptics.ts` |
| Web Share, enviar archivos | 14 | — | — | — | confirmado (en uso) | MDN BCD |
| Web Share Target, recibir desde Compartir | — | — | — | — | imposible | MDN BCD, WebKit bug 194593 |
| Manifest `shortcuts`, `file_handlers`, `protocol_handlers`, `launch_handler` | — | — | — | — | imposible | MDN BCD |
| Background Sync, Periodic Sync, Background Fetch | — | — | — | — | imposible | MDN BCD |
| Geolocalización en segundo plano | — | — | — | — | imposible (solo con la app abierta) | — |
| Web NFC, Battery API, Network Information | — | — | — | — | imposible (se reemplazan con Atajos) | MDN BCD |
| Contact Picker | — | — | — | — | imposible (solo detrás de un flag) | MDN BCD |
| Passkeys / WebAuthn con Face ID | 16 | — | — | — | confirmado en Safari; en la app instalada no verificado | Apple, MDN BCD |
| `signalUnknownCredential` | 26 | — | — | — | confirmado | MDN BCD |
| View Transitions | 18 | — | — | — | confirmado | MDN BCD |
| «Agregar a inicio» abre como app | 26 | — | — | — | confirmado | WebKit 16993 |

## Atajos y Siri

| Función | iOS mín. | Sin intervención | Bloqueado | Estado | Fuente |
| --- | --- | --- | --- | --- | --- |
| «Oye Siri, <nombre del atajo>» | todas | sí | sí, con acciones que no abren apps | confirmado | Apple Support |
| Botón de acción → atajo | 15 Pro y posteriores | sí | sí | confirmado | Apple |
| Centro de control y pantalla bloqueada → atajo | 18 | sí | sí | confirmado | Apple |
| Doble o triple toque atrás → atajo | todas | sí | no | confirmado | Apple |
| Widget de Atajos (tamaño XL en iOS 27) | todas | sí | — | confirmado | Apple Support 149045 |
| Atajos en Apple Watch y CarPlay | todas | sí | — | confirmado | Apple |
| Obtener contenido de URL (HTTP con headers y JSON) | todas | sí | sí | confirmado | Apple Support |
| «Leer texto» con el teléfono bloqueado | — | — | con fallas reportadas | limitado | Apple Discussions 256072200 |
| Automatizaciones sin preguntar: hora, alarma, sueño, llegar, salir, CarPlay, correo, mensaje, transacción, Wi-Fi, Bluetooth, entrenamiento, NFC, app, modo avión, No molestar, bajo consumo, batería, cargador, reconocimiento de sonido | 17 | sí, con «Ejecutar al instante» | según la acción | confirmado (lista de la guía de iOS 27) | Apple Support apdfbdbd7123 |
| Automatización por notificación recibida | 27 | — | — | solo de News: no sirve para JARVIS | Apple Support 149045 |
| Automatización por captura de pantalla o teclado | 27 | no aclarado | — | no verificado | Apple Support 149045 |
| Leer Salud en una automatización | todas | — | falla bloqueado («Protected health data is inaccessible») | limitado | Automators, Reddit |
| Wallet / transacción (comercio y monto) | 17 | sí | sí | limitado (valores vacíos y timeouts reportados) | Apple Forums 765516, 797233 |
| Use Model (Apple Intelligence o ChatGPT) | 26, con Apple Intelligence | sí | — | confirmado; con límites diarios | Apple Support tpg3vrvwmclv |
| Siri con IA | 27, beta | — | — | solo inglés: no sirve todavía | Apple Support 149045 |
| Guardar datos entre ejecuciones (Store Content) | 27 | sí | — | confirmado | Apple Support 149045 |
| Automatizaciones dentro de un atajo compartido | 27 | — | — | confirmado (en 26 hay que crearlas a mano) | Apple Support 149045 |
| Compartir un atajo por link de iCloud | todas | — | — | confirmado | Apple Support apdf01f8c054 |
| Preguntas de importación (pedir el token al instalar) | todas | — | — | confirmado | Apple Support apdf330fd3a0 |
| Instalar un archivo `.shortcut` | todas | — | — | solo firmado: `shortcuts sign` en una Mac, o Cherri + HubSign sin Mac | Apple, github.com/electrikmilk/cherri |
| Abrir la app instalada desde un atajo (`webapp://`) | 26 | — | — | no verificado (reporte de la comunidad) | Glide community |
| Anunciar notificaciones de apps web en AirPods | 15 | sí | sí | no verificado | Apple Support 102536 |
| Suscripción de calendario ICS | todas | sí | sí | confirmado | función estándar de Calendario |

## Imposible sin app nativa

Con la app privada firmada por la empresa (`native.md`), todo esto pasa a ser posible, con los límites de la sección siguiente:

- palabra de activación propia («JARVIS») sin pasar por Siri;
- llamada con la pantalla bloqueada o en segundo plano (CallKit, audio en background);
- Live Activities y Dynamic Island;
- widgets propios de la app;
- botones y respuesta rápida en los avisos;
- avisos críticos o sensibles al tiempo;
- geovallas y ubicación en segundo plano;
- HealthKit en segundo plano;
- app de Apple Watch;
- extensión de Compartir con interfaz propia;
- App Intents, es decir frases de Siri sin decir el nombre del atajo.

## Con la app nativa

Investigado el 2026-12-11 sobre la documentación de Apple, WWDC25 y WWDC26. «A probar» quiere decir que se confirma en el iPhone del dueño.

| Función | iOS mín. | Límites reales | Estado |
| --- | --- | --- | --- |
| Micrófono en segundo plano (llamada) | 16 | Con `AVAudioSession` nativa y modo de audio en segundo plano; tiene que empezar con la app abierta. La vista web no sirve: WebKit suspende el JavaScript y corta la captura en segundo plano (WebKit 233419, 241480; foros 689182, 698961) | confirmado |
| Extensión de Compartir | 8 | Unos 120 MB de memoria: los archivos grandes se copian al App Group y se suben con `URLSession` en segundo plano | confirmado |
| Subida larga con progreso del sistema (`BGContinuedProcessingTask`) | 26 | La empieza el usuario; iOS muestra el progreso | confirmado |
| Widgets | 14 (botones 17) | Refresco con cupo; desde iOS 26, push de widgets (`apns-push-type: widgets`) también con cupo | confirmado |
| Actividades en vivo y Dynamic Island | 16.1 | 8 h activas y hasta 12 h en la pantalla bloqueada; cupo de actualizaciones de prioridad 10 y de push-to-start | confirmado |
| Controles del Centro de control, pantalla bloqueada y botón de acción | 18 | El botón de acción, desde iPhone 15 Pro | confirmado |
| App Intents y frases de Siri | 16 | La Siri nueva con IA está en beta y en inglés; en español, frases fijas | confirmado |
| Intents largos con progreso (`LongRunningIntent`) | 27 | Progreso como actividad en vivo con botón para detener | confirmado (WWDC26) |
| Botones y respuesta en los avisos | 10 | `authenticationRequired` para aprobar | confirmado |
| Avisos sensibles al tiempo | 15 | No necesitan permiso de Apple; los críticos sí y son para salud o seguridad | confirmado |
| Alarmas propias (AlarmKit) | 26 | Necesita `NSAlarmKitUsageDescription`; reportes de alarmas tardías con el teléfono bloqueado en 26.x | limitado |
| Cámara desde la pantalla bloqueada (`LockedCameraCapture`) | 18 | Sin red dentro de la extensión | a probar |
| Inteligencia visual (`IntentValueQuery`) | 26 | Solo iPhone con Apple Intelligence | a probar |
| Transcripción en el teléfono (`SpeechAnalyzer`) | 26 | Español según reportes de terceros; no en el simulador ni en algunos modelos | a probar |
| Modelo en el teléfono (Foundation Models) | 26 | Solo con Apple Intelligence; idioma a confirmar | a probar |
| CarPlay para apps de voz conversacional | 26.4 | Permiso de Apple; sin palabra de activación y sin texto | requiere Apple |
| Passkeys dentro de la app | 16 | Dominio asociado `webcredentials` | confirmado |
| Palabra de activación propia siempre escuchando | — | iOS no la permite a terceros | imposible |
| Leer mensajes o avisos de otras apps | — | iOS no lo permite; solo lo que el dueño comparte | imposible |
| Audios de voz de WhatsApp por Compartir | — | WhatsApp no los exporta; fotos, videos y documentos sí | imposible |

## Fuentes

- WebKit, Web Push for Web Apps on iOS and iPadOS: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- WebKit, Meet Declarative Web Push: https://webkit.org/blog/16535/meet-declarative-web-push/
- WebKit, Safari 18.4: https://webkit.org/blog/16574/webkit-features-in-safari-18-4/
- WebKit, News from WWDC25: https://webkit.org/blog/16993/news-from-wwdc25-web-technology-coming-this-fall-in-safari-26-beta/
- WebKit, News from WWDC26: https://webkit.org/blog/17967/
- WebKit bugs: https://bugs.webkit.org/show_bug.cgi?id=319860, https://bugs.webkit.org/show_bug.cgi?id=239602, https://bugs.webkit.org/show_bug.cgi?id=236509, https://bugs.webkit.org/show_bug.cgi?id=194593
- MDN browser-compat-data: https://github.com/mdn/browser-compat-data
- Apple, novedades de Atajos en iOS 27: https://support.apple.com/en-us/149045
- Apple, automatizaciones: https://support.apple.com/guide/shortcuts/apd690170742/ios y https://support.apple.com/guide/shortcuts/apdfbdbd7123/ios
- Apple, compartir atajos: https://support.apple.com/guide/shortcuts/apdf01f8c054/ios
- Apple, preguntas de importación: https://support.apple.com/guide/shortcuts/apdf330fd3a0/ios
- Apple, Apple Intelligence en Atajos: https://support.apple.com/guide/shortcuts/tpg3vrvwmclv
- Apple, Anunciar notificaciones: https://support.apple.com/102536
- Cherri: https://github.com/electrikmilk/cherri
- Apple, ActivityKit: https://developer.apple.com/documentation/activitykit
- Apple, WidgetKit: https://developer.apple.com/documentation/widgetkit
- Apple, App Intents: https://developer.apple.com/documentation/appintents
- Apple, AlarmKit: https://developer.apple.com/documentation/alarmkit
- Apple, LockedCameraCapture: https://developer.apple.com/documentation/lockedcameracapture
- Apple, BGContinuedProcessingTask: https://developer.apple.com/documentation/backgroundtasks/bgcontinuedprocessingtask
- Apple, SpeechAnalyzer: https://developer.apple.com/documentation/speech/speechanalyzer
- Apple, Foundation Models: https://developer.apple.com/documentation/foundationmodels
- Apple, UserNotifications: https://developer.apple.com/documentation/usernotifications
- Apple, CarPlay: https://developer.apple.com/carplay/
- Apple, sesiones de WWDC26 sobre App Intents (LongRunningIntent, CancellableIntent): https://developer.apple.com/videos/
- WebKit bugs de audio en segundo plano: https://bugs.webkit.org/show_bug.cgi?id=233419, https://bugs.webkit.org/show_bug.cgi?id=241480
- Apple Developer Forums 689182 y 698961 (micrófono de `WKWebView` en segundo plano)
- WhatsApp, compartir archivos: https://faq.whatsapp.com/
- Reportes de comunidad citados: Apple Developer Forums 726793, 762582, 765516 y 797233; Apple Discussions 256072200; talk.automators.fm («Get Workouts from Health Not Working When iPhone Locked»); community.glideapps.com («iOS 26 beta: Opening an installed web-app»).
