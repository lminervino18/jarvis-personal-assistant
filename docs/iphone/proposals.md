# Propuestas para el iPhone

Generado desde `proposals.json` (la misma fuente que la página de decisiones). Para cambiar una propuesta, editar el JSON y regenerar este archivo.

Estados: implementada y verificada, implementada parcialmente, implementada sin verificar, pendiente, experimental, no viable.

## Matriz

| Prioridad | Propuesta | Clase | Área | Estado | Impacto | Complejidad | Esfuerzo | Depende de |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Un aviso, una sola vez | Quick wins | Comunicación | Implementada parcialmente | alto | baja | S (1 día) | — |
| 2 | Tocar un aviso te lleva al lugar exacto | Quick wins | Comunicación | Implementada sin verificar | alto | baja | S (1–2 días) | — |
| 3 | Llamadas que no se cortan | Quick wins | Voz | Implementada parcialmente | alto | media | S (2 días) | — |
| 4 | Tu agenda de JARVIS en el Calendario del iPhone | Quick wins | Asistente personal | Pendiente | medio | baja | S (1 día) | — |
| 5 | Avisos inteligentes | Quick wins | Comunicación | Pendiente | alto | media | M (3 días) | avisos-al-lugar-exacto |
| 6 | Sección Integración iPhone con asistente de instalación | Quick wins | Plataforma | Implementada parcialmente | medio | media | M (2 días) | — |
| 7 | Pasarela del teléfono | Mejoras estructurales | Plataforma | Implementada parcialmente | alto | alta | L (5–7 días) | — |
| 8 | Un solo atajo «JARVIS» | Mejoras estructurales | Asistente personal | Pendiente | alto | media | M (3 días) | pasarela-telefono |
| 9 | Compartir con JARVIS | Mejoras estructurales | Productividad | Pendiente | alto | media | M (3 días) | pasarela-telefono |
| 10 | Eventos del iPhone | Mejoras estructurales | Automatización | Pendiente | medio | media | M (4 días) | pasarela-telefono |
| 11 | Cola de acciones del teléfono | Mejoras estructurales | Interacción con dispositivos | Pendiente | medio | media | M (3–4 días) | pasarela-telefono, atajo-jarvis |
| 12 | Entrar con Face ID | Mejoras estructurales | Seguridad | Pendiente | medio | media | M (2–3 días) | — |
| 13 | Buen día hablado | Integraciones avanzadas | Asistente personal | Pendiente | alto | media | S (1–2 días) | atajo-jarvis, eventos-iphone |
| 14 | Leads freelance que valen la pena | Integraciones avanzadas | Trabajo | Implementada parcialmente | medio | baja | S (1 día) | avisos-inteligentes |
| 15 | Contexto trabajo / personal | Integraciones avanzadas | Trabajo | Pendiente | medio | media | S (1–2 días) | eventos-iphone, avisos-inteligentes |
| 16 | Etiquetas NFC como botones | Integraciones avanzadas | Interacción con dispositivos | Pendiente | medio | baja | S (1 día) | eventos-iphone |
| 17 | Agentes y Construir desde Siri | Integraciones avanzadas | Gestión de agentes | Pendiente | medio | baja | S (1 día) | atajo-jarvis |
| 18 | Gastos con Apple Pay | Integraciones avanzadas | Finanzas | Pendiente | medio | media | M (2 días) | pasarela-telefono, eventos-iphone |
| 19 | Gimnasio y entrenamientos | Integraciones avanzadas | Salud y deporte | Pendiente | medio | baja | S (1 día) | eventos-iphone |
| 20 | Modo auto (CarPlay) | Integraciones avanzadas | Asistencia contextual | Pendiente | medio | media | S (1–2 días) | atajo-jarvis, eventos-iphone, avisos-inteligentes |
| 21 | Recordatorios por ubicación | Integraciones avanzadas | Productividad | Pendiente | medio | baja | S (1 día) | cola-telefono |
| 22 | Cierre del día al poner a cargar | Integraciones avanzadas | Asistencia contextual | Pendiente | medio | baja | S (1 día) | eventos-iphone |
| 23 | Voz más rápida | Integraciones avanzadas | Voz | Implementada parcialmente | medio | alta | L (4–6 días) | llamadas-estables |
| 24 | La voz de JARVIS dentro de Siri | Experimentales | Voz | Experimental | medio | baja | S (1 día) | atajo-jarvis |
| 25 | Llegar a casa | Integraciones avanzadas | Hogar | Pendiente | bajo | baja | S (1 día) | eventos-iphone, contexto-trabajo-personal |
| 26 | Sesión de audio de llamada | Experimentales | Voz | Experimental | bajo | baja | S (0,5 días) | llamadas-estables |
| 27 | Salud en el resumen | Experimentales | Salud y deporte | Experimental | bajo | media | M (2 días) | eventos-iphone |
| 28 | Capturas de pantalla a JARVIS | Experimentales | Productividad | Experimental | bajo | baja | S (1 día) | compartir-con-jarvis |
| 29 | Los AirPods leen los avisos de JARVIS | Experimentales | Comunicación | Experimental | bajo | baja | S (0 días) | — |
| 30 | Abrir la llamada desde el botón de acción | Experimentales | Interacción con dispositivos | Experimental | bajo | baja | S (0,5 días) | — |
| 90 | Migrar la voz a WebRTC | No vale la pena | Voz | Pendiente | bajo | alta | L (10+ días) | — |
| 91 | Un servidor MCP aparte para el iPhone | No vale la pena | Plataforma | Pendiente | bajo | media | M (3 días) | — |
| 92 | Controles de la pantalla bloqueada para la llamada | No vale la pena | Voz | Pendiente | bajo | baja | S (1 día) | — |
| 93 | Accesos, compartir y archivos desde el manifest | No vale la pena | Plataforma | No viable | bajo | baja | S (0 días) | — |

## Quick wins

### Un aviso, una sola vez (`avisos-sin-duplicados`)

Atar cada suscripción push a un dispositivo con nombre, borrar las que quedaron de instalaciones viejas y mostrarlas en Configuración con un botón para quitar cada una.

- **Utilidad:** Hay 4 suscripciones activas y las 4 son de iPhone: cada aviso sale 4 veces. Si el teléfono todavía tiene instalaciones viejas, te llegan repetidos.
- **Estado:** Implementada parcialmente. push_subscriptions en producción: 4 filas, user agent iPhone, creadas el 22-11, 24-11, 25-11 y 04-12; todas con último envío correcto el 11-12 a las 11:50 y 0 fallas. Ninguna está atada a una sesión o dispositivo.
- **Viabilidad:** Alta. Es lógica del servidor y de Configuración; el registro de push ya existe.
- **iPhone:** iOS 16.4+, app instalada en inicio. Cada reinstalación crea una suscripción nueva porque el almacenamiento de la app es otro.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Borrar una suscripción buena: se mitiga marcando la del dispositivo actual y pidiendo confirmación.
- **Restricciones:** Necesita una migración (columna de dispositivo/sesión en push_subscriptions).
- **Recomendación:** Implementar ya. Antes, confirmá si te llegan avisos repetidos.
- **Referencias:** `apps/server/src/push/subscriptions.ts`, `apps/web/src/pwa/push.ts`, `apps/server/src/push/sender.ts`

### Tocar un aviso te lleva al lugar exacto (`avisos-al-lugar-exacto`)

Mandar el destino con la opción estándar navigate (o como Declarative Web Push) en vez de data.url, y poner el número de pendientes en el ícono con la Badging API.

- **Utilidad:** Hoy un aviso de leads apunta a /trabajo y uno de tarea a su tarea, pero en iPhone probablemente abren siempre el inicio. Con navigate el toque te deja donde hace falta, también para aprobar algo.
- **Estado:** Implementada sin verificar. sw.js guarda el destino en data.url y lo lee en notificationclick. Según la base de compatibilidad de MDN, Safari iOS no soporta la opción data de showNotification ni el evento notificationclick, y sí soporta navigate desde iOS 18.5. Nadie lo probó en tu teléfono.
- **Viabilidad:** Alta. navigate en iOS 18.5+; Declarative Web Push en iOS 18.4+ y además evita la penalidad por push silencioso.
- **iPhone:** iOS 18.5+ para navigate; badge desde iOS 16.4 con permiso de notificaciones.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Bajo: si navigate no está, se mantiene el comportamiento actual.
- **Restricciones:** En iOS no hay agrupación por tag (WebKit 319860), así que agrupar lo hace el servidor (ver avisos inteligentes).
- **Recomendación:** Implementar ya, con una prueba de 2 minutos en el teléfono.
- **Referencias:** `apps/web/public/sw.js`, `apps/web/src/hooks.ts`, https://webkit.org/blog/16535/meet-declarative-web-push/

### Llamadas que no se cortan (`llamadas-estables`)

Mantener la pantalla encendida durante la llamada (Screen Wake Lock), detectar cuando iOS silencia el micrófono (Siri, una llamada, Centro de control) y reabrirlo solo, y registrar por qué termina cada llamada.

- **Utilidad:** Si la pantalla se apaga en medio de una llamada, iOS manda la app al fondo y corta el micrófono: la llamada queda sorda sin avisar. Con esto no se apaga, se recupera sola y por primera vez medimos los cortes.
- **Estado:** Implementada parcialmente. session.ts pide wake lock solo al dictar (líneas 380–410), no en startCall. No hay manejo de los eventos mute/ended de la pista del micrófono ni del estado interrupted del AudioContext; wake() solo reconecta al volver a la vista.
- **Viabilidad:** Alta. Wake lock funciona en apps instaladas desde iOS 18.4; mute/ended desde iOS 11; interrupted es estándar en Safari.
- **iPhone:** iOS 18.4+ para el wake lock. La llamada con pantalla bloqueada sigue siendo imposible.
- **Costo:** 0. **Recursos:** Un poco más de batería con la pantalla encendida durante la llamada.
- **Riesgos:** Batería; se suelta el bloqueo al colgar.
- **Restricciones:** No permite seguir hablando con el teléfono bloqueado: eso solo lo hace una app nativa.
- **Recomendación:** Implementar ya: es la causa más probable de llamadas que mueren solas.
- **Referencias:** `apps/web/src/conversation/session.ts`, `apps/web/src/audio/engine.ts`, `apps/web/src/ui/Conversation.tsx`, `docs/voice-call.md`

### Tu agenda de JARVIS en el Calendario del iPhone (`agenda-en-calendario`)

Publicar la agenda interna como un calendario suscribible (ICS) en una dirección privada con token. Te suscribís una vez desde Ajustes y aparece en Calendario, widgets, pantalla bloqueada, Apple Watch y Siri.

- **Utilidad:** Lo que JARVIS agenda se ve donde ya mirás, sin abrir la app y sin herramientas nuevas en el teléfono.
- **Estado:** Pendiente. La agenda vive en calendar_events (agenda/calendar-store.ts) con recurrencias; no existe ninguna exportación ICS.
- **Viabilidad:** Alta. Es un endpoint GET de solo lectura; iOS refresca las suscripciones solo.
- **iPhone:** Todas las versiones. Solo lectura desde el teléfono.
- **Costo:** 0. **Recursos:** Una consulta liviana cada vez que iOS refresca (cada 15 min a 1 h).
- **Riesgos:** El link expone tu agenda a quien lo tenga: token largo, revocable y rotable.
- **Restricciones:** Los cambios hechos en el iPhone no vuelven a JARVIS (para eso, la cola del teléfono).
- **Recomendación:** Implementar ya. Si usás otro calendario (Google, iCloud), decime cuál y lo sumo como fuente.
- **Referencias:** `apps/server/src/agenda/calendar-store.ts`, `apps/server/src/tools/calendar-tools.ts`

### Avisos inteligentes (`avisos-inteligentes`)

Cada fuente de avisos tiene un nivel: urgente, normal o resumen. No se manda push si estás mirando la app. Horario de silencio con resumen a la mañana. Lo repetido se junta en un solo aviso. Número de pendientes en el ícono.

- **Utilidad:** Hoy todo sale con prioridad alta: 175 avisos en 30 días de 18 fuentes, con picos de 23 en un día. «WhatsApp caído» solo sumó 17. Con esto te interrumpe solo lo que lo vale.
- **Estado:** Pendiente. sender.ts manda todo con urgency high y TTL de 6 h. El outbox de los últimos 30 días: descargas 28, tareas 26, WhatsApp caído 17, código de WhatsApp 15, ediciones 12, videos 12, apps 10, abajo 9, transferencias 8, recordatorios 5 y otros.
- **Viabilidad:** Alta. Todo pasa por el outbox; el hub sabe si hay un cliente conectado.
- **iPhone:** Los modos de concentración ya filtran la app por su cuenta; esto lo complementa del lado del servidor.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Perder algo importante en el resumen: los niveles se pueden cambiar por fuente y lo urgente nunca espera.
- **Restricciones:** La web no puede marcar un aviso como sensible al tiempo ni crítico: los Focus lo silencian igual que a cualquier app.
- **Recomendación:** Implementar después de los dos arreglos de avisos.
- **Referencias:** `apps/server/src/push/sender.ts`, `apps/server/src/worker/outbox.ts`, `apps/server/src/clients/lead-hunter.ts`, `apps/server/src/tasks/task-notifier.ts`

### Sección Integración iPhone con asistente de instalación (`seccion-iphone`)

Una sección que detecta qué soporta este iPhone (instalada, avisos, wake lock, micrófono), prueba un aviso, lista dispositivos y tokens, muestra la última vez que el teléfono habló con el servidor y guía la instalación de atajos paso a paso.

- **Utilidad:** Un solo lugar para saber si todo anda y para revocar algo si perdés el teléfono. No muestra opciones que tu iPhone no soporta.
- **Estado:** Implementada parcialmente. Configuración ya muestra el estado de notificaciones y el botón para activarlas (SettingsSheet). No hay lista de dispositivos ni prueba de aviso.
- **Viabilidad:** Alta. Detección por funciones, no por user agent (Safari 26 congela la versión del sistema en 18_7).
- **iPhone:** Todas.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Ninguno relevante.
- **Restricciones:** La sección se agrega en SECTIONS de SectionNav, nunca como botón de la barra.
- **Recomendación:** Implementar la base junto con los arreglos de avisos y crecerla con cada módulo.
- **Referencias:** `apps/web/src/ui/SettingsSheet.tsx`, `apps/web/src/ui/SectionNav.tsx`, `apps/web/src/pwa/platform.ts`

## Mejoras estructurales

### Pasarela del teléfono (`pasarela-telefono`)

Endpoints HTTP para atajos con tokens por dispositivo, revocables y con permisos acotados: preguntar, mandar contenido, reportar eventos y buscar acciones pendientes. Incluye límite de pedidos, idempotencia y registro de auditoría sin contenido.

- **Utilidad:** Es la base de todo lo de Siri, Compartir y automatizaciones. Atajos no habla WebSocket: necesita HTTP.
- **Estado:** Implementada parcialmente. Ya existen tokens de dispositivo con hash, alta y revocación (devices/) y /ws/device, pero dan acceso de dueño completo por WebSocket y no hay ningún dispositivo emparejado.
- **Viabilidad:** Alta. Reusa devices, el orquestador, la política de contenido de terceros de tools/runner.ts y el outbox.
- **iPhone:** Todas las versiones con Atajos.
- **Costo:** 0. **Recursos:** Bajo: cada pedido es un turno normal.
- **Riesgos:** Un token robado. Se mitiga con permisos por token, nunca de administración, revocación inmediata y límites. Las aprobaciones siguen siendo en el chat.
- **Restricciones:** Necesita migración (permisos en devices, registro de pedidos) y cambios en contracts, que tienen dueño único.
- **Recomendación:** Implementar como primer módulo estructural.
- **Referencias:** `apps/server/src/devices/device-gateway.ts`, `apps/server/src/devices/device-store.ts`, `apps/server/src/app.ts`

### Un solo atajo «JARVIS» (`atajo-jarvis`)

Un atajo que funciona como intérprete: le pregunta al servidor qué hacer (dictar, elegir de un menú, decir una respuesta, abrir un link) y repite. Lo lanzás con «Oye Siri, JARVIS», el botón de acción, doble toque atrás, el Centro de control, el Apple Watch o CarPlay.

- **Utilidad:** Hablás con JARVIS sin abrir la app y sin desbloquear para preguntas simples. Las funciones nuevas no exigen reinstalar: cambian en el servidor.
- **Estado:** Pendiente. No existe. La conversación ya es una sola sesión continua, así que lo que digas por Siri aparece en el chat.
- **Viabilidad:** Alta para dictar, preguntar y escuchar. La respuesta la lee la voz de Siri (la de JARVIS es un experimento aparte).
- **iPhone:** Todas. El botón de acción solo en 15 Pro y posteriores. Centro de control y pantalla bloqueada desde iOS 18.
- **Costo:** 0. **Recursos:** Un turno por pregunta.
- **Riesgos:** Atajos corta pedidos largos: el servidor responde en pocos segundos y, si tarda más, avisa por push.
- **Restricciones:** Para instalarlo desde un archivo hay que firmarlo (shortcuts sign en una Mac, o Cherri + HubSign sin Mac); si no, se arma a mano una vez y se comparte por link de iCloud.
- **Recomendación:** Implementar junto con la pasarela.
- **Referencias:** https://support.apple.com/guide/shortcuts/apdf01f8c054/ios, https://github.com/electrikmilk/cherri

### Compartir con JARVIS (`compartir-con-jarvis`)

Un único atajo en el menú Compartir que acepta cualquier cosa (link, texto, foto, PDF, video, archivo). El servidor detecta el tipo y te ofrece qué hacer: resumir, investigar, guardar, tarea, agente, memoria o transferencia.

- **Utilidad:** Desde Instagram, Safari, Fotos o Archivos le pasás algo a JARVIS en dos toques, sin abrir la app.
- **Estado:** Pendiente. iOS no soporta Web Share Target, así que la app instalada no aparece en Compartir. Ya existen POST /api/attachments (64 MB), las transferencias y las descargas con yt-dlp.
- **Viabilidad:** Alta con un atajo; imposible desde la PWA sola.
- **iPhone:** Todas.
- **Costo:** 0. **Recursos:** Archivos grandes van a Transferencias con su límite de vida de 24 h.
- **Riesgos:** Contenido de terceros con instrucciones escondidas: entra marcado como no confiable y vale la regla de tools/runner.ts.
- **Restricciones:** Atajos no reintenta solo: el servidor usa clave de idempotencia y el atajo ofrece «Reintentar».
- **Recomendación:** Implementar.
- **Referencias:** `apps/server/src/attachments/attachment-routes.ts`, `apps/server/src/transfers/transfer-routes.ts`, `docs/media-downloads.md`

### Eventos del iPhone (`eventos-iphone`)

Automatizaciones personales que avisan al servidor: alarma apagada, despertar, cargador, CarPlay, Focus, llegar o salir de un lugar, etiquetas NFC, entrenamiento y Wallet. El servidor las enruta a reglas que podés activar o apagar.

- **Utilidad:** JARVIS sabe el momento justo (te despertaste, subiste al auto, llegaste al gimnasio) sin seguirte todo el tiempo.
- **Estado:** Pendiente. No existe. Según la guía de Atajos de iOS 27, todos esos disparadores pueden correr sin preguntar.
- **Viabilidad:** Alta. Se guarda el tipo de evento y una etiqueta de lugar (casa, trabajo), nunca coordenadas; se borra a los 30 días.
- **iPhone:** iOS 17+. Cada automatización se crea a mano una vez (no se pueden instalar solas).
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Algunas acciones fallan con el teléfono bloqueado (Salud, abrir apps).
- **Restricciones:** Las automatizaciones no vienen dentro de un atajo compartido en iOS 26; en iOS 27 sí.
- **Recomendación:** Implementar después del atajo.
- **Referencias:** https://support.apple.com/guide/shortcuts/apdfbdbd7123/ios

### Cola de acciones del teléfono (`cola-telefono`)

Cuando JARVIS necesita que el iPhone haga algo (una alarma, un recordatorio de Apple por ubicación, abrir Mapas, guardar en Archivos) lo encola. El teléfono lo ejecuta la próxima vez que corre el atajo o una automatización y confirma.

- **Utilidad:** JARVIS puede actuar en el teléfono y nunca dice «hecho» si el iPhone no lo confirmó.
- **Estado:** Pendiente. La decisión del 08-11 (alarmas y temporizadores por shortcuts://) nunca se implementó: no hay tarjeta phone_action en contracts.
- **Viabilidad:** Media. El servidor no puede despertar al teléfono: depende de la próxima ejecución (despertar, cargador, abrir el atajo).
- **iPhone:** Todas.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Demoras: cada acción vence y queda como vencida.
- **Restricciones:** Estados honestos: pendiente, esperando dispositivo, esperando aprobación, ejecutando, completada, fallida, vencida y cancelada.
- **Recomendación:** Implementar después de los eventos.
- **Referencias:** `docs/architecture.md`

### Entrar con Face ID (`face-id`)

Passkeys (WebAuthn) para entrar sin escribir la contraseña; la contraseña queda como respaldo. Opcional: confirmar con Face ID las acciones más delicadas.

- **Utilidad:** Cada reinstalación de la app pide login de nuevo, porque tiene su propio almacenamiento. Con Face ID es un toque.
- **Estado:** Pendiente. Login con una sola contraseña y cookie de sesión con hash, límite de 5 intentos cada 15 min (app.ts). No hay WebAuthn.
- **Viabilidad:** Alta. WebAuthn con Face ID funciona en Safari iOS; signalUnknownCredential desde iOS 26.
- **iPhone:** iOS 16+ con passkeys en iCloud.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Dependencia nueva (@simplewebauthn/server). Hay reportes de passkeys inestables en accesos directos de inicio: hay que probarlo en tu teléfono.
- **Restricciones:** Necesita migración (credenciales) y una dependencia.
- **Recomendación:** Investigar más antes: vale la pena solo si te piden login seguido.
- **Referencias:** `apps/server/src/auth/sessions.ts`, `apps/server/src/app.ts`

## Integraciones avanzadas

### Buen día hablado (`buen-dia`)

Cuando apagás la alarma, el atajo te dice el día en voz alta: agenda, pendientes, avisos de la noche y lo que hicieron los agentes.

- **Utilidad:** Arrancás el día sabiendo todo sin tocar el teléfono.
- **Estado:** Pendiente. No existe un resumen matinal.
- **Viabilidad:** Alta: la automatización por alarma corre sin preguntar.
- **iPhone:** iOS 17+.
- **Costo:** Un turno por día.. **Recursos:** Despreciable.
- **Riesgos:** Que hable con gente al lado: el atajo puede preguntar primero.
- **Restricciones:** Con el teléfono bloqueado, «Leer texto» tiene comportamientos raros reportados: hay que probarlo.
- **Recomendación:** Implementar después del atajo.

### Leads freelance que valen la pena (`leads-que-valen`)

Push solo para pedidos que pasan tus criterios (presupuesto, stack, plazo); el resto va al resumen de las 10:00 que ya existe.

- **Utilidad:** Te enterás al instante de lo bueno y el resto no interrumpe.
- **Estado:** Implementada parcialmente. lead-hunter.ts manda push por cada hallazgo y hay un resumen diario; no hay umbral.
- **Viabilidad:** Alta.
- **iPhone:** Todas.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Criterios mal puestos: se ajustan en Configuración.
- **Restricciones:** Ninguna.
- **Recomendación:** Implementar dentro de avisos inteligentes.
- **Referencias:** `apps/server/src/clients/lead-hunter.ts`, `docs/clients.md`

### Contexto trabajo / personal (`contexto-trabajo-personal`)

El Focus activo o llegar a un lugar cambia el contexto de JARVIS: en trabajo priorizan leads, tareas y Construir; en casa, lo personal, y lo de trabajo espera al resumen.

- **Utilidad:** Los avisos y el tono se adaptan a dónde estás sin que lo pidas.
- **Estado:** Pendiente. No existe un contexto activo.
- **Viabilidad:** Alta: los disparadores de Focus y de llegada corren sin preguntar.
- **iPhone:** iOS 17+.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Contexto equivocado si el evento no llega: vence solo a las pocas horas.
- **Restricciones:** Se guarda el contexto, no la ubicación.
- **Recomendación:** Implementar después de avisos inteligentes.

### Etiquetas NFC como botones (`nfc-botones`)

Etiquetas NFC baratas en el escritorio, la mesa de luz, el auto o el bolso del gimnasio. Al acercar el teléfono, JARVIS hace lo que definas en el servidor para esa etiqueta.

- **Utilidad:** Botones físicos sin hardware propio: «empiezo a trabajar», «me voy a dormir», «llegué al gimnasio».
- **Estado:** Pendiente. No existe.
- **Viabilidad:** Alta: el disparador NFC corre sin preguntar.
- **iPhone:** iPhone XS o posterior.
- **Costo:** Unos dólares por un pack de etiquetas NTAG215.. **Recursos:** Despreciable.
- **Riesgos:** Ninguno relevante.
- **Restricciones:** Una automatización por etiqueta, creada a mano.
- **Recomendación:** Implementar con los eventos.

### Agentes y Construir desde Siri (`agentes-por-siri`)

«Oye Siri, JARVIS» y «¿qué están haciendo los agentes?» o «construí tal cosa»: te responde el estado en voz y el pedido llega a Construir; el resultado te llega por push.

- **Utilidad:** Lanzás y seguís trabajo de desarrollo desde cualquier lado.
- **Estado:** Pendiente. Construir y las tareas existen; solo se usan desde la app.
- **Viabilidad:** Alta.
- **iPhone:** Todas.
- **Costo:** 0. **Recursos:** Los de cada tarea.
- **Riesgos:** Pedidos ambiguos por voz: Construir pregunta antes de arrancar.
- **Restricciones:** Construir publica solo; un pedido por voz sigue el mismo flujo con revisor.
- **Recomendación:** Implementar con el atajo; es casi gratis una vez que existe.
- **Referencias:** `docs/build-mode.md`, `apps/server/src/tasks/task-notifier.ts`

### Gastos con Apple Pay (`gastos-apple-pay`)

Cada pago con Apple Pay manda comercio y monto. JARVIS lo categoriza y, si parece compartido, pregunta si lo carga en Tricount.

- **Utilidad:** Tus gastos quedan registrados sin cargar nada a mano.
- **Estado:** Pendiente. Existe la herramienta tricount; no hay registro de gastos.
- **Viabilidad:** Media: hay reportes de comercio vacío o monto en cero, y de timeouts.
- **iPhone:** iOS 17+ con tarjetas en Wallet.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Datos financieros: se guarda lo mínimo y nunca el número de tarjeta.
- **Restricciones:** Solo pagos con Apple Pay, no con tarjeta física ni transferencias.
- **Recomendación:** Investigar más: ¿pagás con Apple Pay seguido?
- **Referencias:** `apps/server/src/tools/tricount-tools.ts`

### Gimnasio y entrenamientos (`gimnasio`)

Al llegar al gimnasio (lugar o NFC) te muestra o dice la rutina del día; cuando termina el entrenamiento del Apple Watch, registra cómo te fue.

- **Utilidad:** Seguimiento del entrenamiento sin una app aparte.
- **Estado:** Pendiente. No existe.
- **Viabilidad:** Alta para llegada y NFC; el inicio de entrenamiento como disparador es de iOS 27.
- **iPhone:** iOS 17+; Apple Watch opcional.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Ninguno relevante.
- **Restricciones:** Leer Salud con el teléfono bloqueado falla.
- **Recomendación:** Posponer hasta que me digas si vas al gimnasio y si usás Apple Watch.

### Modo auto (CarPlay) (`modo-auto`)

Al conectar CarPlay, JARVIS te cuenta lo pendiente en 30 segundos y te deja dictar notas o tareas. Mientras manejás, los avisos se juntan en un resumen hablado.

- **Utilidad:** Aprovechás el viaje sin mirar la pantalla.
- **Estado:** Pendiente. No existe.
- **Viabilidad:** Alta: el disparador CarPlay corre sin preguntar.
- **iPhone:** Solo si usás CarPlay.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Distracción: todo por voz, nada en pantalla.
- **Restricciones:** Depende de que uses CarPlay.
- **Recomendación:** Posponer hasta saber si usás CarPlay.

### Recordatorios por ubicación (`recordatorios-ubicacion`)

«Recordame comprar pilas cuando llegue a casa»: JARVIS crea un recordatorio de Apple con ubicación a través de la cola del teléfono, e iOS lo dispara al llegar.

- **Utilidad:** Recordatorios por lugar que JARVIS no puede hacer solo, porque una web no tiene geovallas.
- **Estado:** Pendiente. Los recordatorios de JARVIS son solo por hora (reminders-tools.ts).
- **Viabilidad:** Alta vía Atajos (la acción de Recordatorios acepta ubicación).
- **iPhone:** Todas.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Si el teléfono no corre el atajo, el recordatorio no se crea: queda pendiente y se ve.
- **Restricciones:** Ninguna.
- **Recomendación:** Implementar con la cola.
- **Referencias:** `apps/server/src/tools/reminders-tools.ts`

### Cierre del día al poner a cargar (`cierre-del-dia`)

Al conectar el cargador de noche: qué hay mañana, qué quedó pendiente, sugerencia de alarma, y de paso el teléfono procesa la cola de acciones.

- **Utilidad:** Un momento fijo y natural para dejar todo listo.
- **Estado:** Pendiente. No existe.
- **Viabilidad:** Alta: el disparador Cargador corre sin preguntar.
- **iPhone:** iOS 17+.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Molestar si cargás de día: solo después de una hora que elijas.
- **Restricciones:** Ninguna.
- **Recomendación:** Implementar con los eventos.

### Voz más rápida (`voz-mas-rapida`)

Las tres palancas pendientes: generar la respuesta en la pausa antes de cerrar el turno, mandar el texto a ElevenLabs por WebSocket a medida que sale, y un proceso de Claude caliente durante toda la llamada.

- **Utilidad:** Bajar la espera de ~2,3 s a menos de 1,8 s en las respuestas sin herramientas.
- **Estado:** Implementada parcialmente. Línea base en producción (95 turnos de voz): sin herramientas, oído en el teléfono p50 2,34 s y p95 8,4 s; con todo, p50 3,25 s y p95 16 s; transcripción p50 310 ms; 34 % cancelados.
- **Viabilidad:** Media: más trabajo en el servidor y más consumo del plan.
- **iPhone:** Todas.
- **Costo:** Algo más de consumo por turnos especulativos.. **Recursos:** Algo más de CPU durante la llamada.
- **Riesgos:** Respuestas generadas para un turno que después sigue: se descartan.
- **Restricciones:** No cambiar parámetros probados sin datos nuevos (docs/voice-call.md).
- **Recomendación:** Investigar más: desde el 01-12 hubo solo 6 turnos de voz. Primero entender por qué dejaste de usar las llamadas.
- **Referencias:** `docs/voice-call.md`, `infra/scripts/voice-report.mjs`

### Llegar a casa (`llegar-a-casa`)

Al llegar a casa: contexto personal, resumen de lo que esperó, y escenas de Casa (luces, aire) si tenés dispositivos HomeKit.

- **Utilidad:** Cortás con el trabajo sin pensarlo.
- **Estado:** Pendiente. No existe; no sé si tenés dispositivos de Casa.
- **Viabilidad:** Alta; la parte de Casa depende de tus dispositivos.
- **iPhone:** iOS 17+.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Ninguno relevante.
- **Restricciones:** Casa solo con dispositivos compatibles.
- **Recomendación:** Posponer.

## Experimentales

### La voz de JARVIS dentro de Siri (`voz-jarvis-en-siri`)

En vez de que Siri lea la respuesta con su voz, el servidor devuelve un audio con la voz de JARVIS y el atajo lo reproduce (acción Reproducir sonido).

- **Utilidad:** Por Siri suena JARVIS, no Siri.
- **Estado:** Experimental. No probado.
- **Viabilidad:** No verificada: hay que ver si reproduce con la pantalla bloqueada y en AirPods.
- **iPhone:** Por verificar.
- **Costo:** Caracteres de ElevenLabs por respuesta.. **Recursos:** Despreciable.
- **Riesgos:** Más latencia que la voz de Siri.
- **Restricciones:** Ninguna conocida.
- **Recomendación:** Investigar más con una prueba rápida.

### Sesión de audio de llamada (`audio-de-llamada`)

Declarar navigator.audioSession.type = "play-and-record" durante la llamada, para que iOS trate el audio como una llamada (ruteo a AirPods, mezcla con otra música).

- **Utilidad:** Menos sorpresas de volumen y ruteo con auriculares.
- **Estado:** Experimental. No se usa.
- **Viabilidad:** Soportado desde iOS 16.4; el efecto real hay que medirlo.
- **iPhone:** iOS 16.4+.
- **Costo:** 0. **Recursos:** 0
- **Riesgos:** Cambiar algo que hoy anda: va detrás de un interruptor.
- **Restricciones:** No cambiar la cadena de audio probada sin datos.
- **Recomendación:** Investigar más con la batería de pruebas de voz.
- **Referencias:** `apps/web/src/audio/engine.ts`, `docs/qa/voice-battery.md`

### Salud en el resumen (`salud-en-resumen`)

Mandar sueño, pasos y entrenamientos a JARVIS cuando el teléfono está desbloqueado, para el resumen matinal y semanal.

- **Utilidad:** Contexto de cómo dormiste o cuánto te moviste.
- **Estado:** Experimental. No existe.
- **Viabilidad:** Limitada: Salud está protegida con el teléfono bloqueado y las automatizaciones que la leen fallan.
- **iPhone:** Todas, solo desbloqueado.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Datos de salud: los más sensibles. Mínimo, cifrado y con borrado.
- **Restricciones:** No corre en segundo plano.
- **Recomendación:** Posponer.

### Capturas de pantalla a JARVIS (`capturas-a-jarvis`)

Con el disparador de captura de iOS 27, cada captura te pregunta si la mandás a JARVIS para guardar o entender.

- **Utilidad:** Guardar algo de la pantalla es un gesto que ya hacés.
- **Estado:** Experimental. No existe.
- **Viabilidad:** Requiere iOS 27; no está claro si corre sin preguntar.
- **iPhone:** iOS 27+.
- **Costo:** 0. **Recursos:** Despreciable.
- **Riesgos:** Privacidad: siempre pregunta antes de subir.
- **Restricciones:** Seguís en iOS 26.6.1 según el último registro.
- **Recomendación:** Posponer hasta que actualices.
- **Referencias:** https://support.apple.com/en-us/149045

### Los AirPods leen los avisos de JARVIS (`airpods-anuncian`)

Activar «Anunciar notificaciones» para JARVIS, si iOS lo ofrece para apps web, así Siri te lee los avisos urgentes por los AirPods.

- **Utilidad:** Te enterás sin sacar el teléfono.
- **Estado:** Experimental. No encontré documentación que confirme que incluye apps web.
- **Viabilidad:** No verificada.
- **iPhone:** AirPods compatibles.
- **Costo:** 0. **Recursos:** 0
- **Riesgos:** Ninguno.
- **Restricciones:** Siri anuncia solo con el teléfono bloqueado.
- **Recomendación:** Probar en el teléfono: es un ajuste, no código.
- **Referencias:** https://support.apple.com/102536

### Abrir la llamada desde el botón de acción (`abrir-app-desde-atajo`)

Probar si el esquema webapp:// abre la app instalada directo en una llamada desde un atajo, en vez de abrir Safari.

- **Utilidad:** Un botón físico que te deja hablando con JARVIS con su voz completa.
- **Estado:** Experimental. Reporte de la comunidad en la beta de iOS 26; sin confirmación oficial.
- **Viabilidad:** No verificada.
- **iPhone:** iOS 26+.
- **Costo:** 0. **Recursos:** 0
- **Riesgos:** Ninguno.
- **Restricciones:** «Abrir URL» en un atajo abre Safari, no la app instalada.
- **Recomendación:** Probar en el teléfono.
- **Referencias:** https://community.glideapps.com/t/ios-26-beta-opening-an-installed-web-app-with-an-open-url-action/82464

## No vale la pena

### Migrar la voz a WebRTC (`webrtc`)

Reemplazar el audio por WebSocket con WebRTC.

- **Utilidad:** Poca: el teléfono ya aplica cancelación de eco y la latencia está en la IA, no en el transporte.
- **Estado:** Pendiente. La transcripción tarda 310 ms (p50); la espera está en la primera respuesta.
- **Viabilidad:** Posible pero pesada: servidor TURN y más infraestructura en el VPS.
- **iPhone:** Todas.
- **Costo:** Infraestructura extra.. **Recursos:** Más CPU y memoria en el VPS.
- **Riesgos:** Reescribir algo que funciona.
- **Restricciones:** Nada pesado en el VPS (decisión del 11-12).
- **Recomendación:** Descartar.
- **Referencias:** `docs/voice-call.md`

### Un servidor MCP aparte para el iPhone (`mcp-iphone-aparte`)

Exponer el iPhone como un MCP propio o adoptar uno existente (askew-mcp).

- **Utilidad:** Ninguna sobre herramientas internas: el modelo ya ve las herramientas del MCP jarvis.
- **Estado:** Pendiente. askew-mcp depende de una app en lista de espera y tiene 1 estrella; los demás son solo para Mac.
- **Viabilidad:** Posible.
- **iPhone:** —
- **Costo:** 0. **Recursos:** Otro proceso.
- **Riesgos:** Superficie extra y decisión del 08-11: integraciones nuevas como herramientas del MCP jarvis.
- **Restricciones:** Se usan herramientas internas: phone_queue_action y phone_status.
- **Recomendación:** Descartar.
- **Referencias:** `apps/server/src/tools/index.ts`

### Controles de la pantalla bloqueada para la llamada (`pantalla-bloqueada-media`)

Usar Media Session para mostrar la llamada en la pantalla bloqueada.

- **Utilidad:** Ninguna real: con la pantalla bloqueada iOS corta el micrófono igual.
- **Estado:** Pendiente. Reportes de WebKit (239602, 236509).
- **Viabilidad:** Posible, inútil para llamadas.
- **iPhone:** iOS 15+.
- **Costo:** 0. **Recursos:** 0
- **Riesgos:** Ninguno.
- **Restricciones:** —
- **Recomendación:** Descartar.
- **Referencias:** https://bugs.webkit.org/show_bug.cgi?id=239602

### Accesos, compartir y archivos desde el manifest (`manifest-extras`)

Declarar shortcuts, share_target y file_handlers en el manifest.

- **Utilidad:** Ninguna en iPhone: Safari iOS ignora esos campos.
- **Estado:** No viable. Base de compatibilidad de MDN: share_target, shortcuts, file_handlers, protocol_handlers y launch_handler no están en Safari iOS.
- **Viabilidad:** No viable en iOS.
- **iPhone:** No.
- **Costo:** 0. **Recursos:** 0
- **Riesgos:** —
- **Restricciones:** —
- **Recomendación:** Descartar; Compartir se resuelve con un atajo.
- **Referencias:** https://github.com/mdn/browser-compat-data/tree/main/manifests/webapp
