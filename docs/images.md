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
