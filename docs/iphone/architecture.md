# Arquitectura propuesta: JARVIS en el iPhone

Propuesta pendiente de aprobación del dueño (`decisions.md`). Nada de esto está implementado.

## Principios

- **El teléfono es delgado.** Los atajos solo transportan: preguntan al servidor qué hacer y lo hacen. Una función nueva no exige reinstalar nada.
- **Se reusa lo que hay.** Tokens de `devices/`, el orquestador y la sesión continua, la política de contenido de terceros de `tools/runner.ts`, el outbox, adjuntos, transferencias y la agenda.
- **Estados honestos.** El servidor nunca da por hecha una acción que el iPhone no confirmó.
- **Nada pesado en el VPS.** Endpoints HTTP, un ICS y reglas; ninguna dependencia de infraestructura nueva.
- **Datos mínimos.** Eventos con etiqueta de lugar, nunca coordenadas; retención de 30 días; logs sin cuerpos.

## Piezas

```
iPhone
├─ App instalada (PWA) ── /ws ──────────────────┐
├─ Atajo «JARVIS» (Siri, botón, Watch, CarPlay)  │
├─ Atajo «Compartir con JARVIS» (menú Compartir) ├─ Caddy ─ server
├─ Automatizaciones (alarma, cargador, NFC, …)   │          ├─ /api/phone/*  (Bearer token de dispositivo)
└─ Calendario (suscripción ICS) ─────────────────┘          ├─ /api/calendar/<token>.ics
                                                            ├─ orquestador, herramientas, outbox
Servicio de push de Apple ◄── outbox (niveles, agrupación) ─┘
```

## Pasarela del teléfono (`/api/phone/*`)

**Autenticación.**
- `Authorization: Bearer <token>`, emitido desde Configuración con un nombre («iPhone», «Watch»).
- Se guarda con hash en `devices`, se muestra una sola vez y se revoca al instante.
- El token del ICS es aparte.

**Permisos por token.** Ninguno es de administración.

| Permiso | Permite |
| --- | --- |
| `ask` | pedir un turno en la conversación continua |
| `capture` | mandar texto, links y archivos |
| `events` | reportar eventos del teléfono |
| `queue` | leer y confirmar acciones pendientes |
| `status` | leer estado de tareas, agentes y servidor |

**Endpoints.**

| Método y ruta | Uso |
| --- | --- |
| `POST /api/phone/step` | Protocolo del atajo intérprete (abajo) |
| `POST /api/phone/capture` | Contenido del menú Compartir; multipart, hasta 64 MB como adjunto y más como transferencia |
| `POST /api/phone/events` | `{ type, label?, data? }` → reglas |
| `GET /api/phone/queue` | Acciones pendientes para este dispositivo |
| `POST /api/phone/queue/:id` | `{ status: completed \| failed, result?, error? }` |

**Protección.**
- Límite por token: 30 pedidos por minuto.
- Header `Idempotency-Key`: el atajo genera un UUID por ejecución.
- Ventana de 5 minutos sobre `X-Phone-Time` contra repeticiones.
- Cuerpo máximo por ruta.
- Auditoría en `phone_requests`: dispositivo, ruta, estado, duración; nunca contenido.

**Política.**
- Un pedido del teléfono es un turno del dueño.
- Si el turno lee contenido de terceros (un link compartido, un PDF), las herramientas que cambian estado esperan el OK en el chat, como hoy.
- Un token nunca aprueba nada.

## Protocolo del atajo intérprete

Un solo atajo, «JARVIS», ejecuta un bucle de hasta 8 pasos:

```
pedido:    { "session": "…", "input": { "kind": "start" | "text" | "choice" | "file", "value": "…" } }
respuesta: { "session": "…", "step": "dictate" | "choose" | "speak" | "open" | "done",
             "text": "…", "options": ["…"], "url": "https://…", "queue": [ … ] }
```

- `dictate`: el atajo dicta en español y manda el texto.
- `choose`: muestra un menú con `options`.
- `speak`: dice `text` (o reproduce un audio si se adopta la voz de JARVIS) y sigue.
- `open`: abre `url` (Mapas, la app, un archivo).
- `done`: termina.
- `queue`: acciones del teléfono para ejecutar en el mismo viaje.

**Turnos largos.** Atajos y Siri cortan pedidos largos. El servidor espera hasta unos 8 s. Si el turno no terminó, responde «Te aviso cuando esté», y el resultado llega por push y queda en el chat. El valor exacto se fija con la prueba en el teléfono.

**Continuidad.** La conversación es una sola sesión continua (decisión del 25-11): lo dicho por Siri aparece en el chat de la app y en un futuro ESP32. El turno se marca con su origen (`shortcut`) para las métricas.

**Distribución.**
- El atajo se genera con Cherri, que compila a `.shortcut`, y se firma: con `shortcuts sign` si hay una Mac, o con HubSign si no.
- Si no se quiere usar un servicio de terceros para firmar, se arma a mano una vez con la guía de la sección Integración iPhone y se guarda como link de iCloud.
- El token entra como pregunta de importación: no vive en el archivo compartido.

## Eventos del iPhone

- Automatizaciones personales, en «Ejecutar al instante», que hacen `POST /api/phone/events`.
- Tipos: `alarm.stopped`, `sleep.woke`, `charger.connected`, `charger.disconnected`, `carplay.connected`, `focus.on`, `focus.off`, `place.arrived`, `place.left`, `nfc.<etiqueta>`, `workout.ended` y `wallet.payment`.
- Cada tipo activa reglas que se prenden y apagan en Integración iPhone. Ejemplos:
  - alarma → buen día;
  - cargador de noche → cierre del día y procesar la cola;
  - Focus trabajo → contexto trabajo.
- Se guarda tipo, etiqueta y hora durante 30 días. Lugares como etiquetas, nunca coordenadas.
- Wallet guarda comercio y monto, nunca datos de la tarjeta.

## Cola de acciones del teléfono

- Tabla `phone_actions`: `id`, `device_id`, `kind`, `payload`, `state`, `created_at`, `expires_at`, `result`, `error`.
- Estados: `pending`, `awaiting_device`, `awaiting_approval`, `executing`, `completed`, `failed`, `expired`, `cancelled`.
- Tres clases de acción, y JARVIS dice cuál es:
  - **A. Ejecuta el servidor.** Agenda interna, ICS, links, avisos.
  - **B. Ejecuta el iPhone en su próxima ejecución.** Alarma, recordatorio de Apple con ubicación, guardar en Archivos, abrir Mapas. Se ejecuta al abrir el atajo, al despertar o al cargar.
  - **C. Necesita al dueño.** Algo que pide desbloquear o elegir, o un OK por contenido de terceros.
- **Herramientas nuevas en el MCP `jarvis`** (no un MCP aparte):
  - `phone_queue_action`: encola y devuelve el estado;
  - `phone_status`: última comunicación, contexto y pendientes.
- El chat muestra una tarjeta con el estado real.

## Política de avisos

| Nivel | Cuándo | Ejemplos actuales |
| --- | --- | --- |
| urgente | siempre, también en horario de silencio | recordatorios, OK que bloquea trabajo, servidor caído que afecta el chat, código para vincular WhatsApp |
| normal | al momento, salvo horario de silencio o app abierta | tarea terminada, video, edición, descarga, página o app lista |
| resumen | nunca interrumpe: va al resumen y al badge | leads bajo el umbral, estudios de chats, mantenimiento, WhatsApp caído y recuperado solo |

- **App abierta.** No se manda push si un cliente está conectado y visible. Hace falta que el cliente informe su visibilidad: es un cambio en contracts.
- **Agrupación.** Una ventana de 2 minutos por fuente: «3 descargas listas». En iOS los `tag` no reemplazan avisos.
- **Destino.** Va con `navigate` o Declarative Web Push, y el número de pendientes con `setAppBadge` o `app_badge`.
- **Suscripciones.** Una por dispositivo, atada a la sesión que la creó; la reinstalación reemplaza la anterior.

## ICS de la agenda

- `GET /api/calendar/<token>.ics`: eventos de `calendar_events` desde 30 días atrás hasta 365 adelante, con recurrencias como `RRULE`.
- Solo lectura. El token se rota desde Configuración.

## Cambios con dueño único

Pedirlos al responsable de integración antes de implementar:
- **Migraciones.**
  - `push_subscriptions.device_id`;
  - permisos y tipo en `devices`;
  - tablas `phone_requests`, `phone_events` y `phone_actions`;
  - origen del turno (`turns.input_mode` hoy acepta solo `text` y `voice`);
  - credenciales WebAuthn si se aprueba Face ID.
- **Contracts.**
  - visibilidad del cliente;
  - tarjeta `phone_action`;
  - entradas de `phone_queue_action` y `phone_status` en `toolInputs`.

## Reversión

- Cada módulo va detrás de su configuración y se apaga sin tocar el resto.
- Las migraciones solo agregan columnas o tablas.
- Revocar los tokens desconecta todos los atajos al instante.
