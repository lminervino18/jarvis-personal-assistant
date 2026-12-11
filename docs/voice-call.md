# Call mode: turns, interruptions and latency

How a voice call decides when the owner finished, when an interruption is real, and how fast the reply starts. Read with `docs/voice.md` (providers, chunking, the voice itself).

Status:
- *implemented*, *tested with fixtures*: endpointing, backchannels, barge-in candidates, Silero plumbing, prepared Claude process;
- *validated with real service*: prepared Claude process (server, 2026-11-23) and Silero inference in Chrome and Node;
- *pending owner validation*: the acoustic behaviour on the iPhone (echo, noise, pauses).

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
| Checkpoint | server | Whisper transcribes the audio so far at each pause |
| Close now | server | the checkpoint sounds finished (`turnLooksComplete`): question, short answer, sentence without a trailing connector |
| Close after waiting | server | 1.8 s more without speech (2.25 s of silence in total) |
| Safety net | phone | `audio.end` after 3.5 s of silence; 115 s per utterance |

`turnLooksComplete` keeps the turn open after a trailing connector or article ("quiero que…", "el de…"), an ellipsis or comma, a modal verb ("necesito"), or a self-correction marker ("perdón", "o sea"). When the turn closes on a complete checkpoint, that transcript is reused, so there is no second Whisper call.

If Silero cannot load, the phone falls back to the volume detector, which ends turns after 700 ms of silence (the previous behaviour). The `client audio` log line says which detector runs and what the browser applied (echo cancellation, noise suppression, gain control).

## Interruptions

Speech that starts while the reply plays is a candidate, not an interruption:

1. The reply is lowered to 20 % (not stopped) and the speech is sent with `duringPlayback`.
2. 600 ms of voiced speech confirms it on the phone: the reply stops, its turn is cancelled and its late audio is dropped by the audio gate.
3. A shorter candidate is transcribed at its first pause. A backchannel ("ajá", "sí, claro", "dale", up to three words) or noise is dropped and the reply returns to full volume from where it was. Anything else ("pará", "esperá, no") confirms the interruption.

Lowering the reply also lowers its echo, so residual echo rarely survives as a candidate, while the owner's voice does. The stop button still cuts everything at once.

## The owner's voice

Status: *implemented* and *tested with fixtures*; *pending owner* enrollment and threshold tuning with real calls.

- **Enrollment.** Configuración › Reconocer mi voz, or `<PUBLIC_ORIGIN>/voz`:
  - the owner reads 8 phrases (`voice/enrollment-routes.ts`);
  - each one is uploaded as 16 kHz PCM to `DATA_DIR/voice/enrollment` and never goes to Git;
  - with the last phrase, the server averages their embeddings into `DATA_DIR/voice/voiceprint.json`.
- **Model.** 3D-Speaker CAM++ (VoxCeleb, 16 kHz, 512 dimensions) through `sherpa-onnx-node` 2.0.3, Apache-2.0:
  - baked into the image at `/app/models/speaker.onnx` with its sha256 checked by `ADD --checksum`;
  - loaded on first use;
  - measured on the development machine with one thread: 29 ms for 1.5 s of audio, 53 ms for 3 s, plus 0.45 s to load once;
  - with a voiceprint, the server warms the model in the background 10 s after it starts.
- **In a call:**
  - the server keeps the first 3 s of each utterance and scores it against the voiceprint while Whisper transcribes;
  - below `SPEAKER_THRESHOLD` (default 0.35, cosine), the utterance is dropped like noise: no turn, and the reply keeps playing;
  - utterances shorter than 1 s cannot be judged and are accepted;
  - every score is logged as `speaker score`, so the threshold can be tuned with real calls.
- **Interruptions.** With a voiceprint, `ready.capabilities.speakerCheck` is true and the phone no longer stops the reply on its own after 600 ms of speech. It only lowers the volume, and the server's verdict at the first pause decides whether the reply is interrupted.
- **Dictation** is never checked: the owner pressed the microphone.

## Staying in the call (2026-12-11)

The owner reported calls that cut off and background noise taken as speech.
- **Screen.** The phone holds a screen wake lock for the whole call, not only while dictating: a locked screen sends the app to the background and iOS cuts the microphone.
- **Microphone.** When the app comes back in a call and the track is ended or muted (lock, another app, a phone call), it closes the capture and opens the microphone again.
- **Call log.** Each call leaves a row in `voice_calls`: when it started and ended, why (`hangup`, `farewell`, `disconnected`), and how many utterances became turns, were dropped as other voices or filler, and started without a voiceprint verdict. Counts only, no audio or words. `voice-report.mjs` prints them.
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
- **Voice clone ≠ recognition.** The cloned ElevenLabs voice is only for speaking; it does nothing for recognizing the owner. What does recognize him is the CAM++ voiceprint below. Whisper (Groq) takes a language and a short text hint, not training on a voice.

## Spoken acknowledgments

- **When nothing is heard yet:**
  - «Dame un momento» plays 3 s after the owner stopped speaking (`VOICE_ACK_AFTER_MS`).
  - When a tool starts and 0.6 s pass with nothing heard (`VOICE_TOOL_ACK_AFTER_MS`), a phrase for that tool plays instead: «Lo estoy buscando», «Ya lo estoy preparando» or «Dame un momento, lo reviso». The phrase is picked by the words of the tool's name and never says that something finished or was sent.
- **How they are made.** The phrases are fixed, never written by the model and with no extra Claude call. ElevenLabs synthesizes them once in JARVIS's voice. They are stored in `DATA_DIR/voice/acks`, keyed by voice, model, language and sample rate, and loaded 5 s after start.
- **How they play.** An acknowledgment goes through the reply's own audio, in order, so it can be interrupted with the reply and never overlaps it. At most one plays per turn, and none once the reply was heard or its text started.
- **Measured.** `turns.ack_ms` records when it played. The report shows the first useful text separately: an acknowledgment does not make the answer faster.

## Continuous speech and other voices

Status: *implemented*, *tested with fixtures*; *pending owner validation* with a real TV and real people.

- **With the voiceprint:**
  - Once speech has gone 2.5 s without a pause, the last 2 s are scored every 1.5 s.
  - Two windows in a row of another voice end the turn where the owner stopped (`endpoint_reason = other_voices`). Only the audio up to that point plus 0.4 s is transcribed (`SpeechCapture.finishUpTo`), so the TV's words do not enter the turn.
  - During a reply, the same check drops a candidate that is not the owner, and the reply returns to full volume.
- **Without a voiceprint, or as a last resort:** after 15 s without a pause the call shows «Escucho voces o ruido sin pausa. Cuando termines, tocá «Listo»». At 45 s the turn ends (`too_long`).
- **Cost.** About 40 ms of CPU per check, only during long continuous speech.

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
- **Everything else:** runs on the server: voiceprint checks, report, cleanup.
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

Measured on 2026-11-23 from the server, 3 runs each, text arriving 700 ms after the speaker opened:
- first audio after the text: 248 ms median over HTTP, 269 ms over the socket (no difference, since HTTP reused its connection);
- whole reply generated: 679 ms over HTTP, 517 ms over the socket.

The gain is continuity (prosody across sentences, fewer chances of gaps), not the first sound. It costs the same, since characters are billed the same.

## Measuring

- Per turn: `docker compose logs server | grep -E "turn timing|turn endpoint|backchannel|client audio|event loop"`.
- Latency report from the database: `docker compose exec -T -e SINCE=<iso date> server node --input-type=module - < infra/scripts/voice-report.mjs`.
- `first_text_ms` and `first_audio_ms` count from the moment the turn closed (server) or the pause was reported (phone). The silence the owner waited before that is the endpointing time in the table above.

## Rollback

- `infra/scripts/deploy.sh rollback` returns to the previous image tag. No database migration is involved.
- The agent priority lives in `/usr/local/sbin/jarvis-agent-runner-install`. An admin must copy it again from `infra/agents/install-host-runner.sh` after changing that script, since deploys only run the installed copy.

## Not done yet

- Speculative Claude generation. Transcription is what waits: Whisper takes about 300 ms and now starts at 250 ms of silence, so its result arrives after the 450 ms confirmation. Starting Claude earlier would spend plan quota for no gain until transcription gets faster than the pause.
- One Claude process for the whole call. The per-turn process is already started while the owner speaks (or while the previous reply plays): about 45 ms to init against 700 ms of model time. A permanent process would not cut a measurable amount and would need per-turn tools and policy rebuilt.
