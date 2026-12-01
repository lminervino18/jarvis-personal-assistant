# AI videos (cut.pro)

`ai_video_create` makes a short AI-generated video through the cut.pro API and leaves it in the chat, and in WhatsApp when the owner names a chat (owner's request, 2026-12-01). Narrated videos with scenes stay with `video_create` ([videos.md](videos.md)); editing real footage stays with `video_edit` ([video-editor.md](video-editor.md)).

## What it takes

- **A prompt** that JARVIS writes in English from what the owner asked: action, camera, light, style and sound.
- **Up to 4 photos** from the chat or WhatsApp (attachment ids):
  - `animate`: one photo comes alive as the first frame (cut.pro mode `image`).
  - `references`: the video takes the people and things of the photos into a new scene (mode `references`). This is how friends end up in a video. The owner has his friends' signed authorization, which cut.pro's terms require for real people's faces.
- **A level** that picks the model (`ai-videos/ai-video-service.ts`). Credits quoted at 720p on 2026-12-01, one credit being about USD 0.018:

| Level | Prompt or one photo | Several photos (references) |
| --- | --- | --- |
| `economico` | Grok Imagine 1.5 Lite: 6 credits for 4 s | Seedance 2.0 Mini: 18 for 5 s |
| `normal` (default) | Veo 3.1 Lite, with sound: 15 for 4 s | Seedance 2.0 Fast: 42 for 5 s |
| `premium` | Veo 3.1 Fast: 55 to 86 for 4 s | Seedance 2.0: 108 for 5 s |

- **Seconds**, 4 by default. A length the model does not offer is rounded up to the next one by cut.pro, and the quote says which.
- **Format**: vertical (9:16) by default, or horizontal.

## How it runs

In the server process, in the background, like images:
1. Each photo is uploaded (`POST /generations/media`, multipart).
2. `POST /generations/quote` gives the price in credits, free.
3. `GET /balance` must cover it; otherwise the chat says what it costs and what is left, and nothing is spent.
4. `POST /generations` with that exact price and an `Idempotency-Key`, so a retry never pays twice.
5. `GET /generations/{id}?wait=60` until `ready` or `failed`, for up to 25 minutes.
6. `GET /generations/{id}/download` gives a link valid for 6 hours; the MP4 is saved as a chat attachment and announced with what it cost.

A failed generation (real faces, safety, copyright, timeout) is refunded by cut.pro, and the chat explains why it failed. A server restart in the middle loses the wait: the video stays in the cut.pro library.

Chat attachments now serve `video/mp4` inline with byte ranges, so the iPhone plays the video in the chat.

## Account and key

- Account: lminervino18@gmail.com on cut.pro, free plan since 2026-12-01: 15 credits a month, with a watermark. Inicial is USD 9.90 for 100 credits, Plus USD 19.90 for 1000.
- `CUTPRO_API_KEY` in `/etc/jarvis/jarvis.env` (and the owner's `~/.jarvis-setup/jarvis.env`). Without it the tool says it is not configured. Keys are created at cut.pro › Mi perfil › API.

## Privacy

Photos and prompts go to CutPro Tecnologia LTDA (Brazil) and the model providers it uses (Google, xAI, ByteDance and others). Its privacy policy keeps every generation record (prompt, reference files, output) for the legal limitation period, even after deleting it from the library. Do not send anything the owner would not want to leave his server.
