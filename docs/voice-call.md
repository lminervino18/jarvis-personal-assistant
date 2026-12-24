# Call mode: turns, interruptions and latency

How a voice call decides when the owner finished, when an interruption is real, and how fast the reply starts. Read with `docs/voice.md` (providers, chunking, the voice itself).

Status:
- *implemented*, *tested with fixtures*: endpointing, backchannels, barge-in candidates, Silero plumbing, prepared Claude process, the voice check before a call, the early release of finished sentences, the reply timing apart from acknowledgments (2026-12-18);
- *validated with real service*: prepared Claude process (server, 2026-11-23) and Silero inference in Chrome and Node;
- *pending owner validation*: the acoustic behaviour on the iPhone (echo, noise, pauses) and the 2026-12-18 changes in a real call; nothing of 2026-12-18 ran on a real iPhone, and the Swift part only compiles in the macOS CI.

## Voice Engine 2.0: audit and fast lane (2026-12-24)

Status: the audit and the Groq measurements are *validated with real service*; the fast lane is *tested with fixtures* and its routing and first-token time *validated with real service* (Groq, from the server); *pending owner validation* in a real call (it ships off and the owner switches it in Settings); everything under «Not done» is *pending*.

### Where the time goes (real data)

The 16 voice turns recorded since 2026-12-18 (`turns`, server side, milliseconds from the end of the owner's input), plus the 450 ms the phone waits before reporting the pause:

| Stage | Measured | Share of what the owner waits |
| --- | --- | --- |
| End of turn: server wait after the pause | 500 (`short`, 12 of 16 turns), 1500 (`silence`) | about 10 % |
| Transcription (Groq Whisper) | 37–444, median about 100 | about 3 % |
| First text from the model (Codex or Claude, with the prepared process) | 848–4542, median about 3500 | **about 70 %** |
| First sentence to audio generated (chunker plus ElevenLabs) | +400–1000 after the first text | about 15 % |
| Audio generated to heard on the phone | +550–600 | about 10 % |
| Heard on the phone | 2260–5588, median about 4800 | |

The bottleneck is the main engine's first text, not ElevenLabs and not Whisper. No setting of the endpointing or the voice can bring 4 s down to 0.8 s; the engine that answers has to change for the turns that do not need it. The engine is an agent with tools, memory and a 20 kB system prompt: right for «mirá mi agenda», wasteful for «gracias» or «¿cuánto es doce por quince?».

### The fast lane

`voice/fast-lane.ts` wraps the model runtime. Only a turn spoken and answered by voice (a call) goes through it; typed messages read aloud, WhatsApp, pages and agents never do. The date reaches it in its system prompt, not as a header.

1. A small hosted model (Groq, `openai/gpt-oss-120b`, `reasoning_effort: low`, the key that already transcribes) gets a short prompt with JARVIS's voice and the last six messages of earlier turns without tools or third-party content (messages with no turn, such as notices, never go), and answers in a few hundred milliseconds.
2. If the request needs data of the owner, an action, a current fact or the model doubts, it writes `@@` and nothing else. The wrapper then runs the main engine exactly as before, with nothing spoken in between. That costs about 250 ms.
3. The main engine keeps the memory, the tools, the permissions, the failover and the sessions. The fast lane never gets tools, and its text is never an action.
4. It also stays out when one of the last three turns used a tool or read third-party content (the follow-up depends on data the main engine has, and that data does not go to the fast model's provider), and when Groq fails or is silent for 2.5 s: the turn falls back to the main engine.
5. The fast lane has no native session. Turns it answers are stored as normal messages and come back to the main engine as context: when it resumes its own session, the exchanges it missed travel in front of the request.
6. A turn it answers is stored with an empty session id (that is how the diagnostics tell the lanes apart; a fast turn that was cut or failed has no session id and counts under the main engine) and the log line `fast lane` says `fast`, `escalated`, `fallback` or `ineligible`, with the first token time.

Measured on 2026-12-24 from the server against Groq, 16 Spanish requests (8 simple, 8 that need the main engine), with the real prompt: **16 of 16 routed right**; first token 203–376 ms (median 330 ms) against a median of 3500 ms. Other Groq models: `gpt-oss-20b` 208–316 ms, `qwen3.6-27b` thinks aloud (not usable). The Llama models of the earlier catalog no longer exist in this account. Eight questions per class do not prove the router: a wrongly answered personal question is the failure to watch, and the prompt tells the model to hand over whenever it doubts.

Expected, not measured in a call: at 0.95 s of end of turn plus about 0.7 s to the first audio, a simple question should be heard about 1.7 s after the owner stops, against 4–5 s. Reaching 400–800 ms needs the endpoint wait lowered as well, which the measurement of 2026-12-18 argued against for pauses inside a sentence.

Turn it on or off in Settings → «Diagnóstico de voz» (switch «Carril rápido»; `GET`/`PUT /api/voice/fast-lane`). The choice lives in `DATA_DIR/voice-fast-lane.json` and applies at the next turn, with no restart. It is available whenever `GROQ_API_KEY` is set and starts off unless `VOICE_FAST_LANE=1`; `VOICE_FAST_MODEL` changes the model. Cost: Groq bills by token; a reply is about 400 prompt tokens and 40 of output.

### Diagnostics

Settings → «Diagnóstico de voz» (`GET /api/voice/diagnostics?days=7`) shows P50, P95 and P99 per stage and per lane, the turns cut and why, and the calls of the period, from the same `turns` columns as `voice-report.mjs`. It is a separate section, so the call screen is untouched, and it stores nothing new and no audio.

### Evaluated by documentation only, not run

- **LiveKit Agents (Node)**: its adaptive interruption and turn detection are what the phone and the server already do (see above); it adds a media server, a WebRTC transport and its own agent loop around an engine whose first text is the bottleneck. Not adopted; revisit for the physical device.
- **OpenAI Realtime**: speech to speech would remove STT, the first-text wait and TTS, but replaces JARVIS's voice and engine with OpenAI's, so it cannot keep the cloned ElevenLabs voice, the tools policy or the memory. Not prototyped (no key, and it would break the voice identity).
- **Pipecat Smart Turn, Krisp, ai-coustics, Scribe Realtime, Eleven v4 Turbo**: no account or key for them here and no labelled Spanish audio, so nothing was measured. The earlier decision on Smart Turn stands (shadow mode first).
- **Acoustics**: the web call already asks the browser for echo cancellation, noise suppression and gain control, and the iPhone call runs Voice Processing I/O; this was not changed, and the 2026-12-18 note about the owner's voiceprint (removed) still holds.

### Not done

- A real call with the fast lane on, and its P50/P95 against the table above.
- Sessions of 60 minutes, noise, television, Bluetooth and unstable connections.
- Speculative generation, streaming transcription, and interruptions faster than 600 ms.
- Cost per minute: only estimable from the Groq token counts, which the fast lane records in the turn's usage.

## Two circuits

- Conversation: microphone → Silero VAD (phone) → PCM over the WebSocket → Groq Whisper at pauses and at the end → orchestrator → Claude (streaming) → sentence chunker → one ElevenLabs socket per reply → phone player.
- Work: pages, delegated tasks and agents run in the background (`apps/server/src/tasks`, the host agent runner, the publisher). They notify the conversation when they finish; the call never waits for them. The agent runner and publisher run with `Nice=10`, `CPUWeight=20`, `IOWeight=20`, so they cannot starve the voice server.

## End of turn

The phone detects speech; the server alone confirms the end of a turn.

| Step | Where | Value |
| --- | --- | --- |
| Speech probability per 32 ms window | phone, Silero v6 on onnxruntime-web (WASM, one thread) | start ≥ 0.5, keep ≥ 0.35 |
| Speech confirmed | phone | 200 ms voiced (250 ms and ≥ 0.6 while the reply plays) |
| Pre-roll | phone | 300 ms |
| Tentative pause (`audio.pause` with `tentative`) | phone | 250 ms of silence: the server starts transcribing in advance |
| Pause reported (`audio.pause`) | phone | 450 ms of silence; reuses the tentative transcription if the owner did not speak in between |
| Resume reported (`audio.resume`) | phone | speech after a tentative pause, or 100 ms voiced after a pause |
| Checkpoint | server | Whisper transcribes the audio so far at each pause; with iPhone transcription, the phone's own text for that pause |
| Close now (`complete`) | server | the checkpoint is a short answer («sí», «dale», «no, gracias») |
| Close soon (`short`) | server | 0.5 s after the pause (0.95 s of silence in total) for any other checkpoint that sounds finished or ends in a full stop or question mark, since Whisper punctuates almost any clip cut at a pause; also when it has no words (a breath, noise) |
| Close after waiting (`silence`) | server | 1.5 s after the pause (1.95 s of silence in total) when the words hang on a connector, a comma or an ellipsis, or no checkpoint came; it was 1.8 s until 2026-12-18 |
| Phone's text | server | waits 0.5 s at a pause and 1 s at the end for the iPhone's text, then transcribes the audio itself (1.5 s until 2026-12-18) |
| Long turn (`long`) | server | a turn over 30 s, pauses included, closes at its next pause without waiting |
| Safety net | phone | `audio.end` after 3.5 s of silence; 115 s per utterance |

`turnLooksComplete` keeps the turn open after a trailing connector or article ("quiero que…", "el de…"), an ellipsis or comma, a modal verb ("necesito"), or a self-correction marker ("perdón", "o sea"). `endOfTurnWaitMs` (`voice/end-of-turn.ts`) picks the wait from the same words. A final period or question mark is never proof of a finished turn: until 2026-12-18 it closed the turn at once, and half of the sentences cut at a natural pause came back from Groq with one (see «Measured end of turn» below). When the turn closes on a checkpoint, that transcript is reused, so there is no second Whisper call. A turn is never closed on a partial transcript: only a pause the phone reported, the owner's «Listo» or the phone's own limits close it. A turn closed too early is not lost either: if the owner goes on within 30 s, before any reply, both parts become one request (`docs/voice.md`).

If Silero cannot load, the phone falls back to the volume detector, which ends turns after 700 ms of silence (the previous behaviour). The `client audio` log line says which detector runs and what the browser applied (echo cancellation, noise suppression, gain control).

## Measured end of turn (2026-12-18)

Status: *validated with real service* for Groq's transcripts and the decisions taken on them; *tested with fixtures* for the server's timers; *pending owner validation* on the iPhone, whose own transcriber and Silero were not part of it.

- **Audio.** No owner audio. Public-domain LibriVox Spanish recordings by two readers («La bolsa de huesos», chapter 1; «Las medias de los flamencos»), cut at their natural pauses and labelled against the book's text. Command phrases in a generic es_AR voice (piper `es_AR-daniela-high`), cut at the pause and whole. Mixes with a background voice or noise. The clips stay outside Git.
- **Transcriber.** The production Groq account from the server container: `whisper-large-v3-turbo`, `es`, the vocabulary hint without the contact names, each clip ending with 250 ms of its own silence like a tentative checkpoint. 52 clips.
- **Latency.** Groq answered a checkpoint in 353 ms median, 478 ms p90, 725 ms at most (clips of 0.9 to 8 s).
- **Pauses.** In 10 minutes of read speech, 37 pauses inside a sentence lasted long enough for the phone to report them (450 ms): median 0.53 s, longest 0.77 s. Pauses between sentences: median 0.68 s.

| Clips | n | Closed at once, before → after | Short wait (0.5 s) | Long wait (1.5 s) |
| --- | --- | --- | --- | --- |
| Cut inside a sentence | 24 | 12 → 0 | 1 → 13 | 11 → 11 |
| Whole sentence or answer | 24 | 22 → 2 («Sí.», «Dale.») | 1 → 21 | 1 → 1 |
| Background voice or noise alone | 4 | 3 → 2 | 0 → 1 | 1 → 1 |

- **What Groq does at a cut.** It heard «Buscame el vuelo» as «¡WhatsApp!» (the hint pulled it), ended «Mandale un WhatsApp a Juan» with a period, «¿Qué tengo mañana» with a question mark, and «La correspondencia está ahí» (going on with «, toda íntegra») with a period. A comma, an ellipsis or a trailing «y» or «que» came back in the other half, which the connector check already kept open.
- **Trade-off.** A finished sentence or question now closes at 0.95 s of silence (0.45 s for the phone plus 0.5 s), instead of when its transcript arrived: about 0.6 s with Groq, 0.45 s with the iPhone's text. That is 0.35 to 0.5 s more. Short answers still close as soon as their text arrives. In exchange a pause inside a sentence survives when the owner goes on within about 0.85 s (the 0.95 s minus the 100 ms the phone needs to report the resume), which covers every pause measured in read speech. Spontaneous speech pauses longer: a longer pause after a fragment that looks finished still closes the turn, and the 30 s merge in `docs/voice.md` joins both parts when no reply started yet.
- **Noise.** Pink and white noise alone came back as «Gracias.», Whisper's usual invention, which counts as a short answer. It only matters when Silero takes the noise as speech, since nothing else reaches the transcriber.

## Interruptions

Speech that starts while the reply plays is a candidate, not an interruption:

1. The reply is lowered to 20 % (not stopped) and the speech is sent with `duringPlayback`.
2. 600 ms of voiced speech confirms it on the phone: the reply stops, its turn is cancelled and its late audio is dropped by the audio gate.
3. A shorter candidate is transcribed at its first pause. A backchannel ("ajá", "sí, claro", "dale", up to three words) or noise is dropped and the reply returns to full volume from where it was. Anything else ("pará", "esperá, no") confirms the interruption.

Lowering the reply also lowers its echo, so residual echo rarely survives as a candidate, while the owner's voice does. The stop button still cuts everything at once.

What an interruption discards, and the tests that cover it (`voice-websocket.test.ts`, `reply-speaker.test.ts`, `orchestrator.test.ts`):
- **Audio.** The speaker aborts its synthesis and writes nothing after the cancel; the phone drops frames of a cancelled turn by its id.
- **Transcripts.** A pause's checkpoint answers only its own pause; a resume or a cancel makes a late one count for nothing. Since 2026-12-18 a cancel also reaches a turn whose final transcript is still on its way (hanging up while it says «Transcribiendo»); before, that transcript started the turn anyway.
- **Model output.** Once a turn is cancelled the orchestrator stops reading its stream: text the model still sends (Codex drains what it had queued) reaches neither the chat nor the voice, and the interrupted message keeps only what was shown before the cut.

## The owner's voice (removed 2026-12-18)

The CAM++ voiceprint (enrollment at `/voz`, `sherpa-onnx-node`, `SPEAKER_THRESHOLD`) dropped real utterances under its threshold, ran on the server's event loop and kept the phone from stopping a reply on its own. The owner decided to remove it: there is no enrollment, no speaker model in the image and no `speakerCheck` capability. Voice activity detection, backchannels, barge-in candidates and the 15 s / 45 s limits on continuous speech stay. The old recordings and `voiceprint.json` in `DATA_DIR/voice` are no longer read; deleting them is a manual step.

## Staying in the call (2026-12-11)

The owner reported calls that cut off and background noise taken as speech.
- **Screen.** The phone holds a screen wake lock for the whole call, not only while dictating: a locked screen sends the app to the background and iOS cuts the microphone.
- **Microphone.** When the app comes back in a call and the track is ended or muted (lock, another app, a phone call), it closes the capture and opens the microphone again.
- **Call log.** Each call leaves a row in `voice_calls`: when it started and ended, why (`hangup`, `farewell`, `disconnected`), and how many utterances became turns or were dropped as filler. Counts only, no audio or words. `other_voices` and `unverified` belonged to the voiceprint and stay at 0 since 2026-12-18. `voice-report.mjs` prints them.
- **Next.** Noise suppression only exists with native audio (`docs/iphone/roadmap.md`, phase 2); these counts are the baseline to compare against.

## Diagnosis (2026-12-01)

The `turns` table since 2026-11-24 held 29 voice turns:

- **Cancelled: 11 (38 %).** Most lasted 20 ms and had no Claude session: the turn closed at a pause and reopened because the owner went on. They are merges, not interruptions.
- **Heard on the phone (completed turns, n=17):** median 2.65 s, p95 18.8 s. Without tools (n=12): median 2.26 s, p95 10.3 s.
- **Tool turns:** 4 to 18 s of silence with nothing said, the longest complaint.

What was found:

- **Turns that never end.** A turn only closed at a pause the phone reported. With a TV or people talking without a break, Silero never saw one, so the capture ran up to its 120 s limit. The voiceprint only judged the first 3 s.
- **No acknowledgment.** The prompt tells the model not to announce tools, so slow tools were silent.
- **What was heard.** Nothing recorded how much of an interrupted reply the owner heard.
- **Generic hint.** The transcription hint had no names; the language was already fixed to Spanish.
- **Voice clone ≠ recognition.** The cloned ElevenLabs voice is only for speaking; it does nothing for recognizing the owner. Whisper (Groq) takes a language and a short text hint, not training on a voice.

## Spoken acknowledgments

- **When nothing is heard yet:**
  - «Dame un momento» plays 3 s after the owner stopped speaking (`VOICE_ACK_AFTER_MS`).
  - When a tool starts and 0.6 s pass with nothing heard (`VOICE_TOOL_ACK_AFTER_MS`), a phrase for that tool plays instead: «Lo estoy buscando», «Ya lo estoy preparando» or «Dame un momento, lo reviso». The phrase is picked by the words of the tool's name and never says that something finished or was sent.
- **How they are made.** The phrases are fixed, never written by the model and with no extra Claude call. ElevenLabs synthesizes them once in JARVIS's voice. They are stored in `DATA_DIR/voice/acks`, keyed by voice, model, language and sample rate, and loaded 5 s after start.
- **How they play.** An acknowledgment goes through the reply's own audio, in order, so it can be interrupted with the reply and never overlaps it. At most one plays per turn, and none once the reply was heard or any of its text went to synthesis. Text from the model cancels a phrase still waiting for its timer, so a phrase never delays an answer that is already on its way.
- **Measured.** `turns.ack_ms` records when it played. Since 2026-12-18 `first_audio_ms` and `client_first_audio_ms` time the reply itself, never the acknowledgment: the server sends `audio.reply` right before the reply's first audio, and the phone times the chunk that follows it.

## Continuous speech

Status: *implemented*, *tested with fixtures*; *pending owner validation* with a real TV and real people.

- After 15 s without a pause the call shows «Escucho voces o ruido sin pausa. Cuando termines, tocá «Listo»». At 45 s the turn ends (`too_long`).
- Voices with short breaks reset that count at every pause, and a transcript that hangs («…le dije que») waits 1.5 s each time, so a TV could keep a turn open up to the phone's 115 s. Since 2026-12-18 a turn longer than 30 s, pauses included, closes at its next pause without waiting for more words (`long`). If the owner was the one talking, the merge in `docs/voice.md` joins what he says next while no reply started.
- A TV or people talking can still be taken as the owner; «Listo» and «Callar» are the way out.

## Controls in the call

«Listo» appears while the owner is heard and ends the turn by hand (`client_manual`). «Callar» appears while JARVIS speaks and stops the reply without hanging up. Mute and hang up stay. Automatic turns are still the main mode.

## What was heard

- **Measuring it.** When the owner stops a reply («Callar» or a confirmed barge-in), the phone sends `heardMs`, the audio actually played, not the audio received.
- **Telling the model.** The server turns it into the part of the text heard, at about 15 characters per second, cut at a word. The next turn starts with a note: «el dueño te interrumpió: escuchó solo hasta «…»». So the model does not assume the rest was said.
- **Stored** in `turns.heard_ms` and `turns.cancel_reason`.

## Transcription vocabulary

The Whisper hint now names the JARVIS features and the first names of the owner's 40 most recent WhatsApp chats. It is read from the database every 6 hours and never stored in Git. It only biases spelling, never what was heard. The prompt-echo guard still drops a transcript that repeats the hint.

## Evaluated and not adopted

- **Smart Turn v3.2** (Pipecat; BSD-2, about 8 MB, Spanish among its 23 languages, under 100 ms on CPU) decides the end of a turn from the audio's prosody.
  - It needs Whisper log-mel features: either a Python service on the server, or an ONNX model in the browser with its own feature code.
  - The current text check plus the 1.8 s fallback was validated by the owner on 2026-11-23. There is no labelled Spanish audio from the owner to prove Smart Turn would do better.
  - Next step if pauses still cut him off: run it in shadow mode, logging both decisions for a week, and compare.
- **LiveKit or Pipecat.** Their split of VAD, end of turn and interruption, and their false-interruption resume, are what this design already does. Moving the app to either framework would not cut latency on this stack.
- **Streaming transcription.** Groq Whisper has no streaming. Realtime providers (Deepgram, ElevenLabs Scribe realtime) are paid and were not enabled.
- **One ElevenLabs socket per call.** Measured on 2026-11-23: no gain in first audio, since the socket already opens when the turn starts.

## Costs

- **Acknowledgments:** four phrases, about 80 characters, synthesized once.
- **Voice check:** at most one `GET /v1/user/subscription` to ElevenLabs a minute, only when a call starts; it spends no characters.
- No new paid service.

## Claude start-up

Each turn used to start a Claude Code process after the transcript was ready.
- Measured on the server on 2026-11-22, 6 runs: 0.7 to 1.3 s from process start to init when cold, and about 0.6 s of model time to the first token.
- Haiku 5.5 was not faster to the first token than Sonnet 5.5.

Now the process starts when the owner starts speaking (`prepareTurn`, `runtime.prepare`), and the transcript is handed to it when the turn closes.
- It is discarded if another turn finished meanwhile (its session could be stale), if the speech was noise or a backchannel, or after 150 s.
- Measured on 2026-11-23 on the server with the real runtime, 4 turns each: first text 911 ms median without preparing, 700 ms with it (warm disk cache). The cold-start saving is larger.

## Speech synthesis

ElevenLabs runs over its stream-input WebSocket: one socket per reply, opened when the turn starts (before Claude writes), one flushed message per sentence, `{"text": ""}` at the end. If the socket fails before any audio, the reply falls back to one HTTP request per sentence.

Finished sentences reach the voice sooner since 2026-12-18. The narration guard (`conversation/narration-guard.ts`) still holds the last finished sentence until the next one starts, so the line the model says right before a tool can be thrown away. But when the model writes nothing for 250 ms after a finished sentence, that sentence is spoken (`settle`) instead of waiting for the end of the model's stream. A one-sentence answer no longer waits for the end of the stream. A tool announced more than 250 ms after its sentence can no longer take that sentence back. With Claude the tool shows up in the stream right after the text, so nothing changes. With Codex the tool call only arrives once its arguments are written, so a line before a tool («Voy a revisar el chat») may now be spoken; it then takes the place of the acknowledgment.

## Whether the voice can speak

Status: *implemented*, *tested with fixtures*; the ElevenLabs check is *pending owner validation* against the real account.

The owner decided on 2026-12-18 that a call only runs in JARVIS's voice. From 2026-12-20 to 2026-12-23 a call without ElevenLabs credits went on in a local Piper voice; he removed it on 2026-12-23, so the rule below applies again with no exception. Outside a call, and for WhatsApp voice notes, JARVIS also stays silent without credits.
- **Before a call.** The phone sends `voice.check`; the server answers `voice.status` (`voice/voice-health.ts`). It answers from the last refusal only the owner can fix (no credits, a rejected key) and from ElevenLabs' `GET /v1/user/subscription` (characters left, or a plan that may go over). It checks at most once a minute (15 s after a bad answer) and gives the provider 3 s. A key without permission to read the subscription leaves only the last failure to decide.
- **When it cannot.** The web says «No puedo empezar la llamada: ElevenLabs se quedó sin créditos. El chat por escrito sigue funcionando.» and opens nothing. The iPhone call asks on its own connection, so a call from Siri or a widget is checked too. It ends at once, shows the reason and, with the app in the background, leaves it as a notification. Text replies keep working.
- **During a call.** A refusal in the middle of a reply reaches the phone as soon as it happens (`voice.status` with `available: false`), not when the model finishes. The call ends and says why. Any other synthesis failure shows «No pude decir esta respuesta; quedó escrita en el chat.» on the call screen and the call goes on.
- **Test voice (development only).** With `VOICE_DEV_FALLBACK=1` and `NODE_ENV` other than production, `ready.capabilities.testVoice` is true. A web call can then go on without JARVIS's voice: the browser's own `speechSynthesis` says the written reply, and the call shows «Voz de prueba». In the iPhone app that call runs in the web view. The native call never plays another voice: it would need AVSpeechSynthesizer audio fed through its own player, with the same echo cancellation and barge-in, and that is not worth it for a development aid. Production refuses the setting with a warning.

Measured on 2026-11-23 from the server, 3 runs each, text arriving 700 ms after the speaker opened:
- first audio after the text: 248 ms median over HTTP, 269 ms over the socket (no difference, since HTTP reused its connection);
- whole reply generated: 679 ms over HTTP, 517 ms over the socket.

The gain is continuity (prosody across sentences, fewer chances of gaps), not the first sound. It costs the same, since characters are billed the same.

## Measuring

- Per turn: `docker compose logs server | grep -E "turn timing|turn endpoint|backchannel|client audio|event loop"`.
- Latency report from the database: `docker compose exec -T -e SINCE=<iso date> server node --input-type=module - < infra/scripts/voice-report.mjs`.
- `first_text_ms` and `first_audio_ms` count from the moment the turn closed (server) or the pause was reported (phone). The silence the owner waited before that is the endpointing time in the table above.
- What each turn records, all from the end of the owner's input: end of speech (`endpoint_reason`, `endpoint_ms` after the pause the phone reported), final transcript (`stt_ms`), first acknowledgment audio (`ack_ms`), the reply's own first audio on the server (`first_audio_ms`) and heard on the phone (`client_first_audio_ms`), first text, and the end of the turn (`ended_at`; the log line `turn timing` has `doneMs`). The native iPhone call sends the same `client.metrics` as the web since 2026-12-18.
- `SPLIT=<iso date>` makes `voice-report.mjs` print the same report before and after a deploy.
- `pnpm --filter @jarvis/server bench:call --runs 5` runs simulated call turns through the real server pipeline with fixture providers that copy the measured delays (STT 310 ms, first word 1.5 s, ElevenLabs 250 ms). It shows what the code adds on top of the providers, not a real latency.

### Simulated before and after (2026-12-18)

`bench:call`, 5 runs per scenario, on the development machine, the same delays on both sides; milliseconds from the pause the phone reports (the owner stopped 450 ms earlier), p50. Simulated with fixtures, not measured in a call.

| Scenario | Turn closed, before → after | Reply audio, before → after |
| --- | --- | --- |
| Question, one sentence | 138 → 145 | 2445 → 2277 |
| Question, two sentences | 183 → 139 | 2686 → 2483 |
| Full stop, hanging word | 1819 → 597 | 4139 → 2793 |
| Open sentence («Quiero que...») | 1815 → 1564 | 4120 → 3730 |
| Noise, no words | 1803 → 501 | – |
| iPhone transcribes | 25 → 49 | 2329 → 2180 |
| iPhone text never comes | 1655 → 646 | 3966 → 2798 |
| First turn after 30 min (summary in flight) | 112 → 212 | 6450 → 2349 |

The one-sentence gain depends on how long the model's stream takes to end after its last word; the bench assumes 400 ms, which nobody has measured. Real numbers come from `voice-report.mjs` with `SPLIT` after a week of calls.

### Simulated cost of the provisional punctuation fix (2026-12-18)

Same bench and units, run on the code before and after the end-of-turn fix the same day. Simulated with fixtures, not measured in a call; the real Groq latency and decisions are in «Measured end of turn».

| Scenario | Turn closed, before → after | Reply audio, before → after |
| --- | --- | --- |
| Short answer («Dale.») | 120 → 121 | 2182 → 2183 |
| Question, one sentence | 118 → 510 | 2242 → 2633 |
| Question, two sentences | 120 → 509 | 2425 → 2813 |
| Full stop, hanging word | 509 → 510 | 2633 → 2633 |
| Open sentence («Quiero que...») | 1512 → 1511 | 3635 → 3640 |
| iPhone transcribes | 11 → 510 | 2134 → 2633 |
| First turn after 30 min | 120 → 510 | 2243 → 2635 |

A finished sentence or question now costs about 0.4 s more with Groq's text and 0.5 s more with the iPhone's; a short answer costs nothing.

## Rollback

- `infra/scripts/deploy.sh rollback` returns to the previous image tag. No database migration is involved.
- The agent priority lives in `/usr/local/sbin/jarvis-agent-runner-install`. An admin must copy it again from `infra/agents/install-host-runner.sh` after changing that script, since deploys only run the installed copy.

## Not done yet

- A real call on the iPhone with the 2026-12-18 changes: the voice check, the end of a call when the voice is out, the early sentences, the reply timing and the shorter waits.

- Speculative Claude generation. Transcription is what waits: Whisper takes about 300 ms and now starts at 250 ms of silence, so its result arrives after the 450 ms confirmation. Starting Claude earlier would spend plan quota for no gain until transcription gets faster than the pause.
- One Claude process for the whole call. The per-turn process is already started while the owner speaks (or while the previous reply plays): about 45 ms to init against 700 ms of model time. A permanent process would not cut a measurable amount and would need per-turn tools and policy rebuilt.
