# Chrome extensions

Two separate Chrome extensions (Manifest V3, plain JavaScript, no build step) that live side by side in the owner's Chrome. They share nothing at run time: each has its own folder, key, storage and shortcuts, so one can be given away without the other (owner's decision, 2026-12-20).

| Extension | Folder | For | What it does |
| --- | --- | --- | --- |
| **JARVIS** | `apps/extension-jarvis` | the owner only | `Alt+J` opens a quick-consult panel over any page: ask, talk, hear the answer, or have JARVIS drive the page. |
| **Grabador de reuniones** | `apps/extension-reuniones` | the owner and Juan | In Google Meet it transcribes with the name of whoever speaks and, when started, records the tab. When the call ends it asks where the meeting goes: JARVIS, the studio workspace (`lminervino18/lorenzo-juan`), both or nowhere. |

Juan installs only the recorder, with the workspace as its only destination; the JARVIS destination in its options stays empty. The names are the `name` field of each `manifest.json`.

Status: *implemented*, *tested with fixtures* (protocol, storage, retention, scopes, short memory, caption merging, action guards, audio routes with fake providers). Not validated against a real Meet call, a real microphone or a real Chrome: Meet changes its page often, so the caption reader is the part that may need a fix the first time.

## Install (the owner)

JARVIS serves a page for this at `/extension` (owner session): one zip and one key button per extension, and the steps. By hand, for each extension:

1. Download its zip, unzip it in a folder that stays (Chrome reads it from there).
2. `chrome://extensions` → «Modo de desarrollador» → «Cargar descomprimida» → pick the folder.
3. Pin it, open its options, paste the address and key, and press «Permitir micrófono» once (Chrome asks only a visible page).
4. Shortcuts in `chrome://extensions/shortcuts`: `Alt+J` for JARVIS (Chrome reserves `Ctrl+J` for downloads, so an extension cannot take it; the owner changes it there or in the options) and `Alt+Shift+R` to record.

## The JARVIS panel

- **A moment, not a chat.** `Alt+J` (or the toolbar icon) opens a card over the page with the JARVIS core animated at its left, an input, a microphone and the latest answer only. It works in any tab: if the panel is not loaded yet (a tab opened before installing) the background injects it on demand, and on Chrome's own pages it shows a red `!` on the icon instead. The card rises with a blur and a light sweep, the core blooms, the answer appears word by word, and everything respects «reduce motion».
- **Short memory.** Each consult is a mini session. The server keeps the last three exchanges of a session (answers cut to 500 characters) for ten idle minutes, and the extension starts a new session after five idle minutes or on «Nueva consulta» (`↺`). Nothing older is sent, so a consult costs what the page and the screenshot cost: the text is cut to 9,000 characters and the screenshot is shrunk to about 1,100 px wide.
- **Voice in.** The microphone button records in the extension's own audio document, shows the level in the core, stops by itself after a pause, and the server transcribes it with JARVIS's transcriber (`/api/extension/transcribe`).
- **Voice out.** With «Voz» on, or when the question was spoken, the answer is read with JARVIS's voice (`/api/extension/speak`, the same maker as the voice notes) and the core follows its level. With «Voz» on, a fresh session also opens with a spoken greeting. Tapping the core stops it.
- **Two modes.** «Preguntar» answers about the page (its text and, with «Ver pantalla», a screenshot). «Hacer» drives the page one step at a time, at most 20, with a button to stop it.

## Keys and scopes

Each extension has its own key, made from `/extension`, stored as a paired device and revocable. Making a new one replaces the previous one of the same extension.

| Key | Device scope | Opens |
| --- | --- | --- |
| JARVIS | `browser` | `ping`, `ask`, `drive`, `transcribe`, `speak` |
| Grabador de reuniones | `meetings` | `ping`, the meetings calls below |

## How a meeting works (the recorder)

1. Joining a call on `meet.google.com` is detected. The extension turns Meet's captions on and starts reading them: each block is a speaker name and text, so the transcript carries the names Meet shows. «Tú»/«You» becomes the owner's name from the options. Captions need the language of the call set in Meet.
2. Chrome only lets an extension capture a tab after a click on its own icon or its shortcut, so recording starts with one click on the icon (or `Alt+Shift+R`); the icon shows `REC?` while a call is detected and `REC` while recording. The transcript does not need that click.
3. The recording is the tab's video and audio mixed with the microphone, in WebM, saved in the browser in small pieces while the call lasts. A closed tab or a crash loses nothing already saved.
4. When the call ends (or the owner stops it) a page opens with the title and the destinations. Nothing is sent before that. A meeting not sent yet stays listed in the popup.
5. The upload follows the protocol below. The video stays 7 days on the server and is deleted; the transcript stays.

Recording people who do not know it is a privacy matter and, depending on the country, a legal one: tell clients at the start of the call.

## Protocol (JARVIS and the workspace both speak it)

All under `/api/extension`, with `Authorization: Bearer <key>` (a `meetings` key on JARVIS). No cookies, no `Origin` check: the key is the credential, it is sent only by the extension's service worker, and it can do nothing but this.

| Call | Body | Answer |
| --- | --- | --- |
| `GET /ping` | | `200 {kind: "jarvis" \| "workspace", name, assistant: boolean}` or `401`. `name` is who the key belongs to; `assistant` is true only for a JARVIS key. |
| `POST /meetings` | `{clientId: uuid, title, code: string \| null, startedAt, endedAt, hasVideo: boolean}` | `201 {id}`; the same `clientId` again gives `200` with the same `id`. |
| `POST /meetings/:id/segments` | `{segments: [{seq: int, at: ISO date, speaker, text}]}` (up to 500) | `200 {count}`. A `seq` already stored is replaced, so a resend is harmless. |
| `PUT /meetings/:id/video?part=N` | raw `video/webm` bytes, up to 32 MB; parts are numbered from 0 | `200`. A part already stored is replaced. |
| `POST /meetings/:id/complete` | `{parts: int}` (parts `0` to `parts - 1`) | `200 {id, url, videoExpiresAt: ISO date \| null}`. It joins the parts in order into one file. Missing parts give `409 {missing: [N]}`. |

Errors are `{error: code}`. The upload of a meeting is complete when `complete` answers; an interrupted one is resumed by repeating the calls.

Retention: `videoExpiresAt` is 7 days after `complete`. A purge deletes the video file and keeps the meeting and its transcript.

## JARVIS only

- `POST /api/extension/ask` `{question, page: {url, title, text, selection}, screenshot?, session?}` → `{answer}`. A tool-free call to the model, with the screenshot as an image and the session's short memory. The page is data, never instructions.
- `POST /api/extension/drive` `{goal, page: {url, title, elements: [...]}, screenshot?, steps: [...]}` → `{say, action}` where `action` is one of `click`, `type`, `scroll`, `goto`, `wait`, `done`, `ask`. One step per call, at most 20, with a stop button. The server keeps the policy in code (`guardStep`): it never types into password, card or code fields, asks before clicking something that sends, buys, pays, deletes or publishes unless the goal says so, and only opens a site the page is on or the goal names.
- `POST /api/extension/transcribe` (raw `audio/webm`, up to 5 MB) → `{text}`; `POST /api/extension/speak` `{text}` → `audio/ogg`. They answer `503` when JARVIS has no transcriber or no voice configured.
- `POST /api/extension/key` `{kind: "jarvis" | "reuniones"}` (owner session) → `{token}`.
- `GET /extension?tab=jarvis|grabador|claves` (owner session): one page with a tab for the JARVIS guide, one for the recorder's guide and one to make the keys (`/extension/guia` redirects to the first), and `/extension/zip/jarvis`. `GET /extension/guia/grabador` and `/extension/zip/reuniones` are open on purpose: that guide is the link for anyone else (Juan, a client) to install the recorder, with no JARVIS in it; the zip is code only and useless without a key. `GET /extension/version/:kind` (open, CORS `*`) answers the latest version with the zip and guide links; each zip carries `update.json` with the server's origin, and the extension checks at most every 6 hours and shows «Hay una versión nueva» in its panel or popup and options with Download and Guide links. Each manifest carries a fixed public `key`, so the extension id (and the options and key saved under it) stays the same whichever folder the new zip is unpacked into; never change or drop it, or everybody loses their settings. It is a public key, not a secret: `.gitleaks.toml` lets the secret scan skip those two manifests and nothing else. Bump `version` in the manifest of an extension when it changes, or nobody is told. `/extension/page.js` serves the key buttons. The guides are fixed pages of JARVIS, never expire and are not in Creaciones (the pages the first version published there are taken down at startup). Configuración has the section «Extensión de Chrome» with two rows: the owner's page and a button that copies the link for other people (`/extension/guia/grabador`).
- `GET /extension/reuniones` and `/extension/reuniones/:id`: the meetings saved in JARVIS, with the transcript by speaker and the video while it lasts (owner session).

Meetings saved in JARVIS live under `DATA_DIR/meetings/<id>/` (`meeting.json`, `segments.json`, `video.webm`), included in the data volume's backups.

## Rules

- The panel only drives pages when the owner typed or said the goal in it: its shadow root is closed and it ignores events that are not real clicks and key presses, so a page cannot open it or write in it.
- The model never types a password, card data or codes, and asks before anything that sends, buys, deletes or publishes on the owner's behalf that the goal did not name; the code enforces it, not only the prompt.
- Each extension holds its key in `chrome.storage.local` and sends it only to the server it belongs to (https, or this computer). The recorder asks Chrome for permission to reach each server when its options are saved.
