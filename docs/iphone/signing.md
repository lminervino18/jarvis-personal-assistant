# Compilar, firmar y entregar la app (diseño, 2026-12-11)

Nada de esto está configurado. Espera dos cosas del dueño: saber qué cuenta tiene la empresa y qué acceso le puede dar. Nunca se piden contraseñas, códigos de verificación ni claves privadas por el chat.

## Reglas

- La app no se publica en la App Store ni se vende.
- Solo se usan recursos de la empresa autorizados para este proyecto.
- El código que modifica un agente no tiene acceso a los secretos de firma.
- Desarrollo, revisión y release van separados.
- No hay actualizaciones remotas de código nativo: los cambios web llegan por la vista web, como en cualquier navegador; los nativos, solo como versión nueva firmada.

## Qué cuenta sirve

| Cuenta de la empresa | ¿Sirve? | Por qué |
| --- | --- | --- |
| Apple Developer Program de organización | sí | TestFlight interno y Ad Hoc para hasta 100 iPhone por año |
| Apple Developer Enterprise Program | no | Sus términos la limitan a apps internas del negocio para empleados; JARVIS es personal |

## La cuenta de la empresa es individual (2026-12-11)

La empresa tiene un Apple Developer Program individual: el titular es una persona, y en el mismo equipo hay otra app publicada. Lo que cambia:

- **Identificadores, certificados, perfiles y claves** (Certificates, Identifiers & Profiles) solo los maneja el titular. No se puede sumar al dueño a esa parte.
- **App Store Connect** admite hasta 50 usuarios más. El dueño entra con rol Developer, limitado a la app de JARVIS, y como tester interno de TestFlight.
- **Las claves de API de equipo** ven todas las apps de la cuenta, también la otra. Las individuales heredan el acceso limitado del usuario, pero no pueden crear perfiles ni certificados, y no está confirmado que una cuenta individual tenga acceso a la API.
- **Firma administrada por Apple** no está al alcance del dueño en una cuenta individual.
- **La solución de fondo** es pasar la membresía a organización (necesita un número D-U-N-S); es decisión de la empresa y no hace falta para empezar.

**Plan para esta cuenta:**
1. El titular registra los App IDs y el App Group, y crea la clave APNs limitada a JARVIS.
2. **Certificado sin compartir claves privadas.** El dueño genera la clave privada y un CSR en su máquina; el titular sube el CSR, crea un certificado Apple Distribution propio de JARVIS y devuelve el `.cer`, que es público. La clave privada nunca sale del dueño y queda solo en el entorno de firma. Se puede revocar sin tocar la otra app.
3. El titular crea los perfiles App Store de cada App ID y los renueva cada año, igual que el certificado.
4. El titular crea la app en App Store Connect y suma al dueño como Developer limitado a JARVIS y tester interno.
5. Subir a TestFlight: con la clave individual del dueño si la cuenta la permite (limitada a JARVIS); si no, una clave de equipo con rol Developer, guardada solo en el entorno de firma. Se verifica el alcance real de la clave antes de usarla.
6. Firmar sale solo cuando el revisor aprueba (decisión del dueño del 2026-12-11): el entorno de firma no pide un toque, pero sigue sin ejecutar código del repositorio y fuera del alcance de los agentes.

## Estado (2026-12-15)

Hecho por el titular: el App Group, los tres App IDs con el grupo y los avisos sensibles al tiempo (push en el principal), la clave APNs «JARVIS Push» y la app en App Store Connect, sin mandar a revisión.

Clave APNs, probada con un token falso:
- producción la acepta (`BadDeviceToken`, el token es lo único inválido);
- sandbox la rechaza (`BadEnvironmentKeyInToken`): es solo de producción, como se pidió;
- el límite al tema de JARVIS no se puede ver con un token falso, porque APNs contesta `BadDeviceToken` para cualquier tema.

Prendida el 2026-12-16 con el primer token real (la build 40 instalada en el iPhone del dueño):
- Un envío a ese token con el tema de otra app del equipo devolvió `TopicDisallowed`, así que la clave está limitada a JARVIS.
- El `.p8` vive en `/home/deploy/jarvis-secrets/apns.p8`, fuera del repositorio y del volumen de datos; solo el worker lo monta, de solo lectura, en `/run/secrets` (`JARVIS_SECRETS_DIR`, ver `docs/deploy.md`).
- `APNS_KEY_ID`, `APNS_TEAM_ID` y `APNS_KEY_FILE` están en `/etc/jarvis/jarvis.env`. Un aviso de prueba enviado desde el worker volvió 200.

Firma armada el 2026-12-15 en el repositorio privado `jarvis-signing`:
- El titular devolvió el certificado Apple Distribution de JARVIS y los perfiles App Store de la app, la extensión de compartir y los widgets, con `aps-environment` de producción y TestFlight. El `.p12` tiene la clave que corresponde al certificado (vence el 2027-12-15).
- Están como secretos del entorno `testflight`, que solo acepta la rama `main`. GitHub no permite aprobación por toque en un repositorio privado del plan gratis, y la decisión del 2026-12-11 tampoco la pide.
- El workflow toma el archivo que deja el job `archive` de `ios.yml` en `main`, lo firma con `xcodebuild -exportArchive` en macOS y comprueba en cada parte la firma de distribución, el App Group, `get-task-allow` apagado y `aps-environment` de producción. Un job Linux verifica el SHA-256 del IPA firmado y lo sube con la API de App Store Connect.
- Cada 30 minutos un job barato en Ubuntu busca una build nueva de `main` y consulta primero a Apple. Si la subida ya está procesándose, no reserva macOS ni vuelve a subirla; cuando Apple la completa, deja la etiqueta `testflight/<build>`.
- GitHub corre ese programado cada 3 a 6 horas, no cada 30 minutos. Por eso, desde el 2026-12-18, el servidor de JARVIS revisa cada 5 minutos la última corrida de `ios.yml` en `main` y, apenas termina en verde, dispara la firma de ese commit con la conexión de GitHub del dueño (`build-chat/testflight-release.ts`). Manda cada corrida una sola vez. El permiso `repo` alcanza para disparar el workflow, pero no para cambiarlo. El programado queda como respaldo.
- Todo lo que corre está escrito en el archivo del workflow. El token de GitHub de JARVIS tiene solo el permiso `repo`, sin `workflow`, así que puede leer ese repositorio pero no cambiar lo que se ejecuta con los secretos.

Clave de App Store Connect (2026-12-15): el dueño no puede usar la web de App Store Connect, así que el titular hizo una clave de equipo con rol Developer en lugar de una individual. Una clave de equipo ve todas las apps de la cuenta, así que el workflow solo actúa sobre JARVIS y, antes de cada subida, pide un reporte financiero: si no recibe 403, la clave tiene más que el rol Developer y no se usa. `altool` y `xcodebuild` no aceptan claves individuales; la subida usa la API REST (`buildUploads`), que sirve para las dos.

Primera subida, 2026-12-15: la build 40 (commit 9d7285a) se firmó, pasó las comprobaciones, App Store Connect aceptó el checksum MD5 y quedó `VALID` e `IN_BETA_TESTING` en el grupo interno «JARVIS», que recibe todas las builds.

## Distribución

| | TestFlight interno (recomendado) | Ad Hoc con enlace privado |
| --- | --- | --- |
| Qué necesita la empresa | Crear la app en su App Store Connect y sumar al dueño como usuario | Registrar el UDID del iPhone y generar perfiles por cada parte de la app |
| Revisión de Apple | no para pruebas internas | no |
| Instalar | app TestFlight, con actualización automática | enlace `itms-services` desde una página privada |
| Modo desarrollador en el iPhone | no | sí (iOS 16 o posterior) |
| Duración | cada build vence a los 90 días | el perfil vence al año |
| Avisos APNs | producción | producción |
| Costo extra | 0 | 0 |

**Recomendado: TestFlight interno.** Las actualizaciones aparecen solas en el teléfono y la empresa no maneja UDID ni perfiles. Ad Hoc queda como alternativa si la empresa no quiere la app en su App Store Connect; en ese caso la página de instalación reusa los enlaces privados con vencimiento de Transferencias, porque el instalador de iOS no lleva la cookie de JARVIS.

## Qué pedirle a la empresa

El mínimo, en este orden:

1. **El tipo de cuenta** (tabla de arriba).
2. **Un App ID** `com.lminervino18.jarvis` (o con el prefijo que use la empresa), más uno por extensión: `.share` (con el App Group) y `.widgets`. Capacidades: notificaciones push, App Group `group.com.lminervino18.jarvis` en la app y en `.share`, dominios asociados y avisos sensibles al tiempo. La app declara el modo de fondo `audio` para la llamada. HealthKit o CarPlay solo si el dueño los aprueba.
3. **Para TestFlight:** la app creada en su App Store Connect, y el dueño como usuario con rol Developer, acceso limitado a esa app y permiso para usar el certificado de distribución administrado por Apple.
4. **Una clave APNs** limitada al tema `com.lminervino18.jarvis` y al entorno de producción (Apple permite ambas restricciones desde febrero de 2025). La usa solo el servidor para mandar avisos.

No hace falta: rol Admin ni Account Holder, acceso a otras apps, certificados exportados (`.p12`) ni claves de equipo con acceso a todo.

**Verificar el alcance antes de usar cualquier credencial.** No se supone que una clave está limitada a una app: con la clave de App Store Connect se lista `GET /v1/apps` y debe aparecer solo JARVIS; la clave APNs se prueba contra otro tema y debe fallar. Si una credencial tiene más alcance del pedido, no se usa y se le pide a la empresa una más acotada.

## Dónde viven los secretos

```
repositorio público (agentes)          entorno de firma (sin agentes)            Apple
────────────────────────────          ──────────────────────────────            ─────
push a main con apps/ios/** ─► CI compila sin firmar
                                 (macOS)     ───────► Linux comprueba si la build ya está en Apple
                                                        │ solo si falta
                                                        ▼
                                                     macOS firma y comprueba permisos
                                                        │ IPA + SHA-256
                                                        ▼
                                                     Linux sube y consulta Apple ─► TestFlight
                                                     (clave de App Store Connect)       │
                                                                                         ▼
                                                                                   iPhone del dueño
```

- **Compilar** corre en el repositorio público, sin secretos, en los runners macOS gratuitos (el repositorio es público). Ya existe: `.github/workflows/ios.yml`. Si GitHub no consigue una Mac libre, el servidor revisa cada 15 minutos la última corrida en `main` y reintenta solo los trabajos pendientes tras 30 minutos, 2 horas y 6 horas; si sigue sin conseguirla o hubo un fallo real, avisa en Construir.
- **Firmar y subir** corre en un repositorio privado aparte, fuera del alcance del token que usan los agentes para publicar, con un entorno protegido de GitHub que solo acepta `main`. No ejecuta código del repositorio público: macOS firma el archivo ya compilado y Linux hace la subida y los reintentos de consulta, sin volver a firmar por un 500 transitorio de Apple.
- **Certificado de distribución:** la clave privada del `.p12` solo vive en los secretos del entorno de firma. La clave de App Store Connect también está ahí, limitada al rol Developer y comprobada antes de usarla.
- **La clave APNs** va al `.env` del servidor por el mismo camino que los demás secretos (`docs/deploy.md`), nunca por el chat ni por Git.
- **Alternativa: Xcode Cloud de la empresa.** Ningún secreto sale de Apple y trae 25 horas de compilación por mes con la membresía. La empresa tendría que conectar el repositorio a su cuenta y la configuración inicial puede requerir una Mac. Queda como opción si la empresa prefiere que la firma no salga de su cuenta.

**Verificado en la primera firma:** firmar el archivo compilado con firma ad hoc conserva los permisos (push, App Group, TestFlight) en la app y en sus dos extensiones. El workflow los lee con PlistBuddy, porque `plutil` corta la ruta en los puntos de la clave del App Group.

## Tipos de cambio

| Cambio | Ejemplo | Cómo llega |
| --- | --- | --- |
| Web o servidor | una pantalla, una herramienta | deploy de siempre; la app lo ve al recargar |
| Nativo | Swift, una extensión, `Info.plist` | versión nueva: CI compila; apenas pasa, el servidor manda a firmar en macOS, Linux la sube y Apple la procesa; TestFlight la instala. Del push al teléfono, entre media hora y una hora y pico |
| Capacidad nueva | App Group, HealthKit | la empresa actualiza el App ID; después, versión nueva |
| Contrato compartido | un campo nuevo de la pasarela | primero el servidor, compatible con versiones viejas; después, la app |

**Versión y avisos de actualización.** La app manda su versión y build en el user agent (`JARVIS-iOS/<versión> (<build>)`). El servidor conoce la última versión firmada por la etiqueta `ios-v<versión>-<build>` que deja el paso de firma en el repositorio público, y Configuración muestra «App 0.3 (42) · hay una versión nueva en TestFlight». Si un cambio del servidor necesita una versión mínima, la web muestra un aviso para actualizar; nunca se baja código nativo por fuera de Apple.

## Costos

- Membresía de Apple: la paga la empresa; este proyecto no agrega cargos.
- Compilar: 0, runners macOS del repositorio público.
- Firmar en el repositorio privado: minutos de macOS de la cuota gratuita de la cuenta, unos pocos por versión. Verificar el plan de GitHub antes de la etapa E.
- TestFlight y APNs: 0.

## Fuentes

- Apple, TestFlight: https://developer.apple.com/testflight/
- Apple, distribución Ad Hoc y registro de dispositivos: https://developer.apple.com/help/account/devices/devices-overview/
- Apple, modo desarrollador: https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device
- Apple, roles de App Store Connect: https://developer.apple.com/help/app-store-connect/reference/account-management/role-permissions/
- Apple, claves de App Store Connect API: https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api
- Apple, claves APNs por tema y entorno (novedad del 2025-02-17): https://developer.apple.com/news/
- Apple, Enterprise Program: https://developer.apple.com/programs/enterprise/
- Apple, roles y cuentas individuales: https://developer.apple.com/help/account/access/roles/
- Apple, sumar usuarios en App Store Connect: https://developer.apple.com/help/app-store-connect/manage-your-team/add-and-edit-users/
- Apple, acceso limitado por app: https://developer.apple.com/help/app-store-connect/create-an-app-record/edit-access-to-an-app/
- Apple, claves de App Store Connect API: https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/
- Apple, Xcode Cloud: https://developer.apple.com/xcode-cloud/
- GitHub, entornos protegidos: https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-deployments/managing-environments-for-deployment
