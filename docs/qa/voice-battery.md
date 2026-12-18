# Voice call test battery

A short, repeatable session to check a call after a change to turns, interruptions or latency. It needs the owner's phone; mocks do not prove how real noise behaves. Nothing is recorded: only timings and reasons are kept, in the `turns` table and the server logs.

How to read the results afterwards:

```sh
docker compose exec -T -e SINCE=<start of the session, ISO> server node --input-type=module - < infra/scripts/voice-report.mjs
docker compose logs server --since 30m | grep -E "turn endpoint|spoken acknowledgment|turn timing"
```

| # | Situation | What to do | Expected |
|---|---|---|---|
| 1 | Quiet room | Ask the time | Answer heard in about 2 s, no «Dame un momento» |
| 2 | Pause inside a sentence | «Quiero que… mañana me recuerdes llamar a Juan» | One turn, not two; no answer at the pause |
| 3 | Long sentence | Speak 15 s without stopping | One turn, closes after the end |
| 4 | Short answer | «Sí» to a question | Closes at once |
| 5 | Correction | «Mandale a Marti… no, a Lucas» | It acts on Lucas |
| 6 | Fan or constant noise | Turn on a fan or water, ask something | Closes normally after you stop |
| 7 | Keyboard and knocks | Type and knock while it answers | The answer keeps playing |
| 8 | TV or music with voices | Speak with the TV on | Note whether your turn ends when you stop; «Listo» ends it otherwise |
| 9 | Another person talking | Someone talks next to you after you stop | Same as 8 |
| 10 | Endless noise | — | «Escucho voces o ruido sin pausa…» at 15 s, «Listo» ends it, 45 s ends it anyway; voices with short breaks end at their first pause after 30 s (`long`) |
| 11 | Interrupt | «Pará» while it speaks | Stops within half a second |
| 12 | Backchannel | «Ajá» while it speaks | Keeps speaking |
| 13 | Slow tool | «Buscá mis mensajes de Marti de ayer» | «Lo estoy buscando» in under 2 s, then the answer, never overlapped |
| 14 | Interrupt and ask what it said | Cut a long answer, then «¿qué decías?» | It knows you only heard the start |
| 15 | Callar button | Tap «Callar» while it speaks | Stops, keeps listening |
| 16 | Listo button | Tap «Listo» while you speak | Closes your turn at once (`client_manual`) |
| 17 | Network drop | Airplane mode for 5 s mid-call | Reconnects; no ghost turn |
| 18 | Late result | Ask for a video, change topic | The «Listo el video» notice arrives in the chat, not over your voice |
| 19 | Full stop with a hanging word | «Pasame el de.» and stay quiet | Closes about half a second after the pause (`short` in the log) |
| 20 | Voice out | With the ElevenLabs key wrong or out of credits, start a call | No call; the notice says why and the chat still answers by text |
| 21 | Voice lost mid-call | Make the voice fail during a reply (staging only) | The call ends with the reason on screen; no silence |
| 22 | Pause after words that sound finished | «Buscame el vuelo», about one second quiet, «a Córdoba el martes» | One turn, not two; closes half a second after you stop (`short`) |
| 23 | Hang up while it transcribes | Hang up right after asking something | No answer arrives afterwards |

Record for each run: the date, the phone and whether you used the speaker, headphones or Bluetooth. Compare `voice-report.mjs` before and after: medians with the number of turns, never a single turn.
