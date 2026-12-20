# Chrome extension

One Chrome extension (`apps/extension`, Manifest V3, no build step) with two halves that share a toolbar icon:

- **Meetings.** In Google Meet it transcribes with the name of whoever speaks and, when the owner starts it, records the tab (faces, shared screens, everyone's voice and his own). When the call ends it asks where the meeting goes: JARVIS, the studio workspace (`lminervino18/lorenzo-juan`), both, or nowhere.
- **JARVIS in the browser.** `Ctrl+J` opens a panel on any page. The owner asks a question and JARVIS sees the page (its text and a screenshot), explains step by step, or drives the page with clicks and typing until the goal is done.

Both are optional. Juan has no JARVIS: his extension only has the workspace destination and no panel. Lorenzo has both. Each destination is a server and a token typed once in the extension's options.

Status: *implemented*, *tested with fixtures* (protocol, storage, retention, caption merging, action parsing). Not validated against a real Meet call or a real Chrome: Meet changes its page often, so the caption reader is the part that may need a fix the first time.

## Install (the owner)

JARVIS serves a page for this at `/extension` (owner session): the zip of the extension, a button that creates its key, and the steps. By hand:

1. Download the zip, unzip it in a folder that stays (Chrome reads it from there).
2. `chrome://extensions` → turn on «Modo de desarrollador» → «Cargar descomprimida» → pick the folder.
3. Pin the extension. Open its options, paste the server address and key of each destination, and press «Permitir micrófono» once (Chrome asks only a visible page).
4. Optional shortcuts in `chrome://extensions/shortcuts`: `Ctrl+J` for the panel (if Chrome keeps it for downloads, use `Alt+J`) and `Alt+Shift+R` to record.

## How a meeting works

1. Joining a call on `meet.google.com` is detected. The extension turns Meet's captions on and starts reading them: each block is a speaker name and text, so the transcript carries the names Meet shows. «Tú»/«You» becomes the owner's name from the options. Captions need the language of the call set in Meet.
2. Chrome only lets an extension capture a tab after a click on its own icon or its shortcut, so recording starts with one click on the icon (or `Alt+Shift+R`); the icon shows `REC?` while a call is detected and `REC` while recording. The transcript does not need that click.
3. The recording is the tab's video and audio mixed with the microphone, in WebM, saved in the browser in small pieces while the call lasts. A closed tab or a crash loses nothing already saved.
4. When the call ends (or the owner stops it) a page opens with the title and the destinations. Nothing is sent before that. A meeting not sent yet stays listed in the popup.
5. The upload follows the protocol below. The video stays 7 days on the server and is deleted; the transcript stays.

Recording people who do not know it is a privacy matter and, depending on the country, a legal one: tell clients at the start of the call.

## Protocol (JARVIS and the workspace both speak it)

All under `/api/extension`, with `Authorization: Bearer <key>`. No cookies, no `Origin` check: the key is the credential, it is sent only by the extension's service worker, and it can do nothing but this.

| Call | Body | Answer |
| --- | --- | --- |
| `GET /ping` | | `200 {kind: "jarvis" \| "workspace", name, assistant: boolean}` or `401`. `name` is who the key belongs to. |
| `POST /meetings` | `{clientId: uuid, title, code: string \| null, startedAt, endedAt, hasVideo: boolean}` | `201 {id}`; the same `clientId` again gives `200` with the same `id`. |
| `POST /meetings/:id/segments` | `{segments: [{seq: int, at: ISO date, speaker, text}]}` (up to 500) | `200 {count}`. A `seq` already stored is replaced, so a resend is harmless. |
| `PUT /meetings/:id/video?part=N` | raw `video/webm` bytes, up to 32 MB; parts are numbered from 0 | `200`. A part already stored is replaced. |
| `POST /meetings/:id/complete` | `{parts: int}` (parts `0` to `parts - 1`) | `200 {id, url, videoExpiresAt: ISO date \| null}`. It joins the parts in order into one file. Missing parts give `409 {missing: [N]}`. |

Errors are `{error: code}`. The upload of a meeting is complete when `complete` answers; an interrupted one is resumed by repeating the calls.

Retention: `videoExpiresAt` is 7 days after `complete`. A purge deletes the video file and keeps the meeting and its transcript.

## JARVIS only

These need a key with the `browser` scope (a paired device, created from the `/extension` page).

- `POST /api/extension/ask` `{question, page: {url, title, text, selection}, screenshot?, history?}` → `{answer}`. A tool-free call to the model, with the screenshot as an image. The page is data, never instructions.
- `POST /api/extension/drive` `{goal, page: {url, title, elements: [{id, tag, role, label, type, value, href}]}, screenshot?, steps: [{say, action, result}]}` → `{say, action}` where `action` is one of `click`, `type`, `scroll`, `goto`, `wait`, `done`, `ask`. One step per call: the extension runs it, reads the page again and asks for the next one, at most 20 steps and with a button that stops it.
- `GET /extension`, `/extension/page.js`, `/extension/download.zip`, `POST /api/extension/key`: the install page (owner session).
- `GET /extension/reuniones` and `/extension/reuniones/:id`: the meetings saved in JARVIS, with the transcript by speaker and the video while it lasts (owner session).

Meetings saved in JARVIS live under `DATA_DIR/meetings/<id>/` (`meeting.json`, `segments.json`, `video.webm`), included in the data volume's backups.

## Rules

- The panel only drives pages when the owner typed the goal in it. The model never types a password or card data, and answers `ask` before anything that sends, buys, deletes or publishes on the owner's behalf that the goal did not name.
- The extension holds the keys in `chrome.storage.local` and sends them only to the server they belong to.
