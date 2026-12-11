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

**Con la empresa** (`signing.md`): tipo de cuenta, App ID, acceso a TestFlight limitado a la app y una clave APNs limitada a la app.

## Registro

| Fecha | Decisión | Por qué | Alternativas descartadas |
| --- | --- | --- | --- |
| 2026-12-11 | Investigación y propuestas publicadas | Pedido del dueño | — |
| 2026-12-11 | Corrección: 158 avisos en 30 días, no 175 | Error de suma en la primera versión; confirmado con producción | — |
| 2026-12-11 | App privada con Capacitor remoto; propuestas v2 unificadas para web, app y Atajos | Pedido del dueño: una sola JARVIS con app nativa | SwiftUI completo, React Native o Expo, `WKWebView` propio, Tauri, web empaquetada |
