# Publicaciones

Everything JARVIS has online on the public domain (`p.lminervino18.com`), in one section of the app: «Publicaciones», in the side bar on a computer and the globe button at the top on the phone (`/publicaciones`).

Status: *implemented*, *tested with fixtures* (server: listing, keep, delete, expiry warnings, app deletion through the host; web: texts).

## What it lists

| Kind | Link | Lasts |
|---|---|---|
| Pages | `/<slug>` | 7 days after their last change (a new version counts), unless kept |
| Apps | `/a/<secret>/` | 7 days after their last published version, unless kept |
| Download links | `/d/<token>` | 7 days from creation, always |

Transferencias links are not here: they live in Transferencias and last 24 hours. The `/especial` game was set up by hand outside JARVIS and is not listed.

## What the owner can do

Each publication is a square tile like Transferencias: a live, shrunken preview (pages and apps in a frame that takes no taps; download links show the photo, or the file type), a badge with the kind, the title and when it goes away. Tapping the tile opens the link.
- **Link** button copies the link.
- **Pin** («Mantener»): the page or app stops expiring. Tapping it again gives it a fresh week.
- **Trash** («Borrar»): two taps, the second one reads «¿Borrar para siempre?» (and names the answers a page collected). It is final:
  - a page is deleted with its answers; the owner's images stay in the chat;
  - an app goes through the host as a signed `delete` request: container, code, data and every earlier archive are removed, then its builder folder in `/work/apps/<id>`. Nothing is archived. Only the daily backups keep a copy, for up to 30 days;
  - a download link stops working at once.

## Previews

Pages and apps are shown in an `iframe` of their real URL, three times the tile's size and scaled down, with `sandbox="allow-scripts allow-same-origin"` (their own origin, never the app's), no taps and no forms. For that, the pages host answers `frame-ancestors <the JARVIS origin>` instead of `'none'`, and the app's CSP allows `frame-src` of the public domain. Nothing else can frame a page. Photo download links show the owner-only attachment.

## Expiry

`Publications.sweep` runs in the server every 15 minutes:
- it deletes pages and apps past their date, with the same deletion as «Borrar»;
- it warns the owner by push and in the chat once, about a day before a page or app goes away («Mañana se borra…»), with a tap that opens Publicaciones;
- it removes expired download links.

The week is `PUBLICATION_DAYS` in `publications/expiry.ts`. The date lives in `pages.expires_at` (jarvis.db) and `apps.expires_at` (work.db); `NULL` means kept. Pages and apps that existed when this shipped got a week from the deploy (2026-12-01).

## Apps taken down from the chat

`app_stop` («ya pasó el cumple, bajala») still archives code and data as a memory, as before. Deleting from Publicaciones or by expiry leaves nothing.

## Code

- Server: `apps/server/src/publications/` (service, routes, expiry), `PageStore.published/setExpiry/expired/delete`, `AppService.remove/keep/expired`, `FileLinks.live/revoke`, `AppHost` `delete` requests.
- Web: `apps/web/src/ui/PublicationsScreen.tsx`, `apps/web/src/publications/api.ts`.
- The app host handles requests in arrival order, so a deletion never runs before a deploy that was asked first.
