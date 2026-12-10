# Video editor

JARVIS edits videos from the owner's raw material: people talking to camera, sports highlights, get-togethers, trips and events, and pieces for clients or social media. The owner sends files (chat attachments, WhatsApp files, Archivos) and says what he wants. JARVIS returns a finished video: cut, framing, subtitles, graphics, music, sound effects and loudness.

Status: *implemented*, *tested with fixtures* (audio analysis, cut snapping, anchors, subtitles, beats, store, planner retries). A full edit of synthetic material was rendered locally with real ffmpeg and Remotion (face tracking included) and passed every check. Real material in production is pending.

## Owner decisions (2026-11-30)

- Any kind of video, from files he passes or points to («usá lo que mandaron al WhatsApp»).
- Straight to the final video: no approval frames before rendering.
- No cover and no several versions at once: one video, then changes.
- Music only when he passes it or names it (downloaded from YouTube into Archivos first).
- Delivery: a preview in the chat. «Descargar» leaves the original-quality file in Archivos. «Mandalo por WhatsApp» sends a download link, with no quality loss.

## Flow

```
chat → video_edit(files, instructions)          an edit card appears in the chat
video worker (own container, 1.5 CPU, low priority), one job at a time
  analyze  read-only copies of the originals (hard link or copy, SHA-256 kept)
           probe: size as shown, rotation, frame rate, HDR, audio, recompressed by WhatsApp
           voice band (250 Hz–8 kHz) speech detection with hysteresis, gaps under 120 ms joined
           Groq Whisper with word times and a rioplatense prompt; words over no speech dropped
           word starts moved after real pauses (not nasals), word ends never cut
           music: tempo, beats on the kick, drops, energy sections, sung stretches
  plan     Claude (CLAUDE_MODEL, or EDITOR_MODEL) reads transcripts, music and contact sheets
           and writes the plan as JSON; the server parses and resolves it, sending problems back
           up to three times
  prepare  YuNet faces at 6 fps, only on the stretches the plan uses, smoothed over 1.5 s
           per-clip picture: its stretch, upright, HDR→SDR, color look, constant fps, speed
           sound: voice chain per clip leveled on speech only; music normalized, 10 dB under the
           voice and back up in the pauses; effects synthesized by code
  render   Remotion composition «jarvis-edit» to a ProRes intermediate, without sound
  verify   one H.264 High encode with the mix through two-pass loudnorm (-14 LUFS, -2 dBTP, so the AAC overshoot stays under -1)
           checks: codec and size, constant fps, duration, loudness and true peak, black frames,
           index first, subtitles in order and off the end card, originals unchanged
  ready    preview and cover as attachments; chat message + push
```

A finished video is never thrown away over a check (owner's decision, 2026-12-10; the first case was a -0.8 dBTP true peak on 2026-12-10). Whatever can be fixed on the finished file is fixed and checked again, up to three rounds (`EditPipeline.settle`, `repairsFor` in `edits/media.ts`): a wrong codec, size, frame rate or length gets a re-encode to exactly what the check asks for; the sound level gets a gain back to -14 LUFS under the peak ceiling, with a limiter if the gain is not enough, more margin on each round; a late index gets moved to the front. What still cannot be fixed after the render (black frames, subtitle order, originals changed) is delivered anyway, with «No quedó perfecto: …» as the first warning in the chat message and in the card.

A revision (`video_edit_revise`) reuses the analysis and gives the planner the previous plan with the requested changes. The previous version stays until the new one is ready.

## The plan

Everything that makes a video is data (`apps/server/src/edits/edit-plan.ts`):

- Clips cut in seconds of the source, with speed, framing (face, center, fixed point, zoom, slow push), punch-ins, freeze with the voice going on, transitions and color looks.
- Graphics, effects and music are placed with anchors, not seconds: a word as said («datos@140.2»), a clip's start or end, a beat counted from the drop. When a cut moves, they move with it.
- Subtitles come from the transcription or from marked text (`|` blocks, `*highlight*`, `^bigger^`, `{🔥}` extras), aligned to the real word times. Blocks never cross a cut to another take, never end on «del» or «y», and keep away from faces and graphics.
- Graphic families: viral, premium, orgánico. Kinds: title, stat, text, lower third, list, call to action, emoji, logo.
- Subtitles are laid on the speech by fuzzy alignment. A word the transcription misheard («Fistejemos») still pairs with the right one the planner wrote («festejemos»), and anchors match the same way. Whatever is said and missing from the planner's text is subtitled from the transcription.
- Two voices are told apart by pitch. Each word's median pitch is measured, and a phrase whose pitch differs by a quarter or more from the previous one is another speaker. The transcription marks it «(otra voz)» for the planner, and a block with two voices is split.
- Subtitle styles: bold, clean, karaoke and cine (plain white words with a soft shadow, no box).
- Framing:
  - face, center or a fixed point;
  - fit: the whole picture over a blurred copy that fills the frame, composed by ffmpeg in the clip's picture;
  - action: follows the movement found by `infra/editor/motion.py`, for sports.
  - A source that would be enlarged more than 3× to fill the frame is shown whole automatically. The planner is told how much each file is enlarged in vertical and horizontal.
- Music spans take `fadeIn` and `fadeOut` in seconds, so a song can come in softly and grow.
- The loudest moments of each video (shouts, hits, celebrations) are given to the planner and added to its contact sheets. Short clips get a frame every 0.8 s.

The resolver (`resolve.ts`) moves every cut out of words, with 60 ms before the first word and 120 ms after the last. It joins consecutive cuts of the same take, so the voice flows and only the framing changes. With `snapToBeat` it moves cuts to the nearest half beat (-0.04 to +0.2 s) when that cuts no word. Before rendering it checks again that no cut goes through a word.

## Files

- `apps/server/src/edits/`: plan, analysis, audio DSP, resolver, planner, media commands, pipeline, store, routes.
- `packages/video/src/edit/`: the composition and the framing math it shares with the resolver.
- `infra/editor/faces.py`: YuNet face detection.
  - It runs in a Python venv in the video image (`opencv-python-headless`).
  - The model is downloaded at build time and pinned by SHA-256.
- Data: `/data/edits/<id>/` holds `sources/` (read-only copies), `material.json` (analysis), and `v<n>/final.mp4` with its timeline and subtitles.

## Limits and pending

- A render whose encoder dies on a heavy frame (FFmpeg closing the connection with a frame pending) or times out is retried twice, the retries with a smaller video cache. The renderer and the browser write their temporary files to the edit's folder on the data volume, since the video container's `/tmp` is a small tmpfs (a render once failed with «no space left on device»). The plan's title can differ from the one the owner wrote: the planner names the video, and the notices use that name.
- Recordings longer than 20 minutes are not transcribed. The planner gets their loudest moments and frames around them.
- The visual review of the result by a model, and a second render to fix what it finds, are not built. The automatic checks above are.
- Phone photos in HEIC depend on ffmpeg's HEIF support. JPEG and PNG always work.
