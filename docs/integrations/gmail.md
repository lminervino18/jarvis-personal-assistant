# Gmail

Reading, sending, labeling, organizing and trashing mail in the owner's Gmail through the Gmail REST API, with one Google authorization per account label.

## Behavior

- Scopes: `openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/calendar.app.created` (Calendar: `docs/integrations/calendar.md`). Reading (`gmail_search`, `gmail_get_thread`, `gmail_labels`) only issues `GET` requests to `users.messages.list`, `users.messages.get` (metadata), `users.threads.get` and `users.labels.list`; reading never modifies labels or marks as read.
- Organizing and cleaning (`gmail.modify`):
  - `gmail_labels` lists user and system labels (`personal`, `work`, or `all`).
  - `gmail_create_label` and `gmail_update_label` create (supporting nested `Parent/Child` names), rename and delete user-created labels; system labels cannot be renamed or deleted.
  - `gmail_organize` adds/removes labels (auto-creating missing user labels), archives (`archive: true` removes `INBOX`; `archive: false` restores `INBOX`), marks read/unread, stars/unstars, marks important or moves to/from spam across up to 100 threads (`users.threads.modify`) or messages (`users.messages.batchModify`). Immutable system labels (`SENT`, `DRAFT`, `CHAT`) and `TRASH` are rejected (Trash goes through `gmail_trash`).
  - `gmail_trash` moves threads or messages to Trash (`users.threads.trash` / `users.messages.trash`) or restores them (`untrash`, `restore: true`). Permanent deletion (`delete` / `batchDelete`) is never exposed or called, and `gmail.modify` does not allow permanent deletion without `mail.google.com`.
  - All mutating Gmail tools (`gmail_create_label`, `gmail_update_label`, `gmail_organize`, `gmail_trash`, `gmail_send`) are in `stateChangingTools`: when a turn has read untrusted content (such as `gmail_search` or `gmail_get_thread`), `tools/runner.ts` holds the call in a confirmation card showing the target subjects/senders and exact changes until the owner confirms (except in the owner's `@jarvis` WhatsApp turns).
  - Accounts authorized before `gmail.modify` existed still read and send mail, show `"Reconectar para ordenar y borrar"` with a `Reconectar` action in Configuración › Conexiones, and emit an `integration` reconnect card if a management tool is called before reconnecting.
- Sending: `gmail_send` (in `stateChangingTools`) sends right away on an untainted turn or stops at a confirmation card with sender, recipients, subject and exact text after the turn read untrusted content; the runner's idempotency keeps a retried call from sending twice. A corrected mail to the same recipients replaces the pending card. An account connected without `gmail.send` or `gmail.modify` refuses and shows a reconnect card.
- Labels: `personal` and `work`. Each label is bound to the real email Google reports in the ID token. Connecting a label that is bound to a different email is refused, and so is connecting an email already stored under the other label. A label whose access was revoked by the owner can be rebound.
- Current state: only `personal` is connected. `work` is fully supported but shows as `disconnected` ("Cuenta de trabajo: no conectada"), never as an error. `gmail_search` with `account: all` searches the connected accounts, labels every item with `account` and `accountEmail`, and lists the skipped ones in the coverage note.
- Results carry From, To, Subject, Date (ISO, owner's time zone), snippet, Gmail labels and, for threads, the text of each message (the `text/plain` part, or the HTML turned into text with hidden text, styles and head removed when the plain part is much shorter; the server keeps up to 120000 characters), at most the latest 15 messages, and attachments as `index`, name, type and size. `gmail_get_thread` shows the newest message up to 12000 characters by default (older ones 3000; `bodyChars` up to 60000) and says `bodyTruncated` when something is left. `gmail_get_attachment` (account, messageId, index) downloads one file, up to 20 MB, saves it as a chat attachment and returns what it has inside (PDF, Word, Excel and CSV text, photos, audio transcript) with the same reader as the chat files; it is third-party content like the mail itself. Hidden/format characters are stripped from text.
- Everything returned is third-party content. The tools are in `untrustedContentTools`: the turn becomes tainted and any state-changing tool then needs owner confirmation (`tools/runner.ts`). The MCP wrapper prefixes results with an untrusted-content notice.

## Setup

1. Google Cloud project: enable the Gmail API.
2. OAuth consent screen: user type External for a personal Gmail account (Internal only exists inside a Workspace organization). Add the owner as a test user while the app is in Testing.
3. Create an OAuth client of type Web application. Authorized redirect URI: `<PUBLIC_ORIGIN>/api/integrations/google/callback` (or the value of `GOOGLE_REDIRECT_URI`).
4. Set the environment variables below and restart. `integrations_status` reports Gmail as `disabled` and lists what is missing until they are set.
5. As the owner (logged in), open `<PUBLIC_ORIGIN>/api/integrations/google/start?label=personal`, approve, and you are redirected to `<PUBLIC_ORIGIN>/?integration=gmail&status=connected&label=personal`. Failures redirect with `status=error&reason=<code>` (`denied`, `invalid_state`, `scope_missing`, `no_refresh_token`, `identity_rejected`, `label_bound`, `email_bound`, `unavailable`). The Gmail scope checkbox must stay ticked on the consent screen; granular consent that drops it is refused.
6. Disconnect with `POST /api/integrations/google/revoke` and body `{"label":"personal"}` (owner session; the web app sends the allowed origin). The grant is revoked at Google (best effort), the token is wiped and the status becomes `revoked`.

| Variable | Required | Notes |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | yes | OAuth web client id. |
| `GOOGLE_CLIENT_SECRET` | yes | OAuth web client secret. |
| `GOOGLE_REDIRECT_URI` | no | Defaults to `<PUBLIC_ORIGIN>/api/integrations/google/callback`. Must match the console exactly. |
| `TOKEN_ENCRYPTION_KEY` | yes | Base64, 32 bytes. Keep it outside the database. |
| `TOKEN_ENCRYPTION_KEY_PREVIOUS` | no | Old key during rotation. On start, tokens sealed with it are rewrapped with the current key. |

## Security model

- OAuth web flow with PKCE (S256), `access_type=offline`, `prompt=consent`. `state` is 32 random bytes, only its SHA-256 is stored in `oauth_states`, it is single use and expires after 10 minutes. The PKCE verifier is stored encrypted.
- The callback does not require the owner session cookie, because the session cookie is `SameSite=Strict` and is not sent on the cross-site redirect back from Google. Its authority is the one-time state that only the owner-only `start` route can create.
- Refresh tokens are encrypted with AES-256-GCM (`crypto/token-cipher.ts`, versioned format, bound to the label). Access tokens live in memory only. Tokens never appear in tool results, logs or errors.

## Failure handling

| Situation | Result |
| --- | --- |
| Refresh answers `invalid_grant` | Account `expired`, tool error `auth_expired`, an `integration` card with a "Reconectar" link to `/api/integrations/google/start?label=...`. |
| Owner revoked the grant | Account `revoked`, tool error `revoked`. |
| Label not connected | Tool error `not_connected` (non-retryable) and a "Conectar" card, only when that label was requested explicitly. |
| Gmail 401 | One refresh and retry, then `auth_expired`. |
| Gmail 429, or 403 with a rate-limit reason | `rate_limited`, retryable. |
| Gmail 5xx or network | `upstream_error`, retryable. |

`integrations_status` shows each label as `connected`, `needs_action` (expired), `disconnected` (not connected or revoked) or `error`.

## Testing vs In production

- While the consent screen is in Testing with user type External, Google issues refresh tokens that expire after 7 days (unless only name, email and profile scopes are requested). Expect `expired` weekly and a reconnect.
- Google also invalidates refresh tokens that were not used for six months, tokens of users who changed their password when the token has Gmail scopes, and the oldest token when more than 100 exist per account and client.
- For personal use the practical choice is to publish the app (publishing status In production) without going through verification: the 7-day expiry no longer applies, and the owner sees the "Google hasn't verified this app" screen once (Advanced, continue). `gmail.readonly` is a restricted scope, so verification and a security assessment would only matter for distributing the app to other people. Confirm the current limits in the console before relying on this; it has not been validated against a real account.

## Workspace (work account)

- A Workspace admin can restrict third-party app access (API controls). If the work account blocks the client, the consent screen reports an error and the admin has to allowlist the OAuth client id as trusted.
- If the Cloud project belongs to the same Workspace organization, the consent screen can be Internal: no verification and no 7-day expiry, but only for that organization's users.
- The work account must be connected from a browser signed in to that account, using `label=work`. The server refuses to bind it if the email equals the personal one.

## Official Gmail MCP server: decision

Evaluated https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server. It is a remote server (`gmailmcp.googleapis.com`) in Developer Preview that needs the `gmail.compose` scope and exposes label and draft modification tools. Decision: do not use it. It would break the read-only guarantee, put third-party content outside the in-process taint and confirmation policy, and depends on a preview program. Revisit when it is generally available with a read-only configuration.

## Validation status

Implemented and tested with fixtures (`fixtures/synthetic/gmail`, fake Google endpoints). Not validated against the real Google OAuth screen or Gmail API: pending owner connection of the personal account.
