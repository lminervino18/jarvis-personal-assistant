# Creaciones

Everything JARVIS has online on the public domain (`p.lminervino18.com`), in one section of the app: «Creaciones», in the side bar on a computer and in the sections drawer on the phone (`/publicaciones`).

Status: *implemented*, *tested with fixtures* (server: listing, keep, delete, expiry warnings, app deletion through the host; web: texts).

## Archivos or Creaciones

- **Archivos** is the owner's own material in transit: what is uploaded, searched, downloaded, received through a link or brought from Drive. It lasts 24 hours.
- **Creaciones** is what JARVIS made: edited videos, AI videos, images, PDFs (files kept for 7 days, `transfers.creation = 1`), pages, apps, projects and download links.

Tabs filter Creaciones: Todo, Videos, Imágenes, Documentos, Páginas, Apps, Proyectos, Links. Only tabs with something show, and none when there is a single kind. On a phone they scroll sideways.

A file creation has a thumbnail, **Descargar**, **Copiar link** (a share link made when tapped) and the trash (two taps, through the Archivos delete).

## What it lists

| Kind | Link | Lasts |
|---|---|---|
| Pages | `/<slug>` | 7 days after their last change (a new version counts), unless kept |
| Apps | `/a/<secret>/` | 7 days after their last published version, unless kept |
| Download links | `/d/<token>` | 7 days from creation, always |

Archivos links are not here: they live in Archivos and last 24 hours.

## Creations in the works

Creaciones also shows what is being built, first in the list, and refreshes every 3 seconds while anything is in progress:
- **Apps** that never got online: *Iniciando*, *Construyendo*, *Revisada, por publicar*, *Publicando*, with the builder's current activity and a bar of steps done. No link until it is live.
- **Projects** (tasks with a repository or new-project target): *Iniciando*, *Planeando*, *Construyendo*, *Revisando*, *Esperando tu respuesta*, *Listo para publicar*, *Publicando*; once shipped they leave the list (owner's decision, 2026-12-24: code projects are not kept in Creaciones, their code lives in the repository). Cancelled and failed tasks are not listed. They are cancelled from the chat or Construir, not deleted here.
- An app that failed before ever being online shows the error for an hour and then `Publications.sweep` deletes it. One the owner stopped before it went online is already gone.

## Links

Every tile lists all its links, each with its label (public, admin and whatever the builder declared) and a **Copiar** button.

## What the owner can do

Each publication is a square tile like Archivos: a live, shrunken preview (pages and apps in a frame that takes no taps; download links show the photo, or the file type), a badge with the kind, the title and when it goes away. Tapping the tile opens the link.
- **Pin** («Mantener»): the page or app stops expiring. Tapping it again gives it a fresh week.
- **Trash** («Borrar»): two taps, the second one reads «¿Borrar para siempre?» (and names the answers a page collected). It is final:
  - a page is deleted with its answers; the owner's images stay in the chat;
  - an app goes through the host as a signed `delete` request: container, code, data and every earlier archive are removed, then its builder folder in `/work/apps/<id>`. Nothing is archived. Only the daily backups keep a copy, for up to 30 days;
  - a download link stops working at once.

## Previews

Pages and apps are shown in an `iframe` of their real URL, three times the tile's size and scaled down, with `sandbox="allow-scripts allow-same-origin"` (their own origin, never the app's), no taps and no forms. For that, the pages host answers `frame-ancestors <the JARVIS origin>` instead of `'none'`, and the app's CSP allows `frame-src` of the public domain. Apps write their own security headers (the builder usually sends `X-Frame-Options: DENY` and `frame-ancestors 'none'`), so Caddy rewrites them on the way out: it drops `X-Frame-Options` and sets `frame-ancestors` to the JARVIS origin (`infra/caddy/Caddyfile`, `@app`). Nothing else can frame a page or an app. Photo download links show the owner-only attachment.

## Expiry

`Publications.sweep` runs in the server every 15 minutes:
- it deletes pages and apps past their date, with the same deletion as «Borrar»;
- it warns the owner by push and in the chat once, about a day before a page or app goes away («Mañana se borra…»), with a tap that opens Creaciones;
- it removes expired download links.

The week is `PUBLICATION_DAYS` in `publications/expiry.ts`. The date lives in `pages.expires_at` (jarvis.db) and `apps.expires_at` (work.db); `NULL` means kept. Pages and apps that existed when this shipped got a week from the deploy (2026-12-01).

## Apps taken down from the chat

`app_stop` («ya pasó el cumple, bajala») still archives code and data as a memory, as before. Deleting from Creaciones or by expiry leaves nothing.

## Code

- Server: `apps/server/src/publications/` (service, routes, expiry), `PageStore.published/setExpiry/expired/delete`, `AppService.remove/keep/expired`, `FileLinks.live/revoke`, `AppHost` `delete` requests.
- Web: `apps/web/src/ui/PublicationsScreen.tsx`, `apps/web/src/publications/api.ts`.
- The app host handles requests in arrival order, so a deletion never runs before a deploy that was asked first.
