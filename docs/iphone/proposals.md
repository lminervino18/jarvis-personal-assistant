# Propuestas para el iPhone

Generado desde `proposals.json` (versión 2, 2026-12-11), la misma fuente que la página de decisiones. Para cambiar una propuesta, editar el JSON y regenerar: `node docs/iphone/proposals-md.mjs docs/iphone/proposals.json docs/iphone/proposals.md`.

Cada propuesta dice qué hace en la web instalada, en la app y con Atajos. Las decisiones del dueño no viven acá: se exportan desde la página con los mismos IDs.

## Resumen

| Capítulo | Propuesta | Recomendación | Clase | Esfuerzo | Web | App | Verificación | Depende de |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| hablar | Botón de acción, Centro de control y pantalla bloqueada (`boton-accion`) | Sí | base | M | parcial | sí | confirmada | app-instalable, pasarela-telefono |
| hablar | Hablarle por Siri (`siri`) | Sí | base | M | parcial | sí | confirmada | app-instalable, pasarela-telefono |
| hablar | Seguir hablando con la pantalla bloqueada (`llamada-en-segundo-plano`) | Sí | grande | L | no | sí | confirmada | app-instalable, audio-nativo |
| compartir | JARVIS en el menú Compartir (`compartir-con-jarvis`) | Sí | base | M | parcial | sí | confirmada | app-instalable, recepcion-central |
| compartir | Escanear papeles (`escaner-documentos`) | Más adelante | base | S | parcial | sí | confirmada | app-instalable, recepcion-central |
| compartir | Cámara de JARVIS desde la pantalla bloqueada (`camara-bloqueada`) | Probar primero | experimental | M | no | sí | a probar en el iPhone | app-instalable, recepcion-central |
| compartir | Preguntarle por lo que ves en pantalla (`capturas-a-jarvis`) | Probar primero | experimental | M | parcial | parcial | a probar en el iPhone | compartir-con-jarvis |
| avisos | Avisos con criterio (`avisos-inteligentes`) | Sí | quick win | M | sí | sí | confirmada | avisos-centrales |
| avisos | Responder y aprobar desde el aviso (`avisos-con-botones`) | Sí | base | M | no | sí | confirmada | app-instalable, avisos-centrales, avisos-inteligentes |
| avisos | Urgentes que atraviesan Concentración (`avisos-urgentes`) | Sí | base | S | no | sí | confirmada | app-instalable, avisos-inteligentes |
| avisos | Los AirPods te leen los avisos (`airpods-anuncian`) | Sí | base | S | parcial | sí | confirmada | app-instalable, avisos-con-botones |
| inicio | Widgets de JARVIS (`widgets-inicio`) | Sí | base | M | parcial | sí | confirmada | app-instalable, pasarela-telefono |
| bloqueo | Actividades en vivo y Dynamic Island (`actividades-en-vivo`) | Sí | base | L | no | sí | confirmada | app-instalable, avisos-centrales |
| bloqueo | Widgets y controles de la pantalla bloqueada (`widgets-bloqueo`) | Sí | base | S | no | sí | confirmada | widgets-inicio |
| auto | Buen día hablado (`buen-dia`) | Sí | base | S | sí | sí | con limitaciones | eventos-iphone |
| auto | Cierre del día al poner a cargar (`cierre-del-dia`) | Sí | base | S | sí | sí | confirmada | eventos-iphone |
| auto | JARVIS cambia con tu modo Concentración (`contexto-trabajo-personal`) | Sí | base | S | parcial | sí | confirmada | avisos-inteligentes |
| auto | Modo auto (`modo-auto`) | Más adelante | base | S | sí | sí | confirmada | eventos-iphone, avisos-inteligentes |
| auto | Al llegar o salir de un lugar (`llegar-a-casa`) | Más adelante | base | S | sí | sí | confirmada | eventos-iphone |
| auto | Etiquetas NFC como botones (`nfc-botones`) | Probar primero | base | S | sí | sí | confirmada | eventos-iphone |
| auto | Al ponerte los AirPods (`airpods-conectar`) | Probar primero | base | S | parcial | sí | confirmada | app-instalable, eventos-iphone |
| productividad | Tu agenda de JARVIS en el Calendario (`agenda-en-calendario`) | Sí | quick win | S | sí | sí | confirmada | — |
| productividad | Recordatorios en la app Recordatorios (`recordatorios-apple`) | Sí | base | M | parcial | sí | confirmada | app-instalable, cola-telefono |
| productividad | Alarmas y temporizadores de verdad (`alarmas-reales`) | Sí | base | M | parcial | sí | confirmada | app-instalable, cola-telefono |
| productividad | Agentes y Construir desde Siri y la isla (`agentes-por-siri`) | Sí | base | S | parcial | sí | confirmada | siri, actividades-en-vivo |
| productividad | Buscar en JARVIS desde Spotlight (`spotlight`) | Más adelante | base | M | no | sí | confirmada | app-instalable |
| productividad | Leads freelance que valen la pena (`leads-que-valen`) | Sí | quick win | S | sí | sí | confirmada | avisos-inteligentes |
| salud | Salud en el resumen (`salud-en-resumen`) | Probar primero | base | M | parcial | sí | confirmada | app-instalable, buen-dia |
| salud | Gimnasio y entrenamientos (`gimnasio`) | Más adelante | base | S | sí | sí | confirmada | eventos-iphone |
| salud | Gastos con Apple Pay (`gastos-apple-pay`) | Probar primero | base | S | sí | sí | con limitaciones | eventos-iphone |
| personal | Dónde estoy, solo cuando pregunto (`ubicacion-puntual`) | Más adelante | quick win | S | sí | sí | confirmada | — |
| personal | Contactos del iPhone (`contactos`) | No | base | S | no | sí | confirmada | app-instalable |
| dispositivos | JARVIS en el Apple Watch (`apple-watch`) | Sí | base | S | parcial | sí | confirmada | avisos-con-botones, actividades-en-vivo |
| dispositivos | JARVIS en CarPlay (`carplay-voz`) | Más adelante | experimental | L | no | sí | requiere aprobación de Apple | llamada-en-segundo-plano |
| dispositivos | Configurar el terminal ARC desde el iPhone (`esp32-bluetooth`) | Más adelante | base | M | no | sí | confirmada | app-instalable |
| dispositivos | Controlar la casa (Apple Home) (`casa-homekit`) | No | base | M | no | sí | confirmada | app-instalable |
| voz | Audio nativo en las llamadas (`audio-nativo`) | Sí | grande | L | parcial | sí | confirmada | app-instalable, llamadas-estables |
| voz | Voz más rápida (`voz-mas-rapida`) | Probar primero | quick win | M | sí | sí | confirmada | llamadas-estables |
| voz | Transcribir en el iPhone (`stt-en-el-telefono`) | Probar primero | experimental | M | no | sí | a probar en el iPhone | audio-nativo |
| voz | La voz de JARVIS dentro de Siri (`voz-jarvis-en-siri`) | Probar primero | experimental | S | parcial | parcial | a probar en el iPhone | siri |
| seguridad | Entrar y aprobar con Face ID (`face-id`) | Sí | base | M | sí | sí | confirmada | — |
| extra | Inteligencia en el iPhone para cosas chicas (`modelo-local`) | Probar primero | experimental | M | no | sí | a probar en el iPhone | app-instalable |

## Hablar con JARVIS

Cómo lo llamás desde cualquier lugar: un botón, Siri, una llamada que sigue con el teléfono bloqueado.

### Botón de acción, Centro de control y pantalla bloqueada (`boton-accion`)

Un toque físico abre JARVIS como vos elijas: la llamada, el dictado sin abrir la app, el chat o un menú.

- **Ejemplo:** Caminando, mantenés apretado el botón de acción y decís «recordame comprar pilas» sin mirar la pantalla.
- **Web instalada:** parcial: El botón corre un atajo; que el atajo abra la app web instalada no está verificado.
- **App:** sí: La app publica controles para el botón de acción, el Centro de control y la pantalla bloqueada (iOS 18), y un dictado que no abre la app.
- **Atajos:** opcional
- **Hoy:** no
- **Costo:** 0 **Permisos:** Micrófono, solo si dictás.
- **Límites:** El botón de acción existe desde el iPhone 15 Pro; en modelos anteriores quedan el Centro de control y la pantalla bloqueada. El dictado sin abrir la app usa el dictado de iOS, no la voz de JARVIS.
- **Recomendación:** Sí. Es lo que más acerca JARVIS al día a día.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable, pasarela-telefono
- **Preguntas:** ¿Qué hace el botón de acción?
- **Técnico:** ControlWidget (WidgetKit, iOS 18) con un botón que ejecuta un App Intent. Abrir la llamada es un OpenIntent con ruta interna. Dictar sin abrir la app es un intent con openAppWhenRun en falso que pide el texto y lo manda a /api/phone/step con el token del llavero compartido.
- **Origen:** `abrir-app-desde-atajo`. **Reclasificación:** ios, atajos
- **Referencias:** `docs/iphone/architecture.md`

### Hablarle por Siri (`siri`)

«Oye Siri, preguntale a JARVIS…» y te contesta sin abrir nada. Si tarda, sigue solo y te avisa.

- **Ejemplo:** Cocinando: «Oye Siri, preguntale a JARVIS cuánto le debo a Juani». Te responde en voz alta.
- **Web instalada:** parcial: Con un atajo «JARVIS» que se instala una vez desde iCloud.
- **App:** sí: La app trae sus frases de Siri listas, sin crear nada a mano. En iOS 27 las tareas largas muestran el progreso como actividad en vivo.
- **Atajos:** opcional
- **Hoy:** no
- **Costo:** 0 **Permisos:** Siri (iOS lo pide la primera vez).
- **Límites:** Siri contesta con su voz, no con la de JARVIS. La Siri nueva con IA está en beta y solo en inglés; en español funcionan las frases fijas como «preguntale a JARVIS». Las respuestas largas terminan en un aviso.
- **Recomendación:** Sí, con la app: no hay que instalar atajos.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable, pasarela-telefono
- **Preguntas:** Cuando le hablás por Siri, la respuesta…
- **Técnico:** AppShortcutsProvider con frases que incluyen el nombre de la app y un App Intent con parámetro de texto que llama a /api/phone/step: mismo turno y misma conversación que la app. Si la respuesta tarda más de unos 8 segundos, dice «te aviso» y el resultado llega por push. En iOS 27, LongRunningIntent muestra el progreso como Live Activity con botón para detener.
- **Origen:** `atajo-jarvis`. **Reclasificación:** compartida, ios, atajos
- **Referencias:** `docs/iphone/architecture.md`

### Seguir hablando con la pantalla bloqueada (`llamada-en-segundo-plano`)

La llamada con JARVIS sigue aunque bloquees el teléfono, abras otra app o lo guardes con los AirPods puestos.

- **Ejemplo:** Salís a caminar, bloqueás el iPhone y seguís charlando por los AirPods.
- **Web instalada:** no: iOS corta el micrófono de las apps web en segundo plano.
- **App:** sí: Con un motor de audio nativo y el modo de audio en segundo plano; iOS muestra el punto naranja mientras escucha.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 fijo; más minutos de transcripción y voz si hablás más. **Permisos:** Micrófono.
- **Límites:** Tiene que empezar con la app abierta: iOS no deja empezar a escuchar desde el fondo. Gasta batería mientras dura. Una llamada telefónica la interrumpe y se retoma al cortar.
- **Recomendación:** Sí, si querés volver a usar las llamadas: es la mayor ventaja de tener app.
- **Clase y esfuerzo:** grande, L. **Verificación:** confirmada.
- **Depende de:** app-instalable, audio-nativo
- **Preguntas:** ¿Cómo querés hablar en la llamada? · Si salís de la app durante una llamada… · En la llamada, las respuestas…
- **Técnico:** AVAudioSession en playAndRecord con modo voiceChat, UIBackgroundModes audio y AVAudioEngine con voice processing. En segundo plano WebKit suspende el JavaScript de la vista web, así que la llamada en el fondo la lleva un cliente de voz nativo que habla el mismo protocolo del WebSocket /ws: mismos frames PCM y mismos eventos. Con la app abierta se puede seguir usando la pantalla web de la llamada. Con audio en segundo plano también aparecen controles en la pantalla bloqueada (colgar, silenciar).
- **Origen:** nueva. **Reclasificación:** ios
- **Referencias:** `apps/web/src/conversation/session.ts`, `docs/voice-call.md`

## Compartir con JARVIS

Mandarle cualquier cosa desde otras apps: archivos, fotos, links, capturas y papeles.

### JARVIS en el menú Compartir (`compartir-con-jarvis`)

Desde cualquier app tocás Compartir → JARVIS y le mandás archivos, fotos, videos, links o texto, con o sin una instrucción.

- **Ejemplo:** Te llega un PDF por WhatsApp: Compartir → JARVIS → «guardalo y decime de qué trata».
- **Web instalada:** parcial: Con el atajo «Compartir con JARVIS»: aparece en el menú, pero con la interfaz de Atajos.
- **App:** sí: Extensión propia con una pantalla breve dentro de la app de origen.
- **Atajos:** opcional
- **Hoy:** parcial: Hoy se sube desde Transferencias dentro de la app; JARVIS no aparece en Compartir.
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** La extensión tiene poca memoria (unos 120 MB): los archivos grandes se copian y se suben en segundo plano. WhatsApp comparte fotos, videos, documentos, links y texto, pero no los audios de voz. JARVIS no lee conversaciones: solo lo que vos compartís.
- **Recomendación:** Sí. Es de lo más útil y la base de varias propuestas más.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable, recepcion-central
- **Preguntas:** Al tocar Compartir → JARVIS… · ¿Qué acciones rápidas querés ver? · Si no elegís nada, lo compartido va a…
- **Técnico:** Share Extension con NSExtensionActivationRule para archivos, imágenes, videos, URL y texto, hasta 20 ítems. Interfaz mínima en SwiftUI. Copia al contenedor del App Group y sube con URLSession en segundo plano a /api/phone/capture con el token del llavero compartido. Los videos grandes los termina de subir la app (BGContinuedProcessingTask, iOS 26, con progreso del sistema). El servidor trata todo como dato no confiable: una página compartida nunca es una orden.
- **Origen:** `compartir-con-jarvis`. **Reclasificación:** compartida, ios, atajos
- **Referencias:** `apps/server/src/attachments/attachment-routes.ts`, `apps/server/src/transfers`

### Escanear papeles (`escaner-documentos`)

Abrís el escáner de JARVIS, fotografiás un papel y queda como PDF recortado, con el texto reconocido en el propio iPhone.

- **Ejemplo:** Un comprobante: lo escaneás, JARVIS lo guarda y anota el gasto.
- **Web instalada:** parcial: La web puede sacar una foto, sin recorte, enderezado ni varias páginas.
- **App:** sí: El mismo escáner de Notas (VisionKit); el texto se reconoce en el teléfono.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0. El reconocimiento local ahorra tokens. **Permisos:** Cámara.
- **Límites:** Ninguna importante.
- **Recomendación:** Más adelante: es cómodo, pero Compartir ya cubre lo principal.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** app-instalable, recepcion-central
- **Técnico:** VNDocumentCameraViewController más reconocimiento de texto de Vision. El PDF entra por la misma recepción central que Compartir.
- **Origen:** nueva. **Reclasificación:** ios

### Cámara de JARVIS desde la pantalla bloqueada (`camara-bloqueada`)

Un control en la pantalla bloqueada abre una cámara de JARVIS sin desbloquear; la foto se procesa al desbloquear.

- **Ejemplo:** Ves un cartel con un teléfono: tocás el control, sacás la foto y al desbloquear JARVIS ya agendó el contacto.
- **Web instalada:** no
- **App:** sí: LockedCameraCapture (iOS 18).
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Cámara.
- **Límites:** Con el teléfono bloqueado la cámara no tiene internet: la foto se manda al desbloquear. A veces iOS decide abrir la app entera.
- **Recomendación:** Probarla primero: es vistosa, pero hay que ver si la usarías.
- **Clase y esfuerzo:** experimental, M. **Verificación:** a probar en el iPhone.
- **Depende de:** app-instalable, recepcion-central
- **Técnico:** Extensión LockedCameraCapture con interfaz de captura; guarda en el contenedor compartido y la app sube al volver a primer plano.
- **Origen:** nueva. **Reclasificación:** ios

### Preguntarle por lo que ves en pantalla (`capturas-a-jarvis`)

Sacás una captura o usás la inteligencia visual del iPhone y le preguntás a JARVIS sobre eso.

- **Ejemplo:** Captura de un producto en Instagram → «¿cuánto sale acá y dónde lo consigo?».
- **Web instalada:** parcial: Automatización «Captura de pantalla» de iOS 27 con un atajo; si corre sin preguntar está por probarse.
- **App:** parcial: Desde la captura con Compartir → JARVIS. Aparecer en la inteligencia visual (iOS 26) exige un iPhone con Apple Intelligence.
- **Atajos:** opcional
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** La inteligencia visual necesita un iPhone 15 Pro o posterior; JARVIS aparecería junto con otras apps.
- **Recomendación:** Probarla: depende de tu modelo de iPhone.
- **Clase y esfuerzo:** experimental, M. **Verificación:** a probar en el iPhone.
- **Depende de:** compartir-con-jarvis
- **Técnico:** App Intents con IntentValueQuery que recibe un SemanticContentDescriptor y devuelve una entidad «Preguntarle a JARVIS» que abre la app con la imagen.
- **Origen:** `capturas-a-jarvis`. **Reclasificación:** ios, atajos

## Avisos

Qué te interrumpe, qué espera al resumen, qué podés hacer desde el aviso mismo.

### Avisos con criterio (`avisos-inteligentes`)

Vos decidís qué te interrumpe, qué espera al resumen y qué no llega nunca, con horario de silencio y agrupado por tema.

- **Ejemplo:** A la noche, una descarga terminada espera al resumen de la mañana; un pedido de aprobación sí suena.
- **Web instalada:** sí: El servidor decide nivel, horario y agrupación; Web Push solo entrega.
- **App:** sí: El mismo sistema, más los niveles nativos: sensible al tiempo, hilos y resumen programado.
- **Atajos:** no
- **Hoy:** parcial: 158 avisos en 30 días, todos con prioridad alta, sin silencio ni agrupación.
- **Costo:** 0 **Permisos:** Notificaciones.
- **Límites:** En la web no hay nivel «sensible al tiempo»: un modo Concentración puede silenciar a JARVIS.
- **Recomendación:** Sí: arregla el ruido de hoy y es la base de los demás avisos.
- **Clase y esfuerzo:** quick win, M. **Verificación:** confirmada.
- **Depende de:** avisos-centrales
- **Preguntas:** En general, los avisos… · Por categoría (últimos 30 días entre paréntesis) · Horario de silencio · Con el teléfono bloqueado, el aviso muestra… · Si tenés la app y la web instaladas… · En el Apple Watch… · El número en el ícono cuenta…
- **Técnico:** Cada productor emite un evento con categoría, prioridad y clave de agrupación; el notificador central aplica preferencias, horario de silencio, agrupación de 2 minutos y resumen, y recién después elige el canal por dispositivo. Ver architecture.md.
- **Origen:** `avisos-inteligentes`. **Reclasificación:** backend, compartida
- **Referencias:** `apps/server/src/push/sender.ts`, `apps/server/src/push/notification.ts`

### Responder y aprobar desde el aviso (`avisos-con-botones`)

Los avisos traen botones: abrir, pedir cambios escribiendo ahí mismo, ignorar; y en las aprobaciones, aprobar o rechazar con Face ID.

- **Ejemplo:** «Terminó la página de la propuesta» → «Pedir cambios» → escribís «más corta» y listo, sin abrir la app.
- **Web instalada:** no: Safari en iOS no muestra botones en los avisos web.
- **App:** sí: Acciones con campo de texto; las de aprobar exigen desbloquear con Face ID.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Notificaciones.
- **Límites:** Lo que hoy espera tu OK en el chat lo sigue esperando: el botón es otra forma de darlo, con el teléfono desbloqueado. Lo irreversible o con plata abre la app para revisar.
- **Recomendación:** Sí: ahorra abrir la app para la mitad de las respuestas.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable, avisos-centrales, avisos-inteligentes
- **Preguntas:** ¿Qué botones querés en los avisos?
- **Técnico:** UNNotificationCategory por tipo de aviso, UNTextInputNotificationAction para «Pedir cambios» y la opción authenticationRequired para aprobar. La respuesta va a la pasarela con clave de idempotencia y el servidor la valida contra pending_actions igual que el OK del chat.
- **Origen:** nueva. **Reclasificación:** ios
- **Referencias:** `apps/server/src/tools/runner.ts`

### Urgentes que atraviesan Concentración (`avisos-urgentes`)

Lo que marques como urgente suena aunque estés en modo Concentración o con el resumen programado.

- **Ejemplo:** «El servidor se cayó» o «el cliente quiere una llamada hoy» suenan en pleno modo Trabajo.
- **Web instalada:** no
- **App:** sí: Nivel «sensible al tiempo»: no necesita permiso de Apple y lo podés apagar por app.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Notificaciones.
- **Límites:** No es una alerta crítica: el modo silencio la silencia igual. Las críticas requieren aprobación de Apple y son para salud o seguridad.
- **Recomendación:** Sí, para muy pocas cosas.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** app-instalable, avisos-inteligentes
- **Preguntas:** ¿Qué es urgente?
- **Técnico:** interruption-level time-sensitive en el payload de APNs y la capacidad Time Sensitive Notifications en el proyecto.
- **Origen:** nueva. **Reclasificación:** ios

### Los AirPods te leen los avisos (`airpods-anuncian`)

Con los AirPods puestos, Siri te lee los avisos de JARVIS que elijas y podés responder con la voz.

- **Ejemplo:** Caminando: «JARVIS: terminó la descarga del video». Respondés «mandáselo a Juani».
- **Web instalada:** parcial: Por probar: no está claro que iOS lo ofrezca para apps web.
- **App:** sí: Anunciar notificaciones funciona con apps nativas; se activa por app en Ajustes.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ninguno extra.
- **Límites:** Lo lee Siri con su voz. Responder hablando necesita un aviso con acción de respuesta.
- **Recomendación:** Sí: viene casi gratis con la app.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** app-instalable, avisos-con-botones
- **Preguntas:** ¿Qué te leen los AirPods?
- **Técnico:** Avisos con categoría de respuesta; iOS decide anunciar según el ajuste del usuario y el nivel del aviso.
- **Origen:** `airpods-anuncian`. **Reclasificación:** ios

## Pantalla de inicio y widgets

Lo que ves sin abrir la app.

### Widgets de JARVIS (`widgets-inicio`)

Ver de un vistazo lo que te importa y tocar para hablar o anotar, sin abrir la app.

- **Ejemplo:** Un widget mediano: «2 agentes trabajando · 1 aprobación · reunión 15:00» y un botón para hablar.
- **Web instalada:** parcial: Solo el widget de Atajos, con botones que corren atajos.
- **App:** sí: Widgets propios; sus botones ejecutan acciones sin abrir la app (iOS 17). También aparecen en StandBy.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** No son tiempo real: iOS los refresca unas decenas de veces por día. Desde iOS 26 el servidor puede pedir refrescos por push, con un cupo que fija iOS.
- **Recomendación:** Sí, pero elegí uno o dos que vayas a mirar de verdad.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable, pasarela-telefono
- **Preguntas:** ¿Qué widgets usarías de verdad?
- **Técnico:** WidgetKit con timeline y WidgetPushHandler (iOS 26). Los datos salen de /api/phone/status con el token del App Group; los botones son App Intents.
- **Origen:** nueva. **Reclasificación:** ios

## Pantalla bloqueada y Dynamic Island

Procesos en curso y accesos al lado del reloj.

### Actividades en vivo y Dynamic Island (`actividades-en-vivo`)

Mientras un agente trabaja, se genera un video o baja un archivo, ves el estado en la pantalla bloqueada y en la isla; al terminar, el resultado queda a un toque.

- **Ejemplo:** Pediste una página: en la isla ves «Construyendo · revisión» y al final «Lista · Abrir».
- **Web instalada:** no
- **App:** sí: ActivityKit, actualizada desde el servidor por push. También se ven en el Apple Watch y en CarPlay (iOS 26).
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Actividades en vivo (vienen activadas; se apagan en Ajustes).
- **Límites:** Duran hasta 8 horas activas. iOS limita las actualizaciones: sirven para cambios de etapa, no para un contador segundo a segundo. Si un proceso no sabe cuánto le falta, se ve la etapa y el tiempo transcurrido, nunca un porcentaje inventado.
- **Recomendación:** Sí, para los procesos largos que elijas.
- **Clase y esfuerzo:** base, L. **Verificación:** confirmada.
- **Depende de:** app-instalable, avisos-centrales
- **Preguntas:** ¿Qué procesos querés ver en vivo? · ¿Qué querés ver en cada actividad? · Al tocar la actividad…
- **Técnico:** Widget extension con ActivityConfiguration (pantalla bloqueada, isla compacta, mínima y expandida). Push-to-start y actualizaciones por APNs con apns-push-type liveactivity. Los productores (tasks, media, video, publicaciones) ya emiten etapas; el progreso solo se muestra cuando hay pasos o bytes reales.
- **Origen:** nueva. **Reclasificación:** ios
- **Referencias:** `apps/server/src/tasks`, `apps/server/src/push`

### Widgets y controles de la pantalla bloqueada (`widgets-bloqueo`)

Al lado del reloj: el próximo evento, cuántos agentes trabajan o un botón para dictarle algo.

- **Ejemplo:** Debajo de la hora: «● 2 agentes» y un botón de micrófono.
- **Web instalada:** no
- **App:** sí: Widgets de accesorio y controles de la pantalla bloqueada (iOS 18).
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** Espacio muy chico: un dato o un botón por widget.
- **Recomendación:** Sí, si usás una pantalla bloqueada personalizada: sale barato una vez hechos los widgets.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** widgets-inicio
- **Preguntas:** En la pantalla bloqueada…
- **Técnico:** Familias accessoryCircular, accessoryRectangular y accessoryInline, más ControlWidget.
- **Origen:** nueva. **Reclasificación:** ios

## Automatizaciones

Cosas que pasan solas según la hora, el lugar o lo que hacés. Todas se prenden y apagan desde un lugar.

### Buen día hablado (`buen-dia`)

Al apagar la alarma, JARVIS te cuenta cómo viene el día.

- **Ejemplo:** «Buen día. Tenés dos reuniones, el agente terminó la página y entró un lead que vale la pena.»
- **Web instalada:** sí: Atajo con la automatización «Alarma», que corre sola.
- **App:** sí: La automatización llama a la acción «Buen día» de la app: sin URL ni tokens a mano.
- **Atajos:** necesario
- **Hoy:** no: Hay un resumen de leads a las 10, nada más.
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** Ninguna app se entera sola de que apagaste la alarma: el disparador es de Atajos y lo creás una vez (en iOS 27 viene dentro del atajo). Que hable con el teléfono bloqueado está por probarse.
- **Recomendación:** Sí: es la automatización con más uso diario.
- **Clase y esfuerzo:** base, S. **Verificación:** con limitaciones.
- **Depende de:** eventos-iphone
- **Preguntas:** ¿Qué querés en el buen día? · El buen día llega…
- **Técnico:** Evento alarm.stopped a la pasarela; el servidor arma el resumen con las herramientas existentes y devuelve texto y audio con la voz de JARVIS.
- **Origen:** `buen-dia`. **Reclasificación:** compartida, atajos
- **Referencias:** `docs/iphone/architecture.md`

### Cierre del día al poner a cargar (`cierre-del-dia`)

Conectás el cargador a la noche y JARVIS te deja lo de mañana y lo que quedó pendiente.

- **Ejemplo:** «Mañana a las 9 tenés la llamada con el cliente. ¿Te pongo la alarma a las 7:30?»
- **Web instalada:** sí: Automatización «Cargador» de Atajos.
- **App:** sí: Igual, llamando a una acción de la app.
- **Atajos:** necesario
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** Solo dispara si cargás a la noche en el horario que fijes.
- **Recomendación:** Sí, si te gusta el buen día: comparten casi todo.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** eventos-iphone
- **Preguntas:** El cierre del día llega…
- **Técnico:** Evento charger.connected con ventana horaria en el servidor.
- **Origen:** `cierre-del-dia`. **Reclasificación:** compartida, atajos

### JARVIS cambia con tu modo Concentración (`contexto-trabajo-personal`)

En modo Trabajo te molesta solo con trabajo; en Personal, al revés; durmiendo, nada salvo lo urgente.

- **Ejemplo:** En modo Trabajo te llega «el cliente respondió», pero «terminó la descarga del recital» espera.
- **Web instalada:** parcial: Automatización de Concentración en Atajos que avisa al servidor.
- **App:** sí: Filtro de Concentración propio de la app: se elige en Ajustes, sin atajos.
- **Atajos:** opcional
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** Ninguna importante.
- **Recomendación:** Sí: con la app es configurarlo una vez en Ajustes.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** avisos-inteligentes
- **Preguntas:** Con los modos Concentración…
- **Técnico:** SetFocusFilterIntent (iOS 16) que informa el modo al servidor; el notificador usa el modo como una regla más.
- **Origen:** `contexto-trabajo-personal`. **Reclasificación:** ios, atajos

### Modo auto (`modo-auto`)

Al conectar CarPlay o el Bluetooth del auto: solo urgentes, todo hablado y resúmenes cortos.

- **Ejemplo:** Subís al auto: «Tenés 3 pendientes; el más importante es responderle al cliente».
- **Web instalada:** sí: Automatización «CarPlay» o «Bluetooth» de Atajos.
- **App:** sí: Igual; las actividades en vivo además se ven en la pantalla del auto (iOS 26).
- **Atajos:** necesario
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** Depende de que uses CarPlay o Bluetooth en el auto.
- **Recomendación:** Más adelante, si usás CarPlay.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** eventos-iphone, avisos-inteligentes
- **Preguntas:** En el auto…
- **Técnico:** Evento carplay.connected y carplay.disconnected; el notificador aplica la regla de manejo.
- **Origen:** `modo-auto`. **Reclasificación:** compartida, atajos

### Al llegar o salir de un lugar (`llegar-a-casa`)

Al llegar a casa, lo personal que esperó; al salir, lo que no te podés olvidar.

- **Ejemplo:** Llegás: «Te esperaban dos cosas personales. ¿Te las leo?».
- **Web instalada:** sí: Atajos detecta el lugar; JARVIS solo recibe «llegó a casa», nunca coordenadas.
- **App:** sí: Igual. La app podría vigilar lugares por su cuenta, pero no hace falta.
- **Atajos:** necesario
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ubicación para Atajos (no para JARVIS).
- **Límites:** Solo lugares que configures; nada de seguimiento.
- **Recomendación:** Más adelante.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** eventos-iphone
- **Preguntas:** ¿Qué lugares?
- **Técnico:** Eventos place.arrived y place.left con un nombre de lugar elegido por vos.
- **Origen:** `llegar-a-casa`. **Reclasificación:** atajos

### Etiquetas NFC como botones (`nfc-botones`)

Apoyás el iPhone en una etiqueta y pasa algo: empiezo a trabajar, me voy a dormir, arranco a entrenar.

- **Ejemplo:** Una etiqueta en el escritorio: la tocás y JARVIS pasa a modo trabajo y te dice qué hay pendiente.
- **Web instalada:** sí: Automatización NFC de Atajos, corre sola.
- **App:** sí: Además, una etiqueta con un link de JARVIS abre la app directo, sin configurar nada.
- **Atajos:** opcional
- **Hoy:** no
- **Costo:** Etiquetas NFC: unos pocos dólares. **Permisos:** Ninguno.
- **Límites:** Hay que tocar la etiqueta con la parte de arriba del iPhone.
- **Recomendación:** Probar con una etiqueta: si te sirve, sumás más.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** eventos-iphone
- **Preguntas:** ¿Dónde pondrías etiquetas?
- **Técnico:** Atajos: evento nfc.tag con el nombre de la etiqueta. App: lectura NFC en segundo plano de un link universal https://jarvis…/nfc/<nombre>.
- **Origen:** `nfc-botones`. **Reclasificación:** atajos, ios

### Al ponerte los AirPods (`airpods-conectar`)

Al conectar los AirPods, el iPhone te ofrece hablar con JARVIS o abre la llamada directo.

- **Ejemplo:** Te ponés los AirPods para salir: aparece «¿Hablamos?» y con un toque estás en llamada.
- **Web instalada:** parcial: Automatización «Bluetooth» de Atajos; abrir la app web desde el atajo está por probarse.
- **App:** sí: La automatización abre la llamada de la app.
- **Atajos:** necesario
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** El micrófono solo arranca con la app abierta: el atajo abre la llamada, no escucha a escondidas.
- **Recomendación:** Probarla si usás AirPods seguido.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** app-instalable, eventos-iphone
- **Preguntas:** Al ponerte los AirPods…
- **Técnico:** Automatización Bluetooth → App Intent «Abrir llamada» u «Ofrecer llamada» (aviso local).
- **Origen:** nueva. **Reclasificación:** atajos, ios

## Productividad

Agenda, recordatorios, alarmas, agentes y búsqueda.

### Tu agenda de JARVIS en el Calendario (`agenda-en-calendario`)

Lo que agenda JARVIS aparece en el Calendario del iPhone, el Watch y los widgets. Si querés, JARVIS también lee tus otros calendarios.

- **Ejemplo:** Le decís «agendame dentista el jueves a las 10» y aparece en el Calendario y en la muñeca.
- **Web instalada:** sí: Suscripción a un calendario privado: solo lectura, se refresca cada tanto.
- **App:** sí: Escribe en un calendario «JARVIS» al instante y, si lo permitís, lee los demás para no pisarte.
- **Atajos:** no
- **Hoy:** parcial: Agenda interna, sin salida al Calendario.
- **Costo:** 0 **Permisos:** Calendario: solo escribir, o acceso total si querés que lea.
- **Límites:** La suscripción la refresca iOS cuando quiere. Leer tus calendarios manda esos datos al servidor.
- **Recomendación:** Sí: la suscripción se puede hacer ya, antes de la app.
- **Clase y esfuerzo:** quick win, S. **Verificación:** confirmada.
- **Preguntas:** Con el Calendario…
- **Técnico:** Web: GET /api/calendar/<token>.ics de solo lectura con token rotable. App: EventKit con acceso de solo escritura (iOS 17) o completo.
- **Origen:** `agenda-en-calendario`. **Reclasificación:** compartida, backend, ios
- **Referencias:** `apps/server/src/agenda/calendar-store.ts`

### Recordatorios en la app Recordatorios (`recordatorios-apple`)

Los recordatorios de JARVIS aparecen en Recordatorios de Apple, también los de «cuando llegue a…», y los ven Siri y el Watch.

- **Ejemplo:** «Recordame comprar pilas cuando llegue al súper»: lo resuelve iOS, sin que JARVIS siga tu ubicación.
- **Web instalada:** parcial: Un atajo crea el recordatorio cuando el teléfono lo pide.
- **App:** sí: EventKit, con alarma por lugar que maneja iOS.
- **Atajos:** opcional
- **Hoy:** parcial: JARVIS ya recuerda por push; no usa la app Recordatorios.
- **Costo:** 0 **Permisos:** Recordatorios.
- **Límites:** Si lo completás en Recordatorios, JARVIS se entera la próxima vez que abrís la app.
- **Recomendación:** Sí: es la forma más privada de tener recordatorios por lugar.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable, cola-telefono
- **Preguntas:** Los recordatorios de JARVIS…
- **Técnico:** EKReminder con EKAlarm de proximidad. El servidor encola la acción y la app la ejecuta y confirma; si el iPhone no confirma, el estado queda «esperando dispositivo».
- **Origen:** `recordatorios-ubicacion`. **Reclasificación:** ios, atajos
- **Referencias:** `apps/server/src/tools/reminders-tools.ts`

### Alarmas y temporizadores de verdad (`alarmas-reales`)

«Despertame a las 7» o «avisame en 20 minutos» pone una alarma real que suena aunque el iPhone esté en silencio.

- **Ejemplo:** «JARVIS, temporizador de 12 minutos para la pasta»: cuenta regresiva en la isla y suena aunque estés en silencio.
- **Web instalada:** parcial: Un atajo crea la alarma en el Reloj (lo que se decidió el 8 de noviembre).
- **App:** sí: AlarmKit (iOS 26): alarmas propias con cuenta regresiva en la isla.
- **Atajos:** opcional
- **Hoy:** no
- **Costo:** 0 **Permisos:** Alarmas (iOS pregunta).
- **Límites:** Necesita iOS 26. Hay reportes de alarmas tardías cuando se programan muchas juntas.
- **Recomendación:** Sí: resuelve algo que hoy JARVIS no puede hacer.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable, cola-telefono
- **Técnico:** AlarmManager con Live Activity de cuenta regresiva. La orden viaja por la cola del teléfono y la app confirma.
- **Origen:** nueva. **Reclasificación:** ios, atajos

### Agentes y Construir desde Siri y la isla (`agentes-por-siri`)

Preguntar cómo van los agentes o arrancar un pedido por voz, y seguirlo en la isla.

- **Ejemplo:** «Oye Siri, preguntale a JARVIS cómo va la página»: «Está en revisión, falta poco».
- **Web instalada:** parcial: Por el atajo «JARVIS», sin isla.
- **App:** sí: Frases de Siri más actividades en vivo.
- **Atajos:** opcional
- **Hoy:** parcial: Las tareas y Construir ya avisan por push.
- **Costo:** 0 **Permisos:** Siri.
- **Límites:** Pedidos grandes conviene darlos en el chat: Siri corta las frases largas.
- **Recomendación:** Sí: sale casi gratis con Siri y las actividades en vivo.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** siri, actividades-en-vivo
- **Técnico:** Mismo intent de Siri con un dominio de tareas; las etapas de work.db alimentan la actividad en vivo.
- **Origen:** `agentes-por-siri`. **Reclasificación:** compartida, ios
- **Referencias:** `apps/server/src/tasks`

### Buscar en JARVIS desde Spotlight (`spotlight`)

Escribís en la búsqueda del iPhone y aparecen tus transferencias, notas y memorias de JARVIS.

- **Ejemplo:** Buscás «contrato» y aparece el PDF que le mandaste a JARVIS la semana pasada.
- **Web instalada:** no
- **App:** sí: Core Spotlight; en iOS 27 alimenta el índice que usa Siri.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** El índice vive en el teléfono: lo indexado queda guardado ahí.
- **Recomendación:** Más adelante.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable
- **Técnico:** CSSearchableIndex con títulos y descripciones, sin contenido completo; se borra al cerrar sesión.
- **Origen:** nueva. **Reclasificación:** ios

### Leads freelance que valen la pena (`leads-que-valen`)

Aviso inmediato solo para los pedidos que pasan tus criterios; el resto va al resumen de las 10.

- **Ejemplo:** Un pedido de React con buen presupuesto suena; uno de WordPress barato espera al resumen.
- **Web instalada:** sí: Lo decide el servidor.
- **App:** sí: Igual.
- **Atajos:** no
- **Hoy:** parcial: lead-hunter manda un push por cada hallazgo y hay un resumen diario, sin umbral.
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** Ninguna.
- **Recomendación:** Sí, dentro de los avisos con criterio.
- **Clase y esfuerzo:** quick win, S. **Verificación:** confirmada.
- **Depende de:** avisos-inteligentes
- **Técnico:** Umbral configurable en el notificador para la categoría leads.
- **Origen:** `leads-que-valen`. **Reclasificación:** backend
- **Referencias:** `apps/server/src/clients/lead-hunter.ts`

## Salud y finanzas

Datos sensibles: solo lo que elijas, resumido.

### Salud en el resumen (`salud-en-resumen`)

Sueño, pasos y entrenamientos en el buen día y en el cierre, para que JARVIS ajuste el día.

- **Ejemplo:** «Dormiste 5 horas: te muevo la tarea pesada a la tarde.»
- **Web instalada:** parcial: Un atajo que lee Salud, solo con el teléfono desbloqueado.
- **App:** sí: HealthKit, con lectura en segundo plano de lo que elijas.
- **Atajos:** opcional
- **Hoy:** no
- **Costo:** 0 **Permisos:** Salud, dato por dato.
- **Límites:** Son datos sensibles: se mandan resúmenes (horas de sueño, pasos del día), no el detalle. Con el teléfono bloqueado iOS no deja leer Salud.
- **Recomendación:** Probarla con un solo dato (sueño).
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable, buen-dia
- **Preguntas:** ¿Qué datos de Salud?
- **Técnico:** HKObserverQuery con entrega en segundo plano para los tipos elegidos; el servidor guarda solo agregados diarios.
- **Origen:** `salud-en-resumen`. **Reclasificación:** ios, reconsiderar

### Gimnasio y entrenamientos (`gimnasio`)

Al empezar a entrenar, tu rutina del día; al terminar, queda registrado cómo te fue.

- **Ejemplo:** Empezás el entrenamiento en el Watch y JARVIS te dice «hoy toca piernas, 4 ejercicios».
- **Web instalada:** sí: Automatización de entrenamiento o de lugar en Atajos.
- **App:** sí: Igual, más los datos del entrenamiento desde Salud.
- **Atajos:** necesario
- **Hoy:** no
- **Costo:** 0 **Permisos:** Salud, si querés registrar.
- **Límites:** El disparador de entrenamiento necesita un Apple Watch.
- **Recomendación:** Más adelante, si vas al gimnasio con regularidad.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** eventos-iphone
- **Preguntas:** En el gimnasio…
- **Técnico:** Eventos workout.started y workout.ended.
- **Origen:** `gimnasio`. **Reclasificación:** atajos

### Gastos con Apple Pay (`gastos-apple-pay`)

Pagás con Apple Pay y JARVIS te ofrece anotar el gasto o dividirlo en Tricount.

- **Ejemplo:** Pagás la cena: «¿La anoto en el Tricount del viaje?».
- **Web instalada:** sí: Automatización «Transacción» de Atajos, corre sola.
- **App:** sí: Igual. Leer Wallet directo (FinanceKit) solo existe para Apple Card en Estados Unidos.
- **Atajos:** necesario
- **Hoy:** parcial: Existe la herramienta de Tricount; no hay registro de gastos.
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** Comercio y monto a veces llegan vacíos. Solo pagos con Wallet.
- **Recomendación:** Probarla si pagás seguido con Apple Pay.
- **Clase y esfuerzo:** base, S. **Verificación:** con limitaciones.
- **Depende de:** eventos-iphone
- **Preguntas:** Después de un pago…
- **Técnico:** Evento wallet.transaction con comercio y monto; la herramienta tricount ya existe.
- **Origen:** `gastos-apple-pay`. **Reclasificación:** atajos
- **Referencias:** `apps/server/src/tools/tricount-tools.ts`

## Información personal

Ubicación y contactos, con el mínimo de datos.

### Dónde estoy, solo cuando pregunto (`ubicacion-puntual`)

«¿Qué farmacia hay abierta cerca?» usa tu ubicación en ese momento, y nada más.

- **Ejemplo:** Le preguntás por un café cerca y contesta con tres opciones a menos de 5 cuadras.
- **Web instalada:** sí: Geolocalización del navegador con permiso; hoy la política del servidor la bloquea.
- **App:** sí: Ubicación «mientras se usa», una sola lectura.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Ubicación mientras se usa.
- **Límites:** Sin seguimiento ni historial.
- **Recomendación:** Más adelante; es fácil cuando lo quieras.
- **Clase y esfuerzo:** quick win, S. **Verificación:** confirmada.
- **Preguntas:** Tu ubicación…
- **Técnico:** Permissions-Policy geolocation=(self) y una herramienta que pide una lectura al cliente activo.
- **Origen:** nueva. **Reclasificación:** compartida
- **Referencias:** `apps/server/src/http/security.ts`

### Contactos del iPhone (`contactos`)

JARVIS reconoce a la gente por cómo la tenés agendada en el iPhone.

- **Ejemplo:** «Mandale el PDF a Mati» encuentra a Matías aunque en WhatsApp figure con otro nombre.
- **Web instalada:** no
- **App:** sí: Desde iOS 18 podés compartir solo algunos contactos.
- **Atajos:** no
- **Hoy:** parcial: JARVIS ya conoce contactos de WhatsApp y Gmail.
- **Costo:** 0 **Permisos:** Contactos (algunos o todos).
- **Límites:** Manda datos de terceros al servidor y suma poco a lo que ya tiene.
- **Recomendación:** No por ahora: ya los conoce por WhatsApp y Gmail.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** app-instalable
- **Técnico:** CNContactStore con acceso limitado.
- **Origen:** nueva. **Reclasificación:** ios
- **Referencias:** `apps/server/src/contacts`

## Dispositivos

Apple Watch, CarPlay, Casa y el terminal de voz ARC.

### JARVIS en el Apple Watch (`apple-watch`)

Avisos con botones en la muñeca y actividades en vivo en el Smart Stack; más adelante, una app propia para hablarle.

- **Ejemplo:** Aprobás un envío desde el reloj sin sacar el teléfono.
- **Web instalada:** parcial: Los avisos web se reflejan en el Watch, sin botones.
- **App:** sí: Avisos y actividades en vivo llegan solos. Una app de Watch es otro proyecto en SwiftUI.
- **Atajos:** no
- **Hoy:** parcial: Los avisos web ya se reflejan.
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** La app propia del Watch no reutiliza la web.
- **Recomendación:** Sí a lo que viene gratis; la app propia, más adelante.
- **Clase y esfuerzo:** base, S. **Verificación:** confirmada.
- **Depende de:** avisos-con-botones, actividades-en-vivo
- **Preguntas:** En el Apple Watch…
- **Técnico:** Sin código extra para avisos y actividades. Una app watchOS sería un target SwiftUI con el mismo token de la pasarela.
- **Origen:** nueva. **Reclasificación:** ios

### JARVIS en CarPlay (`carplay-voz`)

Abrís JARVIS en la pantalla del auto y conversás por voz, como ChatGPT en CarPlay.

- **Ejemplo:** Manejando: tocás JARVIS en CarPlay y le pedís que reprograme la reunión.
- **Web instalada:** no
- **App:** sí: Categoría de apps conversacionales por voz (iOS 26.4). Apple tiene que otorgar el permiso a la cuenta de la empresa.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Entitlement de CarPlay, a pedir a Apple.
- **Límites:** Sin palabra de activación: se abre a mano. Solo voz, sin texto en pantalla. Depende de que Apple lo apruebe.
- **Recomendación:** Más adelante, y solo si usás CarPlay: necesita aprobación de Apple.
- **Clase y esfuerzo:** experimental, L. **Verificación:** requiere aprobación de Apple.
- **Depende de:** llamada-en-segundo-plano
- **Técnico:** Escena CarPlay con CPVoiceControlTemplate y el cliente de voz nativo.
- **Origen:** nueva. **Reclasificación:** ios

### Configurar el terminal ARC desde el iPhone (`esp32-bluetooth`)

Cuando el terminal de voz esté listo, el iPhone lo empareja y le pasa el Wi-Fi por Bluetooth.

- **Ejemplo:** Enchufás el ARC, abrís JARVIS y en 30 segundos queda conectado.
- **Web instalada:** no: Safari no tiene Web Bluetooth.
- **App:** sí: CoreBluetooth o AccessorySetupKit (iOS 18).
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Bluetooth.
- **Límites:** Depende del hardware, que está pendiente.
- **Recomendación:** Más adelante, cuando el ARC exista.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable
- **Técnico:** Servicio BLE de aprovisionamiento en el firmware y emparejamiento con /api/devices.
- **Origen:** nueva. **Reclasificación:** ios
- **Referencias:** `docs/device.md`

### Controlar la casa (Apple Home) (`casa-homekit`)

«Apagá las luces del living» desde JARVIS.

- **Ejemplo:** Al irte a dormir, JARVIS apaga las luces y te dice lo de mañana.
- **Web instalada:** no
- **App:** sí: HomeKit.
- **Atajos:** opcional
- **Hoy:** no
- **Costo:** 0 **Permisos:** Casa.
- **Límites:** Solo con accesorios compatibles con Apple Home. Siri ya lo hace.
- **Recomendación:** No, salvo que tengas Casa armada y quieras combinarlo con otras rutinas.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Depende de:** app-instalable
- **Técnico:** HMHomeManager con acciones encoladas por la cola del teléfono.
- **Origen:** nueva. **Reclasificación:** ios

## Voz y audio

Llamadas más estables, más rápidas y con mejor audio.

### Audio nativo en las llamadas (`audio-nativo`)

Mejor cancelación de eco para interrumpirlo con el altavoz, cambio limpio entre AirPods y altavoz, y la llamada vuelve sola después de una llamada telefónica o de Siri.

- **Ejemplo:** Estás con JARVIS por el altavoz, te entra una llamada, cortás y JARVIS sigue donde estaba.
- **Web instalada:** parcial: Las mejoras posibles en la web van en «Llamadas que no se cortan».
- **App:** sí: AVAudioEngine con el procesamiento de voz del sistema.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0 **Permisos:** Micrófono.
- **Límites:** Cambia la captura y la reproducción en el teléfono; el servidor y el protocolo quedan iguales. Primero se mide la línea base.
- **Recomendación:** Sí, después de medir cómo andan hoy las llamadas.
- **Clase y esfuerzo:** grande, L. **Verificación:** confirmada.
- **Depende de:** app-instalable, llamadas-estables
- **Preguntas:** Para interrumpirlo mientras habla…
- **Técnico:** Plugin Swift con AVAudioSession (voiceChat, allowBluetoothHFP), voice processing de AVAudioEngine, avisos de interrupción y de cambio de ruta. En primer plano manda PCM a la vista web; en segundo plano lo usa el cliente nativo.
- **Origen:** nueva. **Reclasificación:** ios
- **Referencias:** `apps/web/src/audio/engine.ts`

### Voz más rápida (`voz-mas-rapida`)

Que JARVIS empiece a contestar antes: preparar la respuesta durante la pausa, mandar el texto a la voz mientras sale y mantener el modelo listo durante la llamada.

- **Ejemplo:** De unos 2,3 segundos hasta oír la respuesta a menos de 1,8.
- **Web instalada:** sí: Es del servidor: mejora web y app a la vez.
- **App:** sí: Igual.
- **Atajos:** no
- **Hoy:** parcial: Sin herramientas: oído en el teléfono p50 2,34 s, p95 8,4 s.
- **Costo:** 0 **Permisos:** Ninguno.
- **Límites:** No tocar parámetros probados sin datos nuevos: desde el 1 de diciembre hubo solo 6 turnos de voz.
- **Recomendación:** Primero entender por qué dejaste de usar las llamadas.
- **Clase y esfuerzo:** quick win, M. **Verificación:** confirmada.
- **Depende de:** llamadas-estables
- **Técnico:** Generación especulativa en el endpointing, TTS por WebSocket en streaming y proceso de Claude caliente. Ver docs/voice-call.md.
- **Origen:** `voz-mas-rapida`. **Reclasificación:** backend, compartida
- **Referencias:** `docs/voice-call.md`, `infra/scripts/voice-report.mjs`

### Transcribir en el iPhone (`stt-en-el-telefono`)

El iPhone transcribe lo que decís, sin mandar el audio a un servicio externo.

- **Ejemplo:** Dictás una nota larga y la transcripción sale del propio teléfono.
- **Web instalada:** no
- **App:** sí: SpeechAnalyzer (iOS 26), en el teléfono; los primeros reportes incluyen español.
- **Atajos:** no
- **Hoy:** no
- **Costo:** Ahorra minutos de transcripción. **Permisos:** Micrófono y reconocimiento de voz.
- **Límites:** Hay que compararlo con la transcripción actual (310 ms y buena calidad). No anda en el simulador ni en algunos iPhone viejos.
- **Recomendación:** Probarla cuando exista el audio nativo.
- **Clase y esfuerzo:** experimental, M. **Verificación:** a probar en el iPhone.
- **Depende de:** audio-nativo
- **Técnico:** SpeechTranscriber con locale es; el servidor acepta texto en vez de audio para ese turno.
- **Origen:** nueva. **Reclasificación:** ios

### La voz de JARVIS dentro de Siri (`voz-jarvis-en-siri`)

En vez de que Siri lea la respuesta con su voz, se reproduce un audio con la voz de JARVIS.

- **Ejemplo:** «Oye Siri, preguntale a JARVIS…» y contesta JARVIS, con su voz.
- **Web instalada:** parcial: El atajo reproduce el audio que devuelve el servidor.
- **App:** parcial: El intent puede reproducir audio; si Siri lo permite sin abrir la app está por probarse.
- **Atajos:** opcional
- **Hoy:** no
- **Costo:** Unos segundos de voz por respuesta. **Permisos:** Ninguno.
- **Límites:** No probado.
- **Recomendación:** Probarla rápido junto con Siri.
- **Clase y esfuerzo:** experimental, S. **Verificación:** a probar en el iPhone.
- **Depende de:** siri
- **Técnico:** La pasarela devuelve un audio corto; el atajo usa «Reproducir sonido» y el intent, AVAudioPlayer.
- **Origen:** `voz-jarvis-en-siri`. **Reclasificación:** atajos, ios

## Seguridad

Entrar y aprobar con Face ID.

### Entrar y aprobar con Face ID (`face-id`)

Sin contraseña: Face ID para entrar y, si querés, para aprobar lo delicado.

- **Ejemplo:** Instalás la app y entrás mirando el teléfono.
- **Web instalada:** sí: Passkeys en Safari y en la app web.
- **App:** sí: Passkeys en la app (con dominio asociado) y Face ID para abrirla si querés.
- **Atajos:** no
- **Hoy:** no: Hoy hay una sola contraseña.
- **Costo:** 0 **Permisos:** Face ID.
- **Límites:** La contraseña queda como respaldo.
- **Recomendación:** Sí: con dos formas de abrir JARVIS, entrar con Face ID se vuelve más útil.
- **Clase y esfuerzo:** base, M. **Verificación:** confirmada.
- **Preguntas:** Face ID para…
- **Técnico:** WebAuthn en el servidor (necesita migración y una dependencia), webcredentials en el dominio asociado y LocalAuthentication para el bloqueo opcional de la app.
- **Origen:** `face-id`. **Reclasificación:** compartida
- **Referencias:** `apps/server/src/auth/sessions.ts`

## Integraciones adicionales

Inteligencia que corre en el propio iPhone.

### Inteligencia en el iPhone para cosas chicas (`modelo-local`)

El modelo de Apple que corre en el teléfono resume avisos, clasifica lo que compartís o contesta cosas simples, sin gastar tu plan ni el servidor.

- **Ejemplo:** Compartís 10 fotos y el iPhone las separa en «comprobantes» y «personales» antes de subir.
- **Web instalada:** no
- **App:** sí: Foundation Models (iOS 26), gratis y sin conexión.
- **Atajos:** no
- **Hoy:** no
- **Costo:** 0; ahorra cuota. **Permisos:** Ninguno.
- **Límites:** Solo en un iPhone con Apple Intelligence (15 Pro o posterior). Es un modelo chico: no reemplaza a Claude. El español hay que confirmarlo en tu teléfono.
- **Recomendación:** Probarla si tu iPhone lo soporta.
- **Clase y esfuerzo:** experimental, M. **Verificación:** a probar en el iPhone.
- **Depende de:** app-instalable
- **Técnico:** LanguageModelSession con salidas estructuradas para clasificar y resumir. El servidor sigue decidiendo lo importante.
- **Origen:** nueva. **Reclasificación:** ios

## Base técnica

No requieren una decisión del dueño: las decide la implementación cuando una propuesta aprobada las necesita.

### La app JARVIS instalable (`app-instalable`)

Un contenedor nativo que abre el mismo JARVIS de siempre: login, chat, llamadas, Construir, Transferencias. Todo cambio de pantalla llega a la web y a la app a la vez.

- **Estado:** Prueba de concepto en la rama feat/ios-app; compila en CI para el simulador. Falta la firma para instalarla en tu iPhone.
- **Depende de:** firma-y-entrega
- **Reclasificación:** ios
- **Referencias:** `apps/ios/capacitor.config.json`, `apps/ios/ios/App/App/CapacitorView.swift`

### Pasarela del teléfono (`pasarela-telefono`)

Una sola puerta HTTP para el iPhone, con tokens por dispositivo, revocables y con permisos acotados. La usan los atajos, la app, la extensión de Compartir, los widgets y Siri.

- **Estado:** Pendiente. Hay tokens de dispositivo en devices/, pero dan acceso total por WebSocket y no hay ninguno emparejado.
- **Reclasificación:** backend, compartida
- **Referencias:** `apps/server/src/devices/device-gateway.ts`

### Notificador central (`avisos-centrales`)

Los eventos pasan por un solo lugar que aplica prioridades, preferencias, horario y agrupación, y recién después elige Web Push o APNs por dispositivo.

- **Estado:** Pendiente. Hoy cada productor arma su push y sale a todas las suscripciones.
- **Reclasificación:** backend, compartida
- **Referencias:** `apps/server/src/push`, `apps/server/src/worker`

### Un aviso, una sola vez (`avisos-sin-duplicados`)

Un registro de dispositivos: cada aviso sale una vez por dispositivo; si tenés app y web en el mismo iPhone, llega por uno solo.

- **Estado:** Pendiente. Siguen las 4 suscripciones del mismo iPhone.
- **Depende de:** avisos-centrales
- **Reclasificación:** backend, compartida
- **Referencias:** `apps/server/src/push/subscriptions.ts`

### Tocar un aviso te lleva al lugar exacto (`avisos-al-lugar-exacto`)

Web: la opción navigate en vez de data.url. App: links universales. Más el número en el ícono.

- **Estado:** Pendiente.
- **Reclasificación:** compartida
- **Referencias:** `apps/web/public/sw.js`

### Recepción central de contenido (`recepcion-central`)

Lo que llega desde Compartir, los atajos o la web entra por un solo endpoint y termina en Transferencias, el chat o un agente según lo que elijas.

- **Estado:** Pendiente. Hoy hay adjuntos del chat y Transferencias, cada uno con su ruta.
- **Depende de:** pasarela-telefono
- **Reclasificación:** backend, compartida
- **Referencias:** `apps/server/src/attachments`, `apps/server/src/transfers`

### Eventos del iPhone (`eventos-iphone`)

Las automatizaciones (alarma, cargador, lugares, NFC, Wallet) le avisan al servidor por una sola ruta; cada regla se prende o apaga desde Configuración.

- **Estado:** Pendiente.
- **Depende de:** pasarela-telefono
- **Reclasificación:** backend, atajos

### Cola de acciones del teléfono (`cola-telefono`)

Cuando JARVIS necesita que el iPhone haga algo (una alarma, un recordatorio), lo encola; el teléfono lo hace y confirma. Nunca se da por hecho sin esa confirmación.

- **Estado:** Pendiente.
- **Depende de:** pasarela-telefono
- **Reclasificación:** backend, compartida

### Sección iPhone en Configuración (`seccion-iphone`)

Detecta qué soporta este dispositivo, lista dispositivos y accesos con botón para revocar, prende y apaga cada automatización y muestra la versión de la app.

- **Estado:** Pendiente. Configuración ya muestra el estado de los avisos.
- **Depende de:** pasarela-telefono
- **Reclasificación:** compartida
- **Referencias:** `apps/web/src/ui/SettingsSheet.tsx`

### Llamadas que no se cortan (y medirlas) (`llamadas-estables`)

Pantalla encendida durante la llamada, recuperar el micrófono cuando iOS lo silencia y registrar por qué termina cada llamada. Sirve a la web y es la línea base del audio nativo.

- **Estado:** Pendiente. session.ts pide wake lock solo al dictar.
- **Reclasificación:** pwa, compartida
- **Referencias:** `apps/web/src/conversation/session.ts`

### Compilación, firma y actualizaciones (`firma-y-entrega`)

CI compila en macOS gratis (repo público). La firma corre aparte, con secretos que ningún agente ve. Los cambios web llegan al instante; los nativos, como versión nueva por TestFlight o enlace privado.

- **Estado:** Diseñado. Espera el acceso de Apple que pueda darte la empresa.
- **Reclasificación:** ios
- **Referencias:** `docs/iphone/signing.md`, `.github/workflows/ios.yml`

### Regla permanente para los agentes (`instrucciones-agentes`)

Una vez aprobada la arquitectura, CLAUDE.md (la única fuente de instrucciones de los agentes) dice que todo cambio compartido considera web de escritorio, web móvil e iOS, con su checklist de pruebas.

- **Estado:** Espera tu aprobación de la arquitectura.
- **Reclasificación:** compartida
- **Referencias:** `CLAUDE.md`

## Descartadas

- **Decir «JARVIS» sin tocar nada** (`palabra-activacion`): iOS no deja que una app escuche siempre. Durante una llamada abierta sí escucha, y con el botón de acción o Siri se llega en un gesto.
- **Publicar en la App Store** (`app-store`): Fuera de alcance por decisión tuya. Además, Apple rechazaría una app que carga una web remota.
- **Alertas críticas** (`alertas-criticas`): Requieren aprobación de Apple y son para salud o seguridad. Los avisos sensibles al tiempo cubren lo urgente.
- **Migrar la voz a WebRTC** (`webrtc`): Duplicaría el pipeline de voz sin ganancia medida; el WebSocket actual sirve a web y app.
- **Un servidor MCP aparte para el iPhone** (`mcp-iphone-aparte`): Las herramientas del teléfono van al MCP interno jarvis como las demás 89.
- **Accesos, compartir y archivos desde el manifest** (`manifest-extras`): Safari en iOS no los soporta; la app nativa y los atajos los reemplazan.

## Fusionadas desde la versión 1

- `atajo-jarvis` → `siri`: La app trae las frases de Siri; el atajo queda para la web.
- `abrir-app-desde-atajo` → `boton-accion`: La app abre la llamada con un control propio.
- `recordatorios-ubicacion` → `recordatorios-apple`: Los recordatorios por lugar los maneja iOS en la app Recordatorios.
- `audio-de-llamada` → `llamadas-estables`: La sesión de audio web es parte de estabilizar las llamadas.
- `pantalla-bloqueada-media` → `llamada-en-segundo-plano`: Con audio nativo, los controles de la pantalla bloqueada pasan a ser posibles.
