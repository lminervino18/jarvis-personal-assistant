# Images

JARVIS creates and edits images with the OpenAI Images API and leaves them in the chat. It can also send them by WhatsApp.

Status: *implemented* and *tested with fixtures*. The API key is *validated with real service*: OpenAI answered `insufficient_quota` on 2026-11-25 because the account has no credit yet.

## Flow

```
owner: "haceme una imagen de… (con esta foto) y mandásela a Ana"
  → image_create (returns at once; JARVIS keeps talking)
      → background: POST /v1/images/generations, or /v1/images/edits with the owner's photos as image[]
      → saved as an attachment → chat message with the image + push «Lista la imagen»
      → with sendTo: queued in wa_outbox with the image, sent at most once by the bridge
```

## Pieces

| Piece | Where |
| --- | --- |
| Service | `apps/server/src/images/image-service.ts` |
| Tool | `apps/server/src/tools/image-tools.ts`, `image_create` (state-changing: after third-party content it waits for the owner's OK) |
| Input | `toolInputs.image_create` in `packages/contracts/src/tools.ts` |

## Settings

| Variable | Meaning |
| --- | --- |
| `OPENAI_API_KEY` | Restricted key with only Images allowed. Without it the tool says image generation is not configured. |
| `IMAGE_MODEL` | Optional, default `gpt-image-2`. |

## Cost

The API is billed apart from ChatGPT Plus, from prepaid credit. Estimates for gpt-image-2 at 1024×1024 (third-party figures, checked 2026-11-25):

| Quality | Per image |
| --- | --- |
| low | about USD 0.006 |
| medium (default) | about USD 0.05 |
| high | about USD 0.21 |

Reference photos add input cost. Set a monthly limit in OpenAI's Billing.

## Errors

OpenAI's answers are turned into a sentence the owner can act on:
- no credit: "cargalo en platform.openai.com › Billing";
- content policy;
- an invalid key;
- rate limits.

## PNG with transparency (`png_edit`)

An own tool, with no third-party background remover, because those cannot tell a background from a same-colored part of the drawing (the white between an arm and the body, inside a letter). Here the automatic step and JARVIS's own eyes work together:

1. JARVIS calls `png_edit` with the image (`attachmentId` from the chat or `transferId` from Archivos or Creaciones) and ordered `ops`. Every call starts from the original.
2. The tool answers with a **preview the model sees**: the result over checkerboard (or magenta, white or black), with a red grid numbered every 10 %, so it can aim at coordinates. The grid is only in the preview.
3. JARVIS corrects the steps and calls again until it is right. Only with `final: true` the PNG is saved (attachment, chat card and Creaciones).

Steps: `remove_background` (detects the border color; `edges` keeps the same color enclosed in the drawing, `everywhere` removes it too; tolerance and soft edge), `remove_at` (clears the area touching a point), `restore_at`, `restore_rect` and `erase_rect`, `defringe` (eats the halo), `crop`, `trim` and `resize`.

No new dependency: PNG is read and written in `apps/server/src/images/png-codec.ts` (zlib); other formats go through ffmpeg to RGBA first. Pictures are worked at 2048 px on the long side. Code: `images/png-edit.ts`, `tools/png-tools.ts`. Status: *implemented*, *tested with fixtures*; not yet tried with real photos and ffmpeg conversions on the server.

## WhatsApp stickers (`sticker_make`)

Built on the same pieces as `png_edit`. The owner asks in the chat or with an `@jarvis` in WhatsApp; JARVIS composes the sticker with total freedom and sends it as a real sticker.

1. Sources: up to four images (`attachmentIds` or `transferIds`), or none for a text-only sticker. `removeBackground` runs the automatic cut-out (`remove_background` + `trim`); a hard cut is done first with `png_edit`. An invented picture is made first with `image_create`.
2. Several images are laid out in a row, a column or a grid inside 512 × 512, over transparency or a flat `background`.
3. Text (optional) is drawn with resvg in one of eight bold fonts, with an outline, wrapped to at most three lines and shrunk to fit. It sits at `textPosition` (top, center, bottom) or an exact `textY`. The draft preview, which only the model sees (red 10 % grid), lets JARVIS check that the text is readable and does not cover a face.
4. With `final: true` the PNG becomes a WebP through ffmpeg (libwebp, quality lowered until it is under WhatsApp's 100 KB), saved as an attachment, shown in the chat and left in Creaciones. With `sendTo` (a chat, or `me`) it goes to the WhatsApp outbox; the bridge sends a WebP attachment named `*.sticker.webp` as a sticker (any other WebP stays a photo) (`sticker` content, no caption). It may also go to the chat that is being answered with an `@jarvis`, because it does not clash with the text reply.

Code: `images/sticker.ts`, `tools/sticker-tools.ts`. Status: *implemented*, *tested with fixtures*; not yet tried with real photos, ffmpeg's WebP encoder and a real WhatsApp send.

For an invented picture («creame un sticker de…») `image_create` takes a `sticker` option (text, text position, background removal on by default) plus `sendTo`: when ChatGPT finishes, the service itself cuts the background, converts to the sticker WebP and queues it for the chat (`ImageService.makeSticker`). It does not go through a `then` follow-up turn, because those turns are not written by the owner, so the write check refuses their writes and sends (it blocked the first real sticker on 2026-12-28).
