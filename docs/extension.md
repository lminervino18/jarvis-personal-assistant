# Chrome extensions

Two separate Chrome extensions (Manifest V3, plain JavaScript, no build step) that live side by side in the owner's Chrome. They share nothing at run time: each has its own folder, key, storage and shortcuts, so one can be given away without the other (owner's decision, 2026-12-20).

| Extension | Folder | For | What it does |
| --- | --- | --- | --- |
| **JARVIS** | `apps/extension-jarvis` | the owner only | `Alt+J` opens a small floating chat in any tab: ask, talk, hear the answer, or tell it to do things and watch it work. |
| **Grabador de reuniones** | `apps/extension-reuniones` | the owner and Juan | In Google Meet it transcribes with the name of whoever speaks and, when started, records the tab. When the call ends it asks where the meeting goes: JARVIS, the studio workspace (`lminervino18/ovante`), both or nowhere. |

Juan installs only the recorder, with the workspace as its only destination; the JARVIS destination in its options stays empty. The names are the `name` field of each `manifest.json`.

Status: *implemented*, *tested with fixtures* (protocol, storage, retention, scopes, short memory, caption merging, action guards, audio routes with fake providers). Not validated against a real Meet call, a real microphone or a real Chrome: Meet changes its page often, so the caption reader is the part that may need a fix the first time.

## Install (the owner)

JARVIS serves a page for this at `/extension` (owner session): one zip and one key button per extension, and the steps. By hand, for each extension:

1. Download its zip, unzip it in a folder that stays (Chrome reads it from there).
2. `chrome://extensions` → «Modo de desarrollador» → «Cargar descomprimida» → pick the folder.
3. Pin it, open its options, paste the address and key, and press «Permitir micrófono» once (Chrome asks only a visible page).
4. Shortcuts in `chrome://extensions/shortcuts`: `Alt+J` for JARVIS (Chrome reserves `Ctrl+J` for downloads, so an extension cannot take it; the owner changes it there or in the options) and `Alt+Shift+R` to record.

## The JARVIS widget

- **One agent, no modes.** There is a single input. JARVIS decides by itself whether to answer from what it sees or to act, and acts without asking: it searches, opens links and new tabs, clicks, types, scrolls, goes back, switches between its tabs and keeps going until done. The only limits are a safety cap of 150 steps, the stop button (the send button turns into «Frenar» while it works), a stop when the same action repeats three times (six for scrolling) and the code policy below. A message sent while it works is added to the goal. If it asks something it needs (missing data, a password, a card, a code, or confirmation to pay, buy, send, delete or publish), the next message answers it.
- **A small floating helper, not a screen (redesigned 2026-12-23, owner's decision).** `Alt+J` (or the toolbar icon) toggles a fixed-size card (about 340 px) with no options: no history, no toggles, no resize handles, no mute. It closes with the small × on its corner, with `Esc` while writing in it or during a call, or with `Alt+J`; closing during a call hangs up. It shows only what matters now: the step it is doing while it works (one live line), «Te escucho…» while listening, and otherwise the last answer. Below, one bar: the JARVIS orb (tap it to stop it or end the recording), the text field, a microphone (talk once; the answer is read aloud because you spoke) and a phone button (call). The send button appears only when there is text or it is working (then it stops). It is dragged by any empty part of the card and keeps its place (a fraction of the window) and open state in `chrome.storage.local.widget`, so it stays open when changing tabs. The conversation lives in `chrome.storage.session`, shared by every tab, but only the last answer is shown. It always looks at the screen. A tab opened before installing gets the scripts injected on demand; on Chrome's own pages the icon shows a red `!`.
- **You see what it does.** In the page it works on, a cursor with a label moves to each element, the element is highlighted, clicks ripple, typing is progressive, the screen edge glows and a pill says «JARVIS». Every tab it uses glows the same way and joins a native cyan tab group «JARVIS» (only tabs that were not in a group; they are ungrouped when it finishes). It keeps working if you focus another tab; screenshots are only taken of the visible tab (first step, every third, after a failure or when the page has no readable elements).
- **Short memory.** Each conversation is a session. The server keeps the last three exchanges of a session for ten idle minutes, and the extension starts a new one after five idle minutes or on `↺`. A step carries the page's elements, its text only on the first step or when the address changed (cut to 9,000 characters), the list of its tabs and the last 12 steps.
- **Reads and touches any page.** Besides links, buttons and fields it lists menu options, comboboxes, checkboxes, clickable divs, elements inside open shadow roots and same-origin iframes (up to 140, those in an open dialog and in view first), each with its state, zone and, for a native `<select>`, its options. Besides `click` and `type` it can `select` an option of a native dropdown (a click cannot open it), press a `key`, `hover`, and `scroll` a panel with its own scrollbar. A click sends the full pointer sequence, and every action waits for the page to stop changing instead of a fixed pause.
- **Listens on open.** `Alt+J` opens it and starts listening at once (option «Escucharme apenas lo abro» in the options, on by default).
- **Call.** The phone button turns the card into just the orb and a hang-up button: no text, no mute. You talk, it listens again by itself after each answer, and while it works it says each step aloud («Abro Google…», at most two queued) and then the answer. The agent gets `call: true` so its sentences are fit for speaking. It needs a voice from the server: `/api/extension/speak` uses JARVIS's own voice (ElevenLabs); without it, or without credits, the call does not start and says so. Listening is Groq through `/api/extension/transcribe`. The orb is drawn at the size it is shown, so it stays sharp when the call enlarges it. A spoken step or answer is never cut by the end of the one before it (the next one starts only after the previous one was cleaned up), and the greeting counts as speaking, so listening waits for it. A call hangs up after four silences in a row and is reset when the browser starts. Like the rest of the widget, the call model has no JARVIS tools or long memory, only the short one.
- **Voice in.** The microphone records in the extension's own audio document, shows the level in the core, stops by itself after a pause, and the server transcribes it (`/api/extension/transcribe`).
- **Voice out.** With «Voz» on, or when the question was spoken, the final answer is read with JARVIS's voice (`/api/extension/speak`) and the core follows its level. With «Voz» on, a fresh conversation opens with a spoken greeting. Tapping the core stops it.

## Keys and scopes

Each extension has its own key, made from `/extension`, stored as a paired device and revocable. Making a new one replaces the previous one of the same extension.

| Key | Device scope | Opens |
| --- | --- | --- |
| JARVIS | `browser` | `ping`, `agent`, `transcribe`, `speak` |
| Grabador de reuniones | `meetings` | `ping`, the meetings calls below |

## How a meeting works (the recorder)

1. Joining a call on `meet.google.com` is detected. The extension turns Meet's captions on and starts reading them: each block is a speaker name and text, so the transcript carries the names Meet shows. «Tú»/«You» becomes the owner's name from the options. Right after the captions open it also picks «Español» as the captions language in Meet's own settings (a few tries; if the menu is not found it asks the owner to choose it), because with the English default Meet translates Spanish speech into nonsense. Not tested against the real Meet menu: its markup was never walked, so the selectors are a best effort.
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

- `POST /api/extension/agent` `{goal, session?, page: {url, title, text, selection, elements: [...], restricted}, tabs: [{n, title, url, current}], screenshot?, steps: [{say, action, result}]}` → `{say, action}` where `action` is one of `click`, `type`, `select`, `key`, `hover`, `scroll`, `goto`, `open`, `switch`, `back`, `wait`, `done` (with `say` as the answer) or `ask`. One step per call; the extension loops. The server keeps the policy in code (`guardStep`): it never types into password, card or code fields, asks before clicking something that sends, buys, pays, deletes or publishes unless the goal says so, and `goto`/`open` reach any http(s) link without asking (owner's decision, 2026-12-21). An invented element or an unparsable answer becomes an `ask` or a `done` with an apology. The page is data, never instructions.
- `POST /api/extension/transcribe` (raw `audio/webm`, up to 5 MB) → `{text}`; `POST /api/extension/speak` `{text}` → `audio/ogg`. They answer `503` when JARVIS has no transcriber or no voice configured.
- `POST /api/extension/key` `{kind: "jarvis" | "reuniones"}` (owner session) → `{token}`.
- `GET /extension?tab=jarvis|grabador|claves` (owner session): one page with a tab for the JARVIS guide, one for the recorder's guide and one to make the keys (`/extension/guia` redirects to the first), and `/extension/zip/jarvis`. `GET /extension/guia/grabador` and `/extension/zip/reuniones` are open on purpose: that guide is the link for anyone else (Juan, a client) to install the recorder, with no JARVIS in it; the zip is code only and useless without a key. `GET /extension/version/:kind` (open, CORS `*`) answers the latest version with the zip and guide links; each zip carries `update.json` with the server's origin, and the extension checks at most every 6 hours and shows «Hay una versión nueva» in its widget or popup and options with Download and Guide links. Each manifest carries a fixed public `key`, so the extension id (and the options and key saved under it) stays the same whichever folder the new zip is unpacked into; never change or drop it, or everybody loses their settings. It is a public key, not a secret: `.gitleaks.toml` lets the secret scan skip those two manifests and nothing else. Bump `version` in the manifest of an extension when it changes, or nobody is told. `/extension/page.js` serves the key buttons. The guides are fixed pages of JARVIS, never expire and are not in Creaciones (the pages the first version published there are taken down at startup). Configuración has the section «Extensión de Chrome» with two rows: the owner's page and a button that copies the link for other people (`/extension/guia/grabador`).
- `GET /extension/reuniones` and `/extension/reuniones/:id`: the meetings saved in JARVIS, with the transcript by speaker and the video while it lasts (owner session).

Meetings saved in JARVIS live under `DATA_DIR/meetings/<id>/` (`meeting.json`, `segments.json`, `video.webm`), included in the data volume's backups.

## Rules

- The widget only acts when the owner typed or said the goal in it: its shadow root is closed and it ignores events that are not real clicks and key presses, so a page cannot open it or write in it. The agent layer on pages only answers the extension's own messages.
- The model never types a password, card data or codes, and asks before anything that sends, buys, deletes or publishes on the owner's behalf that the goal did not name; the code enforces it, not only the prompt.
- Each extension holds its key in `chrome.storage.local` and sends it only to the server it belongs to (https, or this computer). The recorder asks Chrome for permission to reach each server when its options are saved.
