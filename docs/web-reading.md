# Reading links and pages

JARVIS reads any public link with three tools (`apps/server/src/tools/web-tools.ts`, code in `apps/server/src/web`). Nothing here runs a browser on the VPS and nothing costs money (owner's decision, 2026-12-14).

## Layers, fastest first

1. **Own reader (`web_read`)**: the server fetches the HTML (8 s timeout, 3 MB cap) and reads it without running it: visible text (main/article first, no menus), title, description, Open Graph and Twitter metadata, JSON-LD, readable text from the JSON that script pages embed (`__NEXT_DATA__`, `application/json` scripts, `window.__INITIAL_STATE__` and similar), links, images (lazy-loading and `srcset` aware) and embedded videos (`video`, YouTube, Vimeo and others in iframes, `og:video`, JSON-LD). A normal page takes well under a second. Results are cached in memory for 5 minutes, so reading the same link again, or paging with `offset`, costs nothing.
2. **Jina Reader (`r.jina.ai`)**: only when the first layer comes back with almost no text although the page has scripts, when it is blocked by a bot wall (403, 429, Cloudflare and captcha pages) or when the direct fetch times out; also when the model asks with `render: true`. Free, no key, about 20 requests a minute: the server keeps to 18 a minute. Only the public link goes out, never anything of the owner. A link that may carry something personal is never sent (best effort, it holds back when in doubt): secret-looking query names (`token`, `key`, `signature`, `session`...), long random-looking path segments or values, short opaque query values, and paths such as `reset`, `verify`, `invite`, `share`, `auth` or `account`. A login wall is not sent either: it would not help.
3. **Videos (`web_video`)**: yt-dlp (YouTube, X and Instagram only; its generic extractor stays off) reads title, channel, duration, date, description and subtitles (the author's or the automatic ones) without downloading anything. It goes through the same routes as downloads (WARP tunnel first for YouTube). Subtitles are turned into plain text. For Beelup match links (`beelup.com/player.php?id=…`), `BeelupSource` reads the match title and the available court cameras (`Cam 1`, `Cam 2`, etc.) and their durations without downloading video.
4. **Images**: `web_images` shows up to 4 images to the model per call and saves nothing; `web_images_save` leaves up to 20 in Archivos in their original quality (24 hours). Nothing is downloaded unless asked.

## Mercado Libre Argentina

The chat uses web_read with mercadoLibre, maxPesos, cheapestFirst, condition and scroll. There is no official API: a connected compatible iPhone gets one transient market_read action, never queued, with a canonical listing or product URL, and only when its app answers a ping (`docs/iphone/native.md`). The phone independently restricts main-frame GET navigation. Each visit uses a new nonpersistent WebKit store, one at a time, with up to three scrolls and an 8.5 second server wait. Without an awake phone the server reads the public page directly (5 seconds, no reader cache). Market reads never use external rendering, which cannot attest to the final offer URL. Phone and public reads verify product and seller identifiers after redirects. No authenticated cookies leave WebKit for the server, model or external reader.

Results are structured (`apps/server/src/web/market-listings.ts`, `market-reader.ts`):

- **Search pages**: each card becomes one listing with its title, price and currency, condition when the card says it, the canonical link to the individual publication (the seller's offer on a catalog page through `pdp_filters=item_id`, never a tracking or ad link), the photo (only from `http2.mlstatic.com`), seller, free shipping and installments only when the card shows them, and availability (paused, finished or out of stock are detected). The iPhone parses the cards in the page (`MarketBrowser.swift`) and sends them as JSON in `json0…json47` next to the plain text in `part0…part23`; the server parses the same cards from the HTML. App versions that only send text still work, flagged as unverified.
- **Publication pages**: the schema.org Product (price, currency, availability, condition, image, seller) completed with what the page shows (buy-box price, «Publicación pausada» and similar notices, the selected variant, the seller, installments, shipping and the offer's item id).
- **Shortlist**: repeated publications (same item and variation) are dropped, and so are paused, finished or out-of-stock ones, those over `maxPesos` and those in another condition. The first three are then opened one by one (15 s budget) and replaced with what their own page says: `verified: true` with `checkedAt` means price and stock were read there just now; everything else is `verified: false` («según el listado»). A catalog page that names no seller is marked `catalog` and never shown as a publication.
- **Comparison card**: `show_products` shows 1 to 4 of the publications read in the last hour (`MarketShelf`, memory only) side by side: photo, price, condition, variant, seller, shipping, installments, a short reason and whether it was verified. The card is built from what was read, never from what the model writes, and refuses unread, unavailable and catalog-only links. «Copiar comparación» copies a plain text with every link. The web shows the photos straight from `http2.mlstatic.com` (the only Mercado Libre host in the CSP).

In Configuración → Conexiones → Mercado Libre on iPhone, connect manually and tap Guardar sesión after login. Only the secure HttpOnly ssid cookie for Mercado Libre Argentina is saved in this device's unlocked Keychain. Desconectar deletes the local copy even if the server connection list fails. Seller IDs (including wid), numeric variations and listing pagination are preserved. Unsupported Mercado Libre Argentina links fail closed. Expiry, additional challenges, login flows requiring non-Mercado Libre domains and markup changes may require manual access.

Validation: the parsers, the shortlist, the verification step, the phone's extraction script (run in Node with a fake DOM) and the card are tested with synthetic fixtures (`apps/server/fixtures/synthetic/market`). The markup they read is Mercado Libre's as of December 2026 and was not checked against a live search from this work: a real search on the iPhone and on the server is pending, and selectors may need adjusting when Mercado Libre changes its pages. Native login and extraction pending hardware.

## Link previews in the chat

Implemented and tested with fixtures (2026-12-18).

Below a finished assistant message, the web shows up to two compact cards for the first distinct links JARVIS wrote in its own words, bare or as Markdown (`previewableLinks` in `apps/web/src/conversation/markdown.tsx`). Links in code, in texts ready to send, in mails and to the app itself get no card. A card shows the host the link ends up on (with the page's site name), the title, a short description and a small picture, plus «Abrir», «Copiar link» and «Compartir», which always use the link as written. It is asked for only once the message has finished arriving and comes near the screen, takes no room until it arrives and fades in. When there is no preview, nothing changes: the link stays in the text.

`GET /api/link-preview?url=` (owner only, `web/link-preview.ts` and `link-preview-routes.ts`) fetches the page with `safeFetch` (5 s, 512 KB, up to 4 redirects) and keeps only what the page declares: `og:title`, then `twitter:title`, then `<title>`; `og:description`, then `twitter:description` or the plain description; `og:site_name`; and `og:image` only when it is an absolute https address. Error statuses, files that are not HTML, pages without a title and bot walls give nothing (204). Results are kept in memory for 24 hours, and a link that gave nothing for 1 hour. Links that may do something just by being opened are never fetched: one-time logins, unsubscribes, confirmations, resets, tokens in the query, and long random-looking codes such as those of tracking links.

The picture is served by the server at `/api/link-preview/image/:id`, so the CSP stays as it is. Only pictures a preview found have an id; each is fetched with the same `safeFetch` checks (5 s, 2 MB) and served only as JPEG, PNG, GIF, WebP or AVIF, never SVG.

## When a site blocks

The result says why in plain words (anti-bot protection, login, 403, rate limit, 404, site down), whether the external browser was tried too, and the assistant tells the owner and offers to take the text or a screenshot from them. It never invents content.

## Safety

- Every fetch goes through `safeFetch`: http(s) on ports 80 and 443 only, no credentials in the link, and every host (redirects included, up to 5) is resolved and refused if any address is loopback, private, link-local, CGNAT, multicast or documentation, including IPv4 hidden in IPv6. The connection goes to the address that was checked, so a changing DNS answer cannot swap it.
- Responses are capped (3 MB pages, 15 MB images, 4× that after decompression) and time out.
- All three tools are untrusted-content tools: after one runs in a turn, state-changing tools wait for the owner's OK like with any third-party text.
- `web_images_save` is a state-changing tool: after a turn read third-party content it waits for the owner's tap (not in the owner's own WhatsApp turns). `web_images` never writes, so it needs no confirmation and its pictures are not stored.
- Known limit: like `WebSearch`, a read is a GET to an address the model chooses, so a hostile page could try to put something from the conversation in the query of a later link. Nothing private is in the tool results the model gets from these three tools beyond what the owner asked for; keep it in mind before adding tools that read personal data.
- Parsing is linear: unclosed tags and comments in a 3 MB page cost one pass.

## Limits

No JavaScript is run on the VPS, so what only appears after sign-in, after clicks or behind a real captcha cannot be read. Jina's browser sees what a visitor sees without logging in.
