# Archivos

Files kept in their original quality for 24 hours, to pass them between the owner's phone and any computer, or to receive them from someone with a link.

Status: *implemented* and *tested with fixtures*. A real end-to-end run in Chromium against the real routes, tus and ffmpeg: a 40 MB file came back with the same SHA-256. Validation on a real iPhone is pending.

## How files get in

- **Jarvis, for what it fetches:** what it downloads or brings from Drive is left here for 24 hours. What it *creates* (images, PDFs, videos, AI videos, edited videos with their cover) goes to Creaciones for a week (`docs/publications.md`).
- **The owner, from the chat:** «+» › «Transferir en calidad original». It uploads the bytes as they are, unlike «Foto o archivo para Jarvis», which compresses images for the model.
- **The owner, from Archivos:**
  - phone: the sections drawer (swipe right anywhere, or the menu button at the top left), or the notification;
  - computer: the sidebar.
  - Files can be dropped on the page.
- **Someone else:** an upload link (`/subir/<token>`) created from Archivos or by Jarvis (`transfer_upload_link`). It is a page with no account and lasts 24 hours.

Uploads are resumable (tus, 4 MB chunks). Caddy cuts a request body only when no byte arrives for a minute (`read_body_idle`), never for its total length, so the iPhone share sheet can send a large video in a single request:
- a dropped connection or a minimized app resumes on its own;
- choosing the same file again after a reload continues where it stopped;
- closing the page stops the upload, because no web page can upload after it is closed.

## How files get out

- Archivos shows photos and videos as thumbnails, made once by ffmpeg (480 px, and 1600 px for the viewer). Music gets an icon and plays in the viewer; GIFs animate. Any other type shows its extension and downloads as is.
- Each thumbnail has its own buttons:
  - download: downloads the original without opening the file. On a phone it is a share button instead: it brings the original and opens the share sheet («Guardar video», «Guardar en Archivos»), because an installed web app on iOS cannot download;
  - delete: the first tap asks «¿Borrar?», the second deletes.
- In the viewer, a photo always fits the screen. «Ampliar», a double tap or a double click zooms it: a tall image fills the width and scrolls from the top, other photos grow up to three times. On a computer the arrows sit in the side margins, on a phone in the top bar, so they never cover the photo.
- Videos play from the original by ranges, so only what is watched is downloaded.
- «Bajar original» downloads the exact bytes; on a phone it is «Guardar o compartir», with the same share sheet.
- «Convertir a» in the viewer makes an MP3 of a video or song, or an iPhone version of a video, as a new file next to it. Details in `docs/media-downloads.md`.
- A share link (`/bajar/<token>`) lets anyone download one file while it exists.
- An upload from a computer or through a link notifies the phone: a push and a chat line, at most one per sender every two minutes. The notification opens `/transferencias`.

### Several at once

«Seleccionar» lets the owner pick files, or all of them, and download them in one ZIP (`POST /api/transfers/zip`). The answer is a one-hour link (`/api/public/zips/:token`), kept in the server's memory, that also works from Safari outside the app: a computer downloads it right away, a phone opens it in Safari so the download never goes through the app's memory. The ZIP is written as it is sent (`zip-stream.ts`): files are stored without compression, since photos and videos already are compressed, under their original names, with « (2)» before the extension when two repeat. The size is known beforehand, so the download shows its progress. Up to 4 GB per ZIP (no ZIP64).

### Big files on a phone

Above 150 MB, the phone does not bring the file into the page to share it: a 575 MB match made iOS restart the app for memory. «Bajar con Safari» opens a one-day direct link, made as the file opens, and Safari downloads it to Archivos by itself.

## Limits and security

- **Files and space:**
  - 20 GB per file and 20 GB in total per upload link.
  - An upload is refused if it would leave less than 10 GB free on the server.
  - Files, their previews and links are deleted after 24 hours: sweep every 15 minutes, plus a check on every request.
- **Who uploads and where:**
  - The server decides who is uploading: the owner's session, or the link's token sent in the `upload-link` header.
  - That decision is passed to the tus hooks keyed by the server's own request object, never through a client header.
  - Each uploader can only continue its own uploads.
- **Tokens:** link tokens are random, stored as SHA-256 hashes, and shown only when created.
- **Untrusted content:**
  - Names of files that arrived through a link are third-party content. They never go into the chat message; Jarvis reads them only through `transfer_list`, which marks the turn as untrusted.
  - Downloads are served as attachments with `nosniff` and a sandbox CSP.

Code:
- server: `apps/server/src/transfers/`, plus `tools/transfer-tools.ts`;
- web: `apps/web/src/transfers/`, `ui/TransfersScreen.tsx`, `ui/TransferViewer.tsx` and `ui/PublicPages.tsx`.

### Saving several at once on a phone

Selecting files on a phone offers **Guardar N en el teléfono** instead of the ZIP (the ZIP stays as a small link, and is the only option on a computer). It brings the originals into the page and opens one share sheet with all of them, like WhatsApp: «Guardar N imágenes» or «Guardar video» in the gallery. There is no limit on how many files; what it limits is memory. Files go in rounds of up to 300 MB (`planBatches`, one tap per round); a file over 150 MB is left out and goes one by one through Safari. When the download took more than 1.5 seconds the sheet waits for a fresh tap, which iOS requires (`useSaveMany`). A selected file is shown shrunken inside a rounded blue ring with a check.
