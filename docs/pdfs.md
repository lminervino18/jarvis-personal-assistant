# PDFs

Jarvis makes PDFs with `pdf_create` (`apps/server/src/tools/pdf-tools.ts`). The model writes the content as ordered blocks (`PdfBlock` in `packages/contracts`):
- `heading`, `text`, `list` (ordered or not);
- `table` (up to 8 columns and 100 rows);
- `chart` (`bar`, `line` or `pie`, with labels, up to 5 series and an optional unit);
- `image` (a JPEG or PNG chat attachment);
- `note` (a highlighted box);
- `link` (http or https only);
- `pagebreak`.

**Look:**
- An A4 page, white and simple: Space Grotesk for titles, Inter for text, one cyan accent, the title, an optional subtitle and the date on top (`showTitle: false` leaves them out). No brand: `branded: true`, only when the owner asks, adds «J.A.R.V.I.S» to the header and footer and the signature at the end.
- Every page has its number at the bottom.

## Existing files: `pdf_edit`

Builds a new PDF, with no brand and nothing added, from parts (`PdfPart`): a PDF or a JPEG/PNG photo from the chat, by attachment id.
- Merge: several parts in order.
- Keep pages: `pages` («1-3,5», «2-», «-2», «último»); remove pages: `without`; `rotate` 90, 180 or 270.
- A photo becomes one A4 page (landscape if the photo is), scaled to fit.
- The originals are never changed. Encrypted or damaged PDFs are refused with the file's name. Built with `pdf-lib` (`pdfs/pdf-edit.ts`).

## Finding files: `chat_files`

The attachment id only travels in the message that carries the file, so a scan or photo mentioned later would be lost. `chat_files` lists the newest chat files (scans from the iPhone app included) with id, name, type, size and date, and with an id it also returns what the file holds (photos, text of PDFs, Word and Excel, audio transcripts).

**Rendering:**
- [pdfmake](https://github.com/bpampuch/pdfmake) 0.3, pure JavaScript on the server, with no browser. Charts are SVG drawn by `pdfs/charts.ts`. Bars start at zero; lines fit their values in four round steps.
- Fonts come from `@fontsource` as WOFF: fontkit fails to subset the WOFF2 files.
- pdfmake may not fetch URLs and reads only those font files (`setUrlAccessPolicy`, `setLocalAccessPolicy`).
- Its own types (`@types/pdfmake`) pull DOM globals into the whole server, so `pdfs/pdfmake.d.ts` declares only what is used.

**The result:** a chat attachment (`application/pdf`), shown as a card. To send it, the model uses `whatsapp_send` or `gmail_send` with its id. Creating a PDF changes nothing outside, so it runs even after a web search; sending still needs the owner's OK in that case.
