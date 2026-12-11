# Decisiones del iPhone

## Marco (decisiones del dueño)

- **2026-12-11.**
  - Sin app nativa y sin Apple Developer Program por ahora: PWA, Safari, Atajos, Siri y Web Push.
  - Nada pesado en el VPS; lo pesado va a servicios externos.
  - Las imágenes de CI quedan públicas.
- **2026-11-25.** Una sola sesión de conversación continua, que da la continuidad entre Siri, la app y los dispositivos.
- **2026-11-08.**
  - Alarmas y temporizadores por Atajos, y llamadas por `tel:` con un toque del dueño.
  - Integraciones nuevas como herramientas del MCP `jarvis`, nunca un MCP de terceros.

## Decisiones técnicas de esta investigación

Se pueden cambiar si el dueño lo pide.

- **Compartir se resuelve con un atajo:** Web Share Target no existe en iOS.
- **Siri, el botón de acción y las automatizaciones van por un único atajo intérprete** controlado por el servidor. No hay decenas de atajos.
- **La pasarela HTTP reusa los tokens de `devices/`,** con permisos acotados. No se crea otro sistema de auth.
- **El iPhone se expone con herramientas internas** (`phone_queue_action`, `phone_status`), no con un MCP aparte. askew-mcp se descartó: depende de una app en lista de espera.
- **La voz sigue por WebSocket.** WebRTC no mejora lo que limita hoy (la primera respuesta) y suma infraestructura.
- **La agenda llega al iPhone por suscripción ICS:** cero código en el teléfono.

## Pendiente del dueño

**Selección de propuestas.** Se hace en la página de decisiones, que guarda una decisión, un orden y una nota por propuesta; el slug está en `README.md`.

**Preguntas abiertas** (también en la página):
1. Modelo de iPhone: ¿tiene botón de acción y Apple Intelligence?
2. ¿Actualiza a iOS 27?
3. ¿Hay una Mac para firmar atajos, o se usa HubSign o se arma a mano?
4. ¿Usa AirPods, Apple Watch, CarPlay o HomeKit?
5. ¿Le llegan avisos repetidos?
6. ¿Por qué dejó de usar las llamadas de voz?
7. Horario de silencio.

## Registro

| Fecha | Decisión | Por qué | Alternativas descartadas |
| --- | --- | --- | --- |
| 2026-12-11 | Investigación y propuestas publicadas | Pedido del dueño | — |
