# Decisiones del iPhone

## Marco (decisiones del dueño)

- **2026-12-11, tarde.**
  - Se suma una app privada para el iPhone, firmada con la cuenta Apple Developer de su empresa, con autorización. No va a la App Store ni se vende.
  - La web instalada se mantiene. Web y app son una sola JARVIS: todo cambio aplica a ambas salvo que se diga lo contrario.
  - Swift solo para capacidades nativas; la interfaz no se reescribe.
  - El dueño decide cómo usar JARVIS; las decisiones técnicas se toman sin consultarle, salvo costos, credenciales de la empresa, cambios de seguridad sensibles y acciones irreversibles.
- **2026-12-11.**
  - Nada pesado en el VPS; lo pesado va a servicios externos.
  - Las imágenes de CI quedan públicas.
- **2026-11-25.** Una sola sesión de conversación continua, que da la continuidad entre Siri, la app y los dispositivos.
- **2026-11-08.**
  - Alarmas y temporizadores por Atajos, y llamadas por `tel:` con un toque del dueño.
  - Integraciones nuevas como herramientas del MCP `jarvis`, nunca un MCP de terceros.

## Selección del dueño (2026-12-11)

Exportada desde la página de decisiones; el detalle completo vive en su base (`decisions`, `prefs`, `answers`).

**Contexto.**
- iPhone 15, no Pro, con iOS 27: tiene Dynamic Island, pero no botón de acción ni Apple Intelligence.
- Auriculares que no son AirPods; reloj Android; sin Apple Watch, CarPlay ni Mac.
- Prioridades: hablarle desde cualquier lado, compartirle cosas y ver lo que hacen los agentes.
- Llamadas: «se corta, escucha mucho el fondo y piensa que le estoy hablando».
- Versiones nativas de la app: se firman solas cuando el revisor aprueba.

**Sí.**
- Hablar: `boton-accion` (abre la llamada), `llamada-en-segundo-plano` (conversación continua, sigue en el fondo, respuestas habladas y escritas).
- Compartir: `compartir-con-jarvis` (modo C con resumir, analizar, guardar en Transferencias, adjuntar a la conversación y convertir; destino por defecto Transferencias), `escaner-documentos`, `camara-bloqueada`.
- Avisos: `avisos-inteligentes`, `avisos-con-botones` (abrir, responder, ignorar), `avisos-urgentes` (solo servidor caído).
  - Por categoría: aprobaciones, recordatorios y WhatsApp urgentes; agentes, creaciones, descargas y servidor al instante; estudios de chats nunca. Desde el 2026-12-14 cada categoría se cambia en Configuración › Notificaciones. La categoría de clientes (leads) se quitó el 2026-12-18 con la búsqueda de clientes.
  - Contenido completo con el teléfono bloqueado; solo por la app del iPhone; número del ícono = aprobaciones pendientes; sin horario de silencio.
- Pantallas: `widgets-inicio` (hablar, agentes, guardar una idea), `widgets-bloqueo` (agentes, llamada), `actividades-en-vivo` (Construir y agentes, creaciones y la llamada; etapa, progreso medible, tiempo y detener; tocar abre la tarea).
- Automatizaciones: `buen-dia` (agentes de la noche, pendientes y noticias; hablado y escrito), `cierre-del-dia` (hablado), `airpods-conectar` (opcional).
- Productividad: `alarmas-reales`, `recordatorios-apple`, `spotlight`, `leads-que-valen` (quitada el 2026-12-18 con la búsqueda de clientes), `agenda-en-calendario` (un calendario propio, conectado del todo y agendado hablando).
- Personal y dispositivos: `ubicacion-puntual`, `contactos`, `salud-en-resumen`, `esp32-bluetooth`.
- Voz: `audio-nativo` (interrumpirlo hablándole encima), `voz-mas-rapida`, `stt-en-el-telefono`.
- Seguridad: `face-id` para entrar.

**No.** `siri`, `contexto-trabajo-personal`, `modo-auto`, `llegar-a-casa`, `nfc-botones`, `gimnasio`, `gastos-apple-pay`, `apple-watch`, `carplay-voz`, `casa-homekit`.

**Interpretaciones** (el dueño puede corregirlas):
- `boton-accion`: el iPhone 15 no tiene botón de acción. La llamada se abre desde un control del Centro de control, de la pantalla bloqueada y con «Tocar atrás» (Accesibilidad), que corre una acción de la app.
- `modelo-local`: Foundation Models necesita Apple Intelligence; el iPhone 15 no lo tiene. Fuera del plan.
- `capturas-a-jarvis`: la inteligencia visual también necesita Apple Intelligence. Queda la captura compartida con JARVIS, que ya cubre `compartir-con-jarvis`.
- `airpods-anuncian`: no usa AirPods y eligió que no le lean nada. Fuera del plan.
- `agentes-por-siri` y `voz-jarvis-en-siri`: dijo que no a Siri. Queda la parte de la isla, cubierta por `actividades-en-vivo`.
- `llegar-a-casa`: marcó «No me interesa» e «Imprescindible»; vale la decisión.
- `widgets-inicio` y `agenda-en-calendario` no tienen decisión, pero sí preferencias: se toman como sí.
- Urgentes: las categorías urgentes llegan siempre al instante; solo «servidor caído» atraviesa los modos Concentración.

## Decisiones técnicas

Se pueden cambiar si el dueño lo pide.

**App nativa (2026-12-11, tarde)**
- **Capacitor 9 en modo remoto** (`native.md`): carga `https://jarvis.lminervino18.com`, así que la cookie, la verificación de origen y el WebSocket no cambian, y la interfaz se actualiza con el deploy web. Se descartaron SwiftUI completo, React Native o Expo, un `WKWebView` propio, Tauri y Capacitor con la web empaquetada.
- **Filtro propio sobre el puente de Capacitor:** solo el marco principal de JARVIS habla con el código nativo y usa el micrófono; `CapacitorCookies` y `CapacitorHttp` apagados.
- **Las extensiones nativas usan la pasarela del teléfono** con un token de dispositivo en el llavero compartido; el mismo endpoint `/api/phone/step` sirve a los atajos y a las App Intents.
- **Un notificador central** con adaptadores Web Push y APNs y un registro de dispositivos reemplaza el envío actual a todas las suscripciones.
- **Firma separada del código de los agentes:** compilar sin secretos en el repositorio público; firmar en un entorno protegido aparte con aprobación del dueño (`signing.md`). TestFlight interno recomendado sobre Ad Hoc.
- **Instrucciones de los agentes:** una sola fuente, `CLAUDE.md`. Se actualiza cuando el dueño apruebe la arquitectura.

**Atajos y web (2026-12-11)**
- **Compartir desde la web se resuelve con un atajo:** Web Share Target no existe en iOS. En la app, con una extensión.
- **Siri, el botón de acción y las automatizaciones van por un único atajo intérprete** controlado por el servidor. No hay decenas de atajos.
- **La pasarela HTTP reusa los tokens de `devices/`,** con permisos acotados. No se crea otro sistema de auth.
- **El iPhone se expone con herramientas internas** (`phone_queue_action`, `phone_status`), no con un MCP aparte. askew-mcp se descartó: depende de una app en lista de espera.
- **La voz sigue por WebSocket.** WebRTC no mejora lo que limita hoy (la primera respuesta) y suma infraestructura.
- **La agenda llega al iPhone por suscripción ICS:** cero código en el teléfono.

## Pendiente del dueño

**En la página de decisiones** (slug en `README.md`): decisión, plataforma y prioridad por propuesta, las preferencias de cada experiencia y las preguntas de base (modelo de iPhone, iOS, AirPods, Watch, CarPlay, Mac, por qué dejó las llamadas, cómo salen las versiones nuevas de la app).

**Con la empresa** (`signing.md`): la cuenta es individual, así que los pasos de identificadores, certificado y claves los hace su titular.

**Preguntas abiertas:** qué calendario usa hoy (para el calendario propio «conectado del todo») y qué reloj tiene (avisos y sueño en Salud).

## Registro

| Fecha | Decisión | Por qué | Alternativas descartadas |
| --- | --- | --- | --- |
| 2026-12-11 | Investigación y propuestas publicadas | Pedido del dueño | — |
| 2026-12-11 | Corrección: 158 avisos en 30 días, no 175 | Error de suma en la primera versión; confirmado con producción | — |
| 2026-12-11 | App privada con Capacitor remoto; propuestas v2 unificadas para web, app y Atajos | Pedido del dueño: una sola JARVIS con app nativa | SwiftUI completo, React Native o Expo, `WKWebView` propio, Tauri, web empaquetada |
| 2026-12-11 | Selección del dueño registrada; fases reordenadas por sus prioridades | Página de decisiones completa | — |
| 2026-12-11 | Aviso inmediato para pedidos de 80 puntos o más | Solo 5 pedidos pasaron 60 y uno llegó a 80 desde el 27-11 | 60 (el umbral del resumen): sonaría demasiado |
| 2026-12-11 | La agenda pasa a su propia sección | El dueño quiere ver su calendario dentro de JARVIS; estaba escondida en Trabajo | Dejarla como pestaña de Trabajo |
| 2026-12-18 | Se quitan la búsqueda de clientes y la sección Trabajo | Decisión del dueño; la agenda sigue en su sección y sus datos salen de `/api/agenda/calendar` | Mantenerlas |
| 2026-12-11 | Sin sueño en Salud por ahora | La Galaxy Fit3 no funciona con iPhone (Samsung); queda el tiempo en cama | — |
| 2026-12-14 | Con la app instalada, los avisos van solo a la app; la web los recibe si la app no está o Apple dice que se desinstaló | El dueño eligió «solo por la app del iPhone» | Mandar por los dos canales; elegir según el último dispositivo usado |
| 2026-12-14 | La app pide iOS 18 o posterior | Los controles del Centro de control y la pantalla bloqueada necesitan iOS 18; el iPhone del dueño tiene iOS 26 | Mantener iOS 16 con dos versiones de cada intención |
| 2026-12-14 | La web llama al plugin nativo con el puente que inyecta Capacitor, sin `@capacitor/core` | Son cinco métodos y un evento; no vale sumar la librería al bundle de todos | Agregar `@capacitor/core` a `apps/web` |
| 2026-12-14 | Cada categoría de aviso se configura en Configuración › Notificaciones: «Suena», «En silencio» (llega sin sonido ni vibración) o «Nunca» | Pedido del dueño; los valores iniciales son los que eligió el 2026-12-11 | Niveles fijos en el código |
| 2026-12-14 | La actividad en vivo de Construir la arranca la app con cada pedido y la mueve el servidor por APNs; queda abierta mientras espera el plan o hay pedidos en cola | Que se vea el avance con la app cerrada, sin que la app tenga que estar despierta | Actualizarla solo desde la app; arrancarla por push desde el servidor |
| 2026-12-14 | La app registra el esquema `jarvis://` solo para abrir secciones | Tocar la actividad tiene que llevar a Construir | Abrir siempre el chat |
| 2026-12-14 | El share sheet usa un token de dispositivo con alcance `capture`, guardado en el llavero compartido | La extensión no tiene la cookie de la vista web; el token solo sirve para subir y pedir acciones, no para el WebSocket | Compartir la cookie de sesión con la extensión; un token sin alcance |
| 2026-12-14 | La llamada corre entera en la app (Swift) y la web solo la muestra | El dueño eligió la opción 1: hablarle desde cualquier lado, con la pantalla bloqueada y en la isla | Llamada híbrida con el audio en Swift y los turnos en la web |
| 2026-12-14 | Silero VAD v6 escrito en Swift con Accelerate; los pesos se generan al compilar desde el paquete npm de la web | ONNX Runtime ya no publica su paquete de Swift y los pesos no van en Git | ONNX Runtime de un espejo de terceros; detector por volumen |
| 2026-12-15 | Alarmas y temporizadores de verdad con AlarmKit, que JARVIS pone desde la conversación | El dueño eligió «alarmas y temporizadores»; desde iOS 26 una app puede poner alarmas que suenan como las del reloj | Seguir con Atajos (2026-11-08) |
| 2026-12-15 | A Recordatorios de Apple van solo los recordatorios con lugar; los de hora siguen en JARVIS | Elección del dueño: los de hora ya llegan por los avisos de JARVIS | Copiar todos los recordatorios a Apple |
| 2026-12-15 | La ubicación es una sola lectura cuando sirve, con un interruptor en Configuración; sin preguntar cada vez | El dueño da el permiso una vez y no quiere que se lo vuelvan a pedir; nunca se sigue ni se guarda | Preguntar en cada uso; seguimiento continuo |
| 2026-12-15 | Una actividad en vivo por proceso largo (tarea, video, edición o app) | Elección del dueño | Una sola actividad que junte todo |
| 2026-12-15 | La transcripción de la llamada la hace el iPhone, y el audio sigue llegando al servidor | El dueño pidió la nativa. El audio hace falta para reconocer su voz y descartar las ajenas, y para que el servidor transcriba si el texto del iPhone llega tarde | Mandar solo el texto (cualquiera cerca del teléfono valdría como el dueño) |
