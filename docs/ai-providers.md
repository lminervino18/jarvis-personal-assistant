# Motores de IA: Claude, Codex y Antigravity

Estado al 2026-12-04: **implementado y validado localmente en los tres proveedores dentro de sus cuotas actuales; pendiente de validación productiva en el VPS**. La rama `feat/ai-provider-failover` permite elegir **Claude Code**, **Codex** o **Google Antigravity** (desde 2026-12-10 se elige una prioridad por tipo de trabajo, con respaldo automático: ver «Prioridad en Configuración» al final), con failover seguro entre los tres proveedores para chat, voz, WhatsApp del dueño, completaciones auxiliares (páginas, estudios de chats, momentos y editor de video), tareas delegadas (`agent-runner`), Construir y el constructor de apps. Cada proveedor asigna automáticamente sus propios modelos según la responsabilidad de JARVIS sin exigir configuración manual por agente.

## Auditoría de la arquitectura y generalización

| Componente | Ruta | Comportamiento multiproveedor |
| --- | --- | --- |
| Chat, voz y WhatsApp del dueño | `conversation/orchestrator.ts`, `main.ts`, `ws/` | `ProviderRouter` implementa `ModelRuntime`. Los mensajes y la memoria siguen siendo propios de JARVIS en `jarvis.db`; los IDs nativos se prefijan (`codex:`, `antigravity:`) para evitar `resume` cruzados. |
| Herramientas personales | `tools/mcp-server.ts`, `tools/runner.ts`, `runtime/antigravity-mcp.ts` | Claude usa MCP en proceso; Codex usa `dynamicTools` por App Server; Antigravity usa un servidor MCP Streamable HTTP efímero por turno en `127.0.0.1` con Bearer aleatorio + hook `PreToolUse`. La validación, el registro del origen de los datos y la idempotencia siguen en JARVIS. |
| Resúmenes y generación auxiliar | `runtime/claude-runtime.ts`, `runtime/codex-runtime.ts`, `runtime/antigravity-runtime.ts`, `pages/`, `integrations/whatsapp/`, `downloads/`, `video-worker.ts` | `CompletionRequest` declara `role` semántico (`fast`, `chat`, `completion`). `ProviderRouter` quita modelos ajenos al proveedor destino y aplica failover ante cuota, auth o indisponibilidad (incluido `video-worker`). |
| Tareas programadas y agentes | `tasks/agent-provider-router.ts`, `tasks/claude-agent-backend.ts`, `tasks/codex-agent-backend.ts`, `tasks/antigravity-agent-backend.ts` | El worker de recordatorios no necesita modelo. El runner de desarrollo enruta fases `planner` / `executor` / `reviewer` por orden configurable con transferencia de estado Git seguro y herramientas de archivo/comando aisladas. |
| Construir y apps | `build-chat/build-session.ts`, `apps/app-builder.ts` | Iteran por el orden de **Creación** de proveedores habilitados. Claude conserva su sesión nativa; Codex y Antigravity comparten el puente acotado (`pasos`, `servidor`, `publicar`), revisor independiente en copia descartable y publicador firmado. |
| Frontend | `apps/web/src/ui/AIGroup.tsx`, `apps/web/src/ui/ChatView.tsx` | Dos tarjetas de prioridad, **Charla** y **Construir**: en cada una el dueño elige **un solo** motor como primera opción (con su ícono y su color) y el resto queda detrás como respaldo automático; permite además habilitar/deshabilitar cada motor, seleccionar la familia de modelos de Antigravity (Automático Gemini → Claude, Solo Gemini o Solo Claude) y consultar consumo real por ventana. |

## Asignación automática de modelos por responsabilidad

Centralizada en `apps/server/src/runtime/model-profiles.ts`. El dueño solo elige el proveedor (o modo automático); JARVIS selecciona el modelo y esfuerzo adecuados para cada tarea:

| Responsabilidad (`ModelRole`) | Uso en JARVIS | Claude Code | Codex (ChatGPT Plus) | Antigravity — pool Gemini | Antigravity — pool Claude |
| --- | --- | --- | --- | --- | --- |
| `chat` | Conversación principal, voz y `@jarvis` en WhatsApp | `claude-sonnet-5-5` (low) | Modelo por defecto de `model/list` (low) | `gemini-4-hydrogen-medium` | `claude-sonnet-5-5-low` |
| `fast` | Resúmenes de sesión y estudios de chats | `claude-haiku-5-5` (low) | Modelo rápido/mini si existe en catálogo, si no default (low) | `gemini-4-hydrogen-low` | `claude-sonnet-5-5-low` |
| `completion` | Páginas web, MomentFinder y planificador de edición de video | `claude-sonnet-5-5` (medium) | Modelo por defecto (medium) | `gemini-4-carbon-medium` | `claude-sonnet-5-5-medium` |
| `planner` | Planificación de tareas y criterios verificables | `claude-sonnet-5-5` (medium) | Modelo por defecto (high) | `gemini-4-neon-medium` | `claude-opus-5-5-low` (fallback Sonnet high) |
| `executor` | Ejecución de tareas, Construir y Apps | `claude-sonnet-5-5` (medium) | Modelo por defecto (medium) | `gemini-4-carbon-medium` | `claude-sonnet-5-5-medium` |
| `reviewer` | Revisión independiente en copia aislada | `claude-sonnet-5-5` (medium) | Modelo por defecto (high) | `gemini-4-neon-medium` | `claude-sonnet-5-5-high` |
| `subagent` | Subagente explorador de solo lectura | `claude-haiku-5-5` (low) | Modelo rápido/default (low) | `gemini-4-hydrogen-low` | `claude-sonnet-5-5-low` |

Cada elección en Codex y Antigravity se valida dinámicamente contra el catálogo vivo del proveedor (`model/list` / `agy models`) y degrada al mejor modelo disponible de la familia si la cuenta no habilita un tier específico (por ejemplo, una cuenta gratuita o trial de Antigravity que solo disponga de `gemini-4-hydrogen-*`). Las variables de entorno (`CLAUDE_MODEL`, `CODEX_MODEL`, `CODEX_PLANNER_MODEL`, `ANTIGRAVITY_PLANNER_MODEL`, etc.) siguen disponibles como overrides opcionales.

## Diseño implementado por proveedor

### Claude Code

- Usa el **Claude Agent SDK** oficial con la suscripción del dueño (sin API keys).
- `ClaudeAgentRuntime.complete()` ahora propaga errores tipados (`RuntimeCompletionError`) con `code` (`quota_exceeded`, `auth_failed`, `unavailable`) y `retryAfterMs` cuando `rate_limit_event` rechaza la solicitud o detecta sobreuso no permitido, habilitando failover confiable también en resúmenes, páginas, WhatsApp y edición de video.
- `runtime/plan-usage.ts` observa pasivamente `rate_limit_event` del SDK, persiste ventanas en archivo `0600` y respeta `CLAUDE_ALLOW_OVERAGE`. Nunca envía probes privados ni inventa porcentajes.

### Codex (ChatGPT Plus)

- Usa `codex app-server` oficial por stdio (en producción aislado en el contenedor `codex-sidecar` unido por socket Unix privado `/codex-bridge/bridge.sock`).
- Preflight obligatorio con `account/read` (`type=chatgpt`) y `account/rateLimits/read`: acepta uso incluido autorizado o créditos ChatGPT **ya existentes** (nunca compra créditos ni usa `OPENAI_API_KEY`).
- `CodexRuntime` y `CodexAgentBackend` usan `model/list`, esfuerzo por rol (`low`/`medium`/`high`), captura de métricas de tokens cuando se reportan y parsing resiliente de JSON estructurado.
- En el chat, cualquier ítem de Codex fuera de texto, razonamiento, plan, búsqueda web y herramientas de JARVIS corta el turno. La única excepción es que Codex liste sus propios recursos MCP (`list_mcp_resources`, `list_mcp_resource_templates` del servidor `codex`), que con todos los servidores MCP apagados siempre devuelve una lista vacía. El 2026-12-15 eso cortó un pedido del dueño con «problema del proveedor».
- Las herramientas de desarrollo (`tasks/codex-agent-tools.ts`) confinan rutas sin symlinks y ejecutan comandos dentro de Bubblewrap con `/tmp` privado (`tmpfs`) y credenciales enmascaradas.

### Google Antigravity (`agy` CLI — Google AI Pro)

- Usa el **Antigravity CLI oficial (`agy`)** en modo headless (`-p ... --output-format stream-json --disable-slash-commands`) aprovechando la sesión autenticada oficial del dueño (keyring del sistema / flujo OAuth oficial de `agy`). Nunca copia cookies ni usa `GEMINI_API_KEY` / `GOOGLE_API_KEY`, y fija `useG1Credits: false` en `--settings` para no consumir créditos pagos adicionales.
- **Dos pools de cuota independientes:** en Google AI Pro, `agy usage --json` expone cuotas separadas de 5 horas y semanales para `Gemini Models` y `Claude and GPT models`. En modo **Automático (Gemini → Claude)**, Antigravity usa primero el pool Gemini y, si se agota, pasa automáticamente al pool Claude dentro de Antigravity antes de hacer failover a otro proveedor. También puede fijarse a **Solo Gemini** o **Solo Claude**.
- **Aislamiento de herramientas (defensa en profundidad):**
  1. Entorno depurado (`safeAntigravityEnv`): solo variables del sistema/keyring necesarias; sin API keys ni secretos de JARVIS.
  2. Directorio de control efímero por turno (borrado en `finally`), nunca el repositorio git de la tarea ni `/data`.
  3. Servidor MCP Streamable HTTP efímero en `127.0.0.1:0` con token Bearer aleatorio de 256 bits por turno (`runtime/antigravity-mcp.ts`) y herramientas registradas como `eager: true`.
  4. Política `permissions.deny` en `--settings` + hook `PreToolUse` por turno que bloquea `run_command`, `write_file`, `edit_file`, `read_file` (salvo adjuntos del turno), navegador, subagentes nativos y servidores MCP globales externos (como `engram`). Permite `finish` únicamente cuando `--json-schema` está activo en fases de agente, y `search_web` únicamente cuando el rol lo autoriza.
  5. Verificación en el stream de eventos: cualquier intento de herramienta fuera de política aborta el subproceso inmediatamente con error `internal` (sin failover).
- **Agentes de desarrollo (`AntigravityAgentBackend`):** reutiliza las mismas herramientas acotadas y Bubblewrap que Codex (`jarvis_dev`), aplica `--json-schema` sobre archivo temporal y valida con Zod. Funciona en `TaskRunner`, `BuildSession` (Construir) y `AppBuilder`.
  - Antigravity pasa a un archivo cualquier salida de herramienta de más de unos 10 KB, y su modelo lo abre con su `read_file` o `run_command` propios, que la política corta. Por eso las salidas de `jarvis_dev` se recortan a 9.000 bytes, con un aviso para pedir el resto en partes (desde 2026-12-14; antes cada revisión que corría `git diff` o `pnpm check` moría así).

## Orden por tipo de trabajo (2026-12-09)

En modo Automático hay dos órdenes, para que la conversación no gaste la cuota que necesita la creación:

| Orden | Qué usa | Configuración del dueño |
| --- | --- | --- |
| Conversación (`primary` + `fallbackOrder`) | Chat, voz, `@jarvis` en WhatsApp y completaciones `fast` y `chat` (resúmenes y estudios de chats) | Codex → Claude → Antigravity |
| Creación (`creationOrder`) | Construir, apps, tareas delegadas y completaciones `completion` (páginas y editor de video) | Claude → Antigravity → Codex |

Sin `creationOrder` guardado, Creación sigue el orden de Conversación. En un modo exclusivo (Solo X) todo usa ese motor.

Cuando todos los motores de un pedido fallan, la espera termina cuando vuelve el **primero** de ellos (el circuito más próximo), nunca el último que se probó. Vale para el chat (pedidos pendientes), Construir, apps y tareas. Antes de este arreglo, un Claude con la ventana de 5 h agotada y un respaldo con la semana agotada dejaban Construir esperando días.

## Failover seguro y continuidad

- Configuración persistida en `/data/ai-providers.json` (espejada sin secretos en `/work/ai-providers.json`) y circuitos en `/data/ai-provider-state.json` y `/work/ai-agent-provider-state.json` (modo `0600`). Totalmente retrocompatible con archivos previos de dos proveedores.
- `ProviderRouter` conserva el mismo contrato de seguridad del chat: solo cambia de proveedor ante `quota_exceeded`, `auth_failed` o `unavailable`; nunca por errores internos ni herramientas fallidas. Si ya hubo escrituras completadas en SQLite, exige checkpoint verificado completo y preserva la misma clave de idempotencia del turno.
- Si todos los proveedores habilitados agotan cuota, `PendingTurnStore` y `PendingTurnRecovery` conservan el pedido en SQLite y lo retoman automáticamente cuando vence el cooldown (preservando respuestas ya completadas para entrega en WhatsApp incluso pasado el TTL de instrucciones no ejecutadas).
- Un reinicio del servidor (deploy o caída) corta los turnos en curso. Al arrancar, `PendingTurnRecovery.resumeInterrupted` vuelve a encolar con su mismo id el último mensaje del dueño en cada chat si tiene menos de 15 minutos, no trae adjuntos y no dejó una acción a medias (`tool_executions` en curso). Los demás se cierran como `failed`/`interrupted`; si era su último mensaje, el chat le avisa que lo revise o lo mande de nuevo. `deploy.sh` además espera a que el chat quede quieto antes de reiniciar (`docs/deploy.md`).
- Al recuperarse un proveedor con error previo tras un turno exitoso, JARVIS emite una única notificación discreta (`provider_recovered`).
- En Construir, un turno de Codex o Antigravity que falla sin haber publicado ni operado el servidor pasa al siguiente motor; si no queda otro, se reintenta como un corte de sesión. Solo una publicación o una operación del servidor a medias frenan el pedido para no repetirlas. Las negativas de `pasos`, `servidor`, `preguntar` y `publicar` no cortan el turno: el agente las lee y sigue.
- Si un turno de Construir termina con un `publicar` que no salió, su respuesta no se muestra (Codex llegó a decir «lo estoy publicando» sin haber visto el resultado): el resultado vuelve al agente una vez y, si vuelve a pasar, Lorenzo ve el estado tal cual.

## Consumo real

- **Claude:** eventos pasivos `rate_limit_event` del Claude Agent SDK (`runtime/plan-usage.ts`). Consultar no consume cuota.
- **Codex:** `account/rateLimits/read` cacheado 2 minutos (`ordinaryUsageAllowed`, ventanas y saldo de créditos existentes cuando se informa).
- **Antigravity:** `agy usage --json` + `agy models` cacheados 2 minutos (`AntigravityAccountMonitor`). Muestra ventanas de 5 horas y semanales separadas para **Gemini** y **Claude (AGY)**, omitiendo fechas de reinicio epoch-0 (ventanas aún sin uso). Si falla una consulta, retiene el último dato conocido marcado como `stale` sin inventar disponibilidad.

## Conectar y operar

1. **Claude Code:** mantener la suscripción oficial configurada (`CLAUDE_CODE_OAUTH_TOKEN` / login local).
2. **Codex:** desplegar con el sidecar (`codex-sidecar`) y vincular desde Configuración → Inteligencia artificial → Codex → **Conectar ChatGPT** (flujo device-code oficial).
3. **Antigravity:** instalar `agy` en el host (el login queda en `/srv/jarvis/antigravity-home`, compartido por chat y runner) (`ANTIGRAVITY_BINARY`, por defecto `agy` en `PATH`) y autenticar una vez con el flujo oficial de Google (`agy` local o flujo OAuth por SSH). Si `agy` no está instalado en un entorno (por ejemplo, una imagen Docker sin el binario), JARVIS lo informa como «No instalado» y sigue operando con Claude y Codex sin errores.
4. En Configuración → Inteligencia artificial: habilitar los proveedores deseados, elegir **Automático** (con un orden para **Conversación** y otro para **Creación**) o un motor exclusivo (**Solo Claude**, **Solo Codex**, **Solo Antigravity**), y opcionalmente elegir la familia de modelos de Antigravity (**Automático Gemini → Claude**, **Solo Gemini**, **Solo Claude**).

## Un solo login por cuenta (2026-12-07)

Hasta el 2026-12-07 cada cuenta de Codex y Antigravity tenía dos copias del login: una en los volúmenes Docker del chat (`codex-home`, `antigravity-home`) y otra en el runner (`/srv/jarvis/codex-home`, `/srv/jarvis/antigravity-home`). El instalador del runner las copiaba una sola vez y después cada una vivía por su lado:

- «Conectar ChatGPT» actualizaba solo la del chat.
- Codex rota el refresh token, así que la copia que no lo refrescaba quedaba inválida.

Resultado: el chat andaba y Construir decía que no había sesión.

Ahora `infra/agents/compose.host-runner.yml` monta las carpetas del host en el sidecar de Codex, el servidor y el video. Chat, video, Construir, Apps y tareas leen y escriben **el mismo** login. `JARVIS_CODEX_VOLUME` y `JARVIS_ANTIGRAVITY_VOLUME` en `/opt/jarvis/.env` permiten apuntar a otra carpeta.

Claude sigue con dos tokens de la misma cuenta, por decisión del 2026-11-21, para poder revocarlos por separado: el del chat (`CLAUDE_CODE_OAUTH_TOKEN` en `jarvis.env`) y el de los agentes (`AGENT_CLAUDE_CODE_OAUTH_TOKEN` en `/etc/jarvis/agents.env`).

**Qué ve el dueño.** El runner guarda un circuito por proveedor en `<work>/ai-agent-provider-state.json` (`tasks/provider-health.ts`), compartido por tareas, Construir y Apps. Un motor que falló por login, cuota o caída se saltea hasta su reintento: 5 minutos por login, el reinicio informado por cuota y 1 minuto por caída. Configuración → Inteligencia artificial muestra debajo de cada motor «En Construir: sin sesión · reintenta …» cuando el runner lo está salteando, aunque el chat lo use bien.

**Migración (hecha el 2026-12-07, antes del despliegue).** La carpeta del runner quedó como la única. No se copió la del chat encima, porque cada carpeta guarda además sus hilos (`sessions/` y las bases SQLite de Codex, las conversaciones de `agy`), y esas bases no se fusionan:
- Construir se traba si no encuentra su hilo de Codex o Antigravity.
- El chat, en cambio, ante `resume_failed` arranca una sesión nueva solo (`orchestrator.ts`).

Lo que se hizo:
- **Codex:** el `auth.json` era idéntico en los dos lados, así que no se copió nada. El sidecar pasó a usar `/srv/jarvis/codex-home`.
- **Antigravity:** solo se copió el token más nuevo, el del chat (`.gemini/antigravity-cli/antigravity-oauth-token`), a `/srv/jarvis/antigravity-home`. Antes se guardó la carpeta anterior en el volumen `jarvis_logins-backup-20261207`, accesible solo como root.
- **Rollback:** los volúmenes `jarvis_codex-home` y `jarvis_antigravity-home` quedaron intactos. Basta con poner `JARVIS_CODEX_VOLUME=codex-home` y `JARVIS_ANTIGRAVITY_VOLUME=antigravity-home` en `/opt/jarvis/.env` y volver a desplegar.

Para repetirlo en otro servidor, como el usuario `deploy` (está en el grupo `docker`; los contenedores corren con el UID 10001, dueño de las carpetas):

```bash
img=jarvis:<tag>
docker run --rm --user 10001:10001 -v jarvis_codex-home:/a:ro -v /srv/jarvis/codex-home:/b:ro --entrypoint sh $img -c 'cmp -s /a/auth.json /b/auth.json && echo igual || echo distinto'
docker volume create jarvis_logins-backup-$(date +%Y%m%d)
docker run --rm -v /srv/jarvis/antigravity-home:/from:ro -v jarvis_logins-backup-$(date +%Y%m%d):/to --entrypoint sh $img -c 'cp -a /from /to/antigravity-home && chmod 700 /to'
docker run --rm --user 10001:10001 -v jarvis_antigravity-home:/from:ro -v /srv/jarvis/antigravity-home:/to --entrypoint sh $img -c 'cp -p /from/.gemini/antigravity-cli/antigravity-oauth-token /to/.gemini/antigravity-cli/'
# si Codex dio «distinto», copiá igual el auth.json con fecha más nueva; después: deploy.sh <tag>
```

## Agregar un proveedor (por ejemplo Grok)

Requisito: un CLI o SDK **oficial** que use la suscripción del dueño. Una API key paga por token rompe la decisión del 2026-11-21 («nada de API»).

1. Sumá el id a `MODEL_PROVIDERS` en `packages/contracts/src/runtime.ts`. El typecheck marca cada tabla que lo necesita: `PROVIDER_LABELS`, `CAPABILITIES`, `FOREIGN_MODEL`, `TOOL_PREFIX` (Construir), `hasQuota` (WhatsApp), `ACCOUNT` y `PROVIDER_NAME` (web), y `DEFAULT_PROVIDER_SETTINGS` (`<id>Enabled: false`). El switch, el orden de respaldo, los prefijos de sesión y la validación de la configuración salen solos del registro.
2. Escribí sus adaptadores:
   - un `ModelRuntime` para chat, voz y completaciones, que clasifique sus fallos como `quota_exceeded`, `auth_failed` o `unavailable`;
   - un `AgentBackend` para tareas, Construir y Apps, con los códigos `usage_limit`, `auth` y `unavailable`;
   - un monitor de cuenta para Configuración.
3. Registralos donde se arman los demás: `main.ts`, `agent-runner.ts` y `video-worker.ts`. Su login va en una carpeta del host montada en el chat y en el runner, como `codex-home`. Nunca dos copias.
4. Tests: failover hacia y desde el nuevo proveedor en `provider-router.test.ts` y `build-session.test.ts`.

## Validación al 2026-12-04

- **Suite automatizada completa (`pnpm check` en Node 24.22.1):** **passed** — ESLint limpio, typecheck en los 6 workspaces, **108 archivos / 910 pruebas del servidor** (15 opt-in omitidas), **36 archivos / 232 pruebas web** (incluyendo `AIGroup.test.tsx`), **7 archivos / 26 pruebas E2E**, `contracts` (10), `video` (7), `device-sim` (15) y build de producción en verde.
- **Servicio real local — Antigravity (Google AI Pro, `agy` 1.5.24):** **validated with real service**:
  - `agy usage --json` y `agy models`: detectó los pools Gemini (98–99 % restante) y Claude (100 % restante) y los 19 slugs oficiales (Neon, Carbon, Hydrogen, Orchestrator, Claude Opus 5.5 y Claude Sonnet 5.5).
  - `ANTIGRAVITY_REAL_TEST=1`: turno real en Gemini (`gemini-4-hydrogen-medium`) invocando herramienta JARVIS por MCP HTTP efímero (`secret_badge` → `AGY-LIVE-4092`), limpieza total del workspace temporal, y completación real en el pool **Claude** vía Antigravity (`claude-sonnet-5-5-low` → `VERIFICADO`).
  - `ANTIGRAVITY_REAL_AGENT_TEST=1`: agente de desarrollo real creando y leyendo `nota.txt` mediante `jarvis_dev` MCP con salida JSON estructurada validada y sin contaminar `.agents/` en el directorio de trabajo.
  - `ANTIGRAVITY_REAL_FAILOVER_TEST=1`: failover real Claude (cuota simulada + escritura verificada en SQLite) → Codex (cuota simulada) → Antigravity real consultando `memory_search` y devolviendo `SOLAZUL` con una sola fila persistida.
  - **Failover real en vivo de los 3 proveedores:** en una corrida real con `ClaudeAgentRuntime` + `CodexRuntime` + `AntigravityRuntime`, Claude rechazó por límite semanal real (`seven_day`), Codex rechazó por límite de 5 horas real (`quota_exceeded`), y JARVIS conmutó automáticamente `claude → codex → antigravity`, respondiendo `TRI_FAILOVER_OK` en `gemini-4-hydrogen-medium` en 14 s.
- **Servicio real local — Claude Code y Codex (estado actual de cuotas):**
  - Claude Code: bloqueado temporalmente por cuota semanal real de la suscripción (`seven_day`, reinicia el 7 dic 03:00 ART); confirmado el rechazo limpio y la clasificación `quota_exceeded` sin sobreuso pago.
  - Codex: validado en corridas previas de esta rama (chat, herramientas, imágenes, búsqueda web, planificador, ejecutor y Construir); en la re-verificación actual se encontró en enfriamiento real de cuota de ChatGPT Plus (`quota_exceeded` con `retryAfterMs` exacto), confirmando fail-closed y transferencia inmediata a Antigravity.
- **Pendiente antes de despliegue productivo en VPS:**
  1. Vincular la cuenta real de ChatGPT en el sidecar del VPS y, si se desea usar Antigravity también en el VPS, instalar `agy` y completar su flujo OAuth SSH oficial en el servidor (o en el runner host).
  2. Validar en el VPS bajo la unidad `jarvis-agent-runner` (`jarvis-agents`) una corrida completa de comandos Bubblewrap, revisión y publicación en Construir y en el constructor de apps.
  3. Validar un reinicio real del servicio productivo con cola durable (`pending_ai_turns`) entregando respuestas a web, WhatsApp y voz.
  4. Repetir una prueba real de Claude y Codex cuando se renueven sus ventanas de cuota locales si se quiere confirmar también el nuevo parámetro `effort` por rol de Codex contra una inferencia activa.

## Reversión

Sin desplegar: volver a `main` y conservar la rama `feat/ai-provider-failover`. Desplegado: seleccionar **Solo Claude** primero y luego volver a la imagen de `main`. Mantener `/data/ai-providers.json`, `/data/ai-provider-state.json`, `/work/ai-providers.json`, `/work/ai-agent-provider-state.json`, `jarvis.db` y el volumen `codex-home` como respaldo privado hasta verificar la reversión. La migración 029 añade `pending_ai_turns` a SQLite y no debe eliminarse sin conservar las solicitudes pendientes.

## Referencias oficiales

- [Codex App Server](https://developers.openai.com/codex/app-server)
- [Configuración oficial de búsqueda web de Codex](https://developers.openai.com/codex/config-reference)
- [Autenticación Codex y device code](https://developers.openai.com/codex/auth)
- [Claude Code overview](https://code.claude.com/docs/en/overview)
- [Google Antigravity CLI Reference](https://antigravity.google/docs/cli/reference)
- [Google Antigravity Headless Mode](https://antigravity.google/docs/cli/headless)
- [Google Antigravity Models & Plans](https://antigravity.google/docs/models)
- [Google Antigravity MCP & Hooks](https://antigravity.google/docs/mcp)

## Prioridad en Configuración (2026-12-10)

Configuración ya no ofrece el orden de los tres motores ni «Solo X». Muestra dos tarjetas, **Charla** (chat, voz, WhatsApp y resúmenes) y **Construir** (Construir, apps, tareas y páginas), y en cada una el dueño elige **un solo** motor como primera opción. El resto queda detrás, en el orden que ya tenían, como respaldo automático: si el elegido se queda sin cuota o sin sesión, el trabajo pasa solo al siguiente que pueda. La tarjeta dice quién lo toma ahora y por qué.

No cambió el servidor: elegir en Charla guarda `primary` y `fallbackOrder` con ese motor primero, y elegir en Construir guarda `creationOrder`, siempre con `mode: "automatic"`. Los motores salen de `MODEL_PROVIDERS`, así que uno nuevo aparece como una opción más. Para apagar un motor se usa su interruptor, más abajo. Código: `apps/web/src/ui/AIGroup.tsx` (`PriorityCard`, `prioritySettings`).

## Varias cuentas de Claude (2026-12-18)

Configuración → Motores → Claude lista las cuentas de Claude de JARVIS. La primera prendida es la que se usa, para todo: chat, voz, WhatsApp, Construir, apps y tareas. Tocar una la pone primera. El interruptor la prende o la apaga, y «Agregar cuenta» vincula otra.

**Respaldo.** Si la cuenta en uso se queda sin cuota o pierde la sesión, descansa y el trabajo pasa a la siguiente cuenta prendida. Solo cuando no queda ninguna pasa a OpenAI o Antigravity, según la prioridad de siempre. Una cuenta sin cuota vuelve cuando se reinicia su ventana, y una sin sesión se reintenta a los 5 minutos. Los descansos viven en `<work>/claude-account-state.json`, que comparten el servidor y el runner. El circuito de Claude en el runner (`tasks/provider-health.ts`) ya no se abre por cuota ni por login cuando hay cuentas, porque de eso se encarga la cuenta.

**Vincular.** «Agregar cuenta» corre `claude auth login --claudeai` (el binario que trae el SDK) en una carpeta nueva, `<work>/claude-accounts/<id>`. Ese es un login completo con su propio `CLAUDE_CONFIG_DIR`. El dueño abre el link, autoriza con la cuenta y pega el código que muestra Claude. El servidor la ve como `/work/claude-accounts` y el runner como `/srv/jarvis/work/claude-accounts`: es la misma carpeta, del UID 10001 y con modo 700, que no entra en los backups. La lista de cuentas está en `/data/claude-accounts.json`, copiada a `<work>/claude-accounts.json` para el runner. `CLAUDE_ACCOUNTS_DIR` permite apuntar a otra carpeta. Código: `runtime/claude-accounts.ts`, `runtime/claude-login.ts`, `runtime/claude-account-routes.ts` y `apps/web/src/ui/ClaudeAccounts.tsx`.

**La cuenta original** es la de siempre, con `CLAUDE_CODE_OAUTH_TOKEN` en el chat, `AGENT_CLAUDE_CODE_OAUTH_TOKEN` en el runner y los porcentajes leídos de `/data/claude-usage`. No se puede quitar, solo apagar. Su email y su plan salen de ese login completo. El estudio de video usa las mismas cuentas y el mismo orden desde el 2026-12-31: su contenedor monta solo la carpeta de logins (`/claude-accounts`), no el resto de `<work>`, y anota sus descansos aparte en `/data/claude-account-video-state.json`.

**Sesiones.** Cada sesión vive en la carpeta de su cuenta, así que su id se guarda con el id de la cuenta delante (`<id>:<sesión>`); las de la cuenta original quedan como antes. Si la cuenta cambia, la sesión vieja no se retoma:
- el chat arranca una sesión nueva con el resumen (`resume_failed`);
- las tareas siguen con el traspaso verificado de Git;
- Construir y las apps arrancan con los mensajes y el árbol de trabajo.

**Porcentajes.** Cada cuenta tiene su archivo de uso: `claude-usage.json` la original y `claude-usage-<id>.json` las demás. Los medidores de Claude muestran la cuenta en uso.

Estado: implementado y probado con fixtures; falta que el dueño vincule la primera cuenta.
