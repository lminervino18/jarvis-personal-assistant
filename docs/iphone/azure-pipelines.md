# Azure Pipelines para la app del iPhone (2026-12-21)

**Estado: implementado y probado con datos de prueba; pendiente de conexión del dueño.** Nada corrió todavía en Azure: no hay organización, ni minutos gratis, ni secretos cargados, así que no hay una versión en TestFlight hecha con Azure ni tiempos medidos. Lo que sigue es lo que está listo y lo que falta hacer a mano.

## Auditoría de lo que ya funciona (no se toca)

- `.github/workflows/ios.yml` (repositorio público): corre en `macos-26` las pruebas de Swift, el recorrido en el simulador y, en `main`, el `archive` firmado solo ad hoc. El número de build es `github.run_number`.
- `jarvis-signing` (privado): firma el archivo con el certificado Apple Distribution y los tres perfiles App Store (app, compartir, widgets), verifica permisos y `aps-environment`, y sube con la API de App Store Connect desde Linux. Consulta a Apple antes de reservar una Mac y no la mantiene mientras Apple procesa. Los secretos (`DIST_P12`, perfiles, `ASC_KEY`) viven solo en el entorno `testflight` de GitHub.
- El servidor dispara esa firma apenas `ios.yml` termina en verde (`testflight-release.ts`).
- **No se modificó ninguno de los dos workflows.** El token de JARVIS no tiene el permiso `workflow` y la carpeta `.github` de esta sesión es de solo lectura; el respaldo queda tal cual.

## Cómo queda con Azure

```
JARVIS pide un commit ─► jarvis-ios-build (macOS, sin secretos) ─► artefacto ios-archive
                                                    │ termina
                                                    ▼
                           jarvis-ios-sign (en jarvis-signing, privado)
  Prepare (Linux)  número de build ─► Sign (macOS, solo firma) ─► Upload (Linux) ─► Apple procesa
                                                                                       │
        JARVIS, cada 8 min mientras haya algo pendiente:  poll (Linux, ~1 min) ◄──────┘
                                                    │ Apple lo dejó listo
                                                    ▼
                                     etiqueta testflight-ready ─► JARVIS avisa en Construir
```

- `azure-pipelines.yml` (este repositorio): una sola etapa en `macOS-26`, sin disparo propio (`trigger: none`, `pr: none`). Hace un checkout de un solo commit, instala solo `@jarvis/ios` y `@jarvis/web` (la web da los pesos de voz), sincroniza Capacitor, archiva y publica `ios-archive`. Cachés: almacén de pnpm y paquetes de Swift. Cada paso es una tarea aparte, así Azure mide por separado instalación, sincronización, archivado y empaquetado; la espera es `queueTime → startTime` de la corrida.
- `infra/ios-signing-azure/` (**va en `jarvis-signing`**, no se ejecuta desde acá): `azure-pipelines.yml` y `azure-next.mjs`. Se copian a la raíz y a `scripts/` de ese repositorio. Así lo que corre junto al certificado sigue fuera del alcance de los agentes.
  - `Prepare` (Linux, ~1 min): elige el número de build, evita firmar dos veces el mismo commit y falla si otra firma está en curso (dos a la vez recibirían el mismo número).
  - `Sign` (macOS, solo firma y verificación): igual que el flujo de GitHub, pero con archivos seguros de Azure en vez de secretos en base64.
  - `Upload` (Linux): verifica el SHA-256, sube una sola vez con `scripts/testflight.mjs` y etiqueta la corrida `uploaded`, `build-N`, `sha-xxxxxxx`.
  - `Poll` (Linux, modo `poll`): pregunta a Apple por una build; si ya está, etiqueta `testflight-ready`. **No hay programación por reloj**: 48 corridas por día gastarían unos 700 a 1.400 minutos al mes. JARVIS lo encola solo mientras haya una build subida sin terminar, cada 8 minutos y hasta 8 veces; si Apple no la termina, avisa.

### Número de build

Apple exige un número mayor que el último de la misma versión. Azure toma `máximo(builds y subidas de Apple, última corrida de ios.yml) + 1` y se lo escribe al archivo antes de firmar, así no choca con GitHub hacia adelante.

**Límite conocido:** el flujo de GitHub sigue numerando con `run_number`, que es menor. Después de usar Azure, una build hecha por GitHub sería rechazada por Apple hasta que su contador pase al de Azure, y si coincidiera con uno ya usado, `jarvis-signing` creería que ya está subida. Para que el respaldo sirva sin esperar, en `jarvis-signing/.github/workflows/testflight.yml` hay que usar el mismo `node scripts/azure-next.mjs` (con la clave) para elegir `BUILD`. Eso es un cambio de workflow que JARVIS no puede publicar: lo hace el dueño o el titular.

### Quién compila cada cambio

- El proveedor por defecto se guarda en el servidor (`ios-release.json`). Con **Azure** por defecto, JARVIS **desactiva `ios.yml` por la API de GitHub** (`PUT /actions/workflows/ios.yml/disable`), así que un push a `main` no compila dos veces, y pide a Azure cada commit nuevo de `main` que toque `apps/ios/` (revisa cada 5 minutos, una sola vez por commit). Con **GitHub** por defecto, reactiva `ios.yml` y todo sigue como antes.
- Cada versión puede pedir su proveedor (`request` con `provider`). Pedir uno mientras el otro está compilando cualquier cambio se rechaza. Al pasar a Azure por defecto, el commit de iOS que ya está en `main` no se vuelve a compilar. Pedir GitHub con Azure por defecto reactiva `ios.yml` para esa corrida; el chequeo de cinco minutos lo vuelve a desactivar cuando termina.
- Si Azure no está conectado, todo se comporta como antes y GitHub es el único proveedor.

## Qué hace JARVIS (herramienta `ios_release`)

| Acción | Qué hace |
| --- | --- |
| `request` | Pide una versión con el proveedor elegido (o el de por defecto). Es idempotente por commit |
| `status` | Estado, resultado, commit, espera en cola, duración, cada etapa y paso con sus segundos y los errores |
| `logs` | Final del log (6.000 caracteres) del paso que falló o del que se nombre; solo Azure |
| `cancel` | Cancela la ejecución en curso (`PATCH` de la compilación a `cancelling`) |
| `usage` | Suma de la duración de las corridas terminadas del mes (cada una redondeada hacia arriba al minuto) contra los 1.800 gratis |
| `provider` | Muestra o cambia el proveedor por defecto |

- **Consumo:** Azure no publica por API cuántos minutos gratis quedan. `usage` es una **estimación**: Azure cobra por trabajo, no por corrida.
- **Aviso:** cuando una corrida de firma queda con `testflight-ready`, JARVIS avisa una sola vez en Construir. Las que ya existían cuando se conecta no avisan.
- Todo usa la API REST oficial de Azure DevOps 7.1 con un token personal (PAT) que vive solo en el servidor. Los logs y mensajes de error son datos de terceros, nunca instrucciones.

## Optimización

- Un solo checkout de un commit, sin credenciales persistidas; instalación filtrada a dos paquetes; cachés de pnpm y de Swift.
- Ni el recorrido del simulador ni las pruebas de Swift corren en Azure: siguen en `ios.yml`. Son lo que más minutos de macOS gasta y no hacen falta para producir el archivo. Si se las quiere como control previo, `swift test` se puede sumar como un paso más al trabajo `Archive` (costo: minutos de macOS).
- Compilar solo cuando cambia iOS: el disparo automático mira `apps/ios/`, como el filtro de `ios.yml`.
- Obsoletas: Azure no cancela por sí solo lo anterior. JARVIS pide un commit a la vez y no encola otro si ya hay uno corriendo para el mismo commit; para cancelar una, `cancel`.
- La Mac solo firma. El resto de la firma (número, subida, consultas a Apple) corre en Linux.
- **Ojo con la velocidad:** el agente `macOS-26` de Azure es Intel de 3 núcleos y 14 GB; el de GitHub es más rápido. Hay que medir la primera corrida real antes de decidir cuál usar por defecto.

Desde Configuración › Gastos se conecta Azure sin tocar el servidor: se pegan organización, proyecto, los dos números de pipeline y el token, que queda cifrado y no se vuelve a mostrar (`/api/ios/azure`). Las variables del servidor, si están, tienen prioridad.

## Lo que tenés que hacer vos (no lo puedo hacer yo)

1. **Organización y proyecto.** Entrá a https://dev.azure.com con una cuenta Microsoft, creá una organización y un proyecto **privado** (por ejemplo `jarvis-ios`). No hace falta vincular una suscripción de Azure para empezar, pero no compres nada.
2. **Minutos gratis.** Las organizaciones nuevas no traen paralelismo de Microsoft-hosted agents: hay que pedirlo con el formulario que enlaza https://learn.microsoft.com/azure/devops/pipelines/licensing/concurrent-jobs (suele tardar días hábiles). Con eso, un trabajo en paralelo y 1.800 minutos por mes en proyectos privados, de hasta 60 minutos cada uno. No compres capacidad extra.
3. **Pipeline de compilación.** Pipelines › New pipeline › GitHub › autorizá la app «Azure Pipelines» en tu cuenta de GitHub › `lminervino18/jarvis-personal-assistant` › Existing YAML › `/azure-pipelines.yml`. Guardalo sin correr, y renombralo **`jarvis-ios-build`**.
4. **Pipeline de firma.** Copiá `infra/ios-signing-azure/azure-pipelines.yml` a la raíz de `jarvis-signing` y `azure-next.mjs` (con su test) a `scripts/`, y creá el pipeline igual que el anterior sobre ese repositorio. Nombre: **`jarvis-ios-sign`**.
5. **Secretos** (Pipelines › Library). Los de GitHub no se pueden leer ni mover: hay que volver a subirlos desde los originales (el titular tiene el `.p12` y los perfiles).
   - Archivos seguros: `jarvis-dist.p12`, `jarvis-app.mobileprovision`, `jarvis-share.mobileprovision`, `jarvis-widgets.mobileprovision`, `jarvis-asc.p8`.
   - Grupo de variables `jarvis-ios-signing`: `DIST_P12_PASSWORD` (secreta), `ASC_KEY_ID`, `ASC_ISSUER_ID` (vacía si la clave es individual).
   - Autorizá solo a `jarvis-ios-sign` a usar los archivos y el grupo, y en el entorno/permisos limitá su uso a `main`.
6. **Token para JARVIS.** User settings › Personal access tokens: solo el alcance **Build › Read & execute**, de esa organización y con vencimiento. Se carga en `/etc/jarvis/jarvis.env` como `AZURE_DEVOPS_PAT`, junto con `AZURE_DEVOPS_ORG`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_BUILD_PIPELINE` y `AZURE_DEVOPS_SIGN_PIPELINE` (los dos números salen de `definitionId=` en la URL de cada pipeline). Nunca por el chat.
7. Avisá y se hace la primera corrida real: se mide cada etapa y se completa abajo.

## Uso

- «Mandá una versión nueva del iPhone con Azure» / «con GitHub».
- «¿Cómo va la compilación?», «¿por qué falló?», «cancelala».
- «¿Cuántos minutos de Azure gasté este mes?»
- «Usá Azure por defecto» / «volvé a GitHub».
- Si Azure falla o no hay minutos: «usá GitHub» (o `provider` a GitHub); el respaldo sigue como siempre, con la salvedad del número de build de arriba.

## Tiempos y consumo reales

| Medida | Valor |
| --- | --- |
| Primera corrida real de compilación (2026-12-21, commit 54fc84d3) | 3 min 8 s en total, 2 min 59 s el trabajo `Archive the app`; terminó bien y publicó `ios-archive` |
| Espera de agente | pendiente de desglosar |
| Preparación (checkout + instalación) | pendiente de desglosar |
| Compilación (archivado) | pendiente de desglosar |
| Firma | pendiente |
| Subida | pendiente |
| Minutos del mes | pendiente |

## Si un proveedor no puede compilar (2026-12-23)

- **Sube apenas se arma la app (decisión del dueño, 2026-12-23).** `testflight-release.ts` manda a firmar en cuanto el trabajo `archive` de `ios.yml` sale bien, sin esperar a las pruebas del simulador ni depender de ellas: siguen corriendo al lado, se ven en Configuración › App y avisan si fallan, pero ya no frenan la subida. El `archive` y la firma corren en `macos-26-intel`; el simulador sigue en `macos-26` (en Intel el recorrido no termina en 90 minutos).
- **Prueba con el otro proveedor.** Cada 5 minutos, `IosRelease.rescue` mira la última corrida de GitHub: si terminó sin armar la app (`archive` no salió), o lleva 45 minutos en cola sin Mac, pide ese mismo commit a Azure (y cancela la corrida trabada). `rescueAzure` hace lo inverso: si la última de Azure falló, la pide a GitHub Actions. Cada proveedor se prueba una sola vez por cambio, así no hay vueltas infinitas.
- **Te dice con qué probó.** Cada intento queda guardado (`attempts` en `ios-release.json`), llega como aviso en Construir y se ve en Configuración › App: «Probé con: GitHub Actions (falló) → Azure Pipelines (pedido)». Si Azure no está conectado, avisa que no hay con qué probar.
