# Pruebas y métricas del iPhone

## Línea base (producción, 2026-12-11)

**Voz** (`infra/scripts/voice-report.mjs`, los 95 turnos de voz desde el 21-11):

| Medida | p50 | p95 | n |
| --- | --- | --- | --- |
| Transcripción | 310 ms | 514 ms | 63 |
| Primer texto, todos | 1,90 s | 14,1 s | 63 |
| Primer audio en el servidor, todos | 2,41 s | 14,9 s | 63 |
| Oído en el teléfono, todos | 3,25 s | 16,0 s | 58 |
| Oído en el teléfono, sin herramientas | 2,34 s | 8,4 s | 39 |

- Cancelados: 32 de 95 (34 %).
- Acuse hablado: 4 de 63 completados.
- Turnos de voz por día: 13, 17 y 30 entre el 21 y el 23-11; 6 en total desde el 01-12.

**Avisos.**
- 175 en 30 días y 0 muertos.
- Unos 6 por día, con picos de 23.
- 4 suscripciones del mismo teléfono.

**Sin medir todavía:**
- cortes de llamada y su causa;
- reconexiones exitosas;
- duración de las llamadas;
- tiempo hasta el primer feedback visual;
- tiempo de interrupción.

El módulo «Llamadas que no se cortan» agrega una línea `call end` con la causa (`user`, `hidden`, `track_ended`, `track_muted`, `socket`, `interrupted`), la duración y las reconexiones, y `voice-report.mjs` las resume.

## Objetivos provisionales

Se fijan después de dos semanas con las métricas nuevas:

| Medida | Hoy | Objetivo |
| --- | --- | --- |
| Oído en el teléfono, sin herramientas | p50 2,34 s / p95 8,4 s | p50 ≤ 1,8 s / p95 ≤ 5 s |
| Turnos de voz cancelados | 34 % | ≤ 15 % |
| Llamadas que terminan sin que cuelgues | sin medir | < 1 cada 10 minutos de llamada |
| Reconexión exitosa tras volver a la app | sin medir | ≥ 95 % |
| Avisos por día | 6, picos de 23 | ≤ 4 que interrumpan; el resto al resumen |
| Copias de cada aviso | 4 | 1 por dispositivo |

## Prueba en el teléfono (10 minutos)

Hacer cada paso con la app instalada y anotar el resultado en la página de decisiones o en el chat.

1. **Avisos repetidos.** Con el teléfono bloqueado, pedir en el chat «recordame algo en 1 minuto». ¿Llega 1 aviso o varios?
2. **Destino del aviso.** La próxima vez que llegue un aviso de un lead (apunta a `/trabajo`), tocarlo con la app cerrada: ¿abre Trabajo o el inicio? Cuando exista la sección Integración iPhone, usar su botón «Aviso de prueba».
3. **Pantalla en llamada.** Empezar una llamada y no tocar nada durante más tiempo que el bloqueo automático (Ajustes › Pantalla › Bloqueo automático). ¿Se apaga la pantalla? ¿Sigue escuchando después?
4. **Interrupción.** En una llamada, invocar Siri y cancelarla. ¿JARVIS sigue escuchando?
5. **AirPods.** En Ajustes › Notificaciones › Anunciar notificaciones: ¿aparece J.A.R.V.IS en la lista de apps?
6. **Abrir la app desde un atajo.** Crear un atajo con «Abrir URL» y `webapp://jarvis.lminervino18.com`. ¿Abre la app instalada, Safari o nada?
7. **Siri con el teléfono bloqueado.** Atajo de prueba: «Dictar texto» → «Leer texto» con el texto dictado. Correrlo con «Oye Siri» y el teléfono bloqueado.

Los pasos 5 a 7 no requieren código; los resultados deciden las propuestas experimentales.

## Pruebas automáticas por módulo

- **Server (Vitest).**
  - Permisos y revocación de tokens, idempotencia, límite y ventana de tiempo de `/api/phone/*`.
  - Reglas de eventos.
  - Transiciones y vencimiento de la cola.
  - Niveles, agrupación, silencio y «app abierta» de la política de avisos.
  - ICS válido con recurrencias (incluido un `RRULE` de prueba sintético).
- **Web (Vitest).**
  - `navigate` y badge en `sw.js`.
  - Wake lock pedido y soltado con la llamada.
  - Reapertura del micrófono ante `mute`, `ended` e `interrupted` con un `AudioEngine` falso.
  - Visibilidad informada al servidor.
- **Fixtures.** Sintéticos, en `fixtures/`, sin datos reales.
