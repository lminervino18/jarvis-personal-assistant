# WhatsApp

The assistant can search and read the owner's WhatsApp history. It can send a text only through `whatsapp_send`, and only after the owner taps Confirm on a card that shows the recipient and the exact text. It never replies on its own, reacts, marks as read or changes presence.

Two sources feed the same tables (`wa_chats`, `wa_messages` with FTS, `wa_sync_state`, `wa_auth_state`):

| Source | What it is | State |
| --- | --- | --- |
| `import` | "Export chat" text files imported with a CLI. No account access. | Works offline, safe, recommended baseline. |
| `baileys` | Experimental linked-device bridge (separate process). | Disabled unless `WHATSAPP_ENABLED=true`. Owner links with a code (see Linking by code). |

## Tools

- `whatsapp_search`: full-text search (accent-insensitive, prefix terms, ranked by relevance) with optional `chatId` (a chat id or an exact chat name), `contactId`, `since`, `until`, `limit` (default 10, max 30) and an opaque `cursor`. System lines, media placeholders, deleted messages and empty texts are never returned as matches.
- `whatsapp_get_messages`: chronological window of one chat. No dates: the latest `limit` (default 30, max 50). With `before`: the latest messages up to that time. With `after` and no `before`: the first messages from that time. Limits are inclusive, so the boundary message can repeat (same `messageId`). System lines are included here.
- `contactId` matches a contact's WhatsApp JIDs (`contact_identities`), the chat linked to it, and sender or 1:1 chat names equal to the contact's display name or aliases.
- Every result includes coverage: earliest and latest message per source (and per chat when a chat is given) plus a note that a missing message does not prove it does not exist. With nothing imported or synced the tool returns no items and says so.
- Text is cut at 1500 characters per message (`textTruncated`). Results are third-party content (`untrustedContentTools`).

## Importing chat exports

In WhatsApp: open the chat, More, Export chat, Without media. Copy the `.txt` to the server and run it (paths are relative to `apps/server`, where the script runs; absolute paths work too):

```
pnpm --filter @jarvis/server wa:import <file.txt> --chat "Nombre del chat" --me "Mi nombre en el chat" [--group] [--date-order dmy|mdy]
```

The command uses `DATA_DIR` (default `./data`) and `TIMEZONE`, prints counts and coverage, and never prints message text. `--me` is the name the exporting phone shows for the owner's own messages (it marks `from_me`). `--group` forces group; otherwise a chat with more than two senders is a group.

- Formats: Android (`24/10/2026 09:03 - Ana: texto`, also 12-hour `2:05 p. m.` and `PM`) and iOS (`[24/10/26, 14:05:33] Ana: texto`), Spanish and English, with the invisible direction marks iOS adds. Multi-line messages are joined. Lines that are not part of any message, or with an impossible date, are skipped and counted.
- Date order: day-first unless the file proves month-first (a field above 12) or uses English `AM/PM` while ambiguous. Override with `--date-order`.
- Time zone: exports carry local phone time; it is read in `TIMEZONE` (America/Argentina/Buenos_Aires) and stored as UTC.
- Placeholders: `<Multimedia omitido>`, `imagen omitida`, `<Media omitted>`, `<adjunto: ...>`, `IMG-... (archivo adjunto)` become `media` with an empty text (or the caption). "Se eliminó este mensaje" and "You deleted this message" become deleted. `<Se editó este mensaje>` marks edited. Group and system lines are stored as `system`.
- Ids are a SHA-256 of chat, UTC time, sender, text, kind and the ordinal of identical lines, so re-importing the same or a longer overlapping export adds only the new messages. A message edited or deleted after the first export appears as a new row in a later export.
- Imported chats get a synthetic JID `import:<chat-name-slug>`; they are not merged with the same chat synced by the bridge (different JID).

## Baileys bridge

### Package

`baileys@7.0.2` (pinned exactly), the project's current npm name (`@whiskeysockets/baileys` publishes the same build). MIT license, published 2026-12-04, Node 20+. Not affiliated with WhatsApp. The `6.7.x` line depends on a Git-hosted `libsignal`, which is worse for supply-chain pinning, so 7.x was chosen. Until 2026-12-14 it was the release candidate `7.0.0-rc14`, which never answered the `<status>` stanza WhatsApp started using for contacts' statuses (see Minimal activity); 7.0.2 handles it and also brings `libsignal` 6.0.1 and the fixes of the 2026-12-04 security advisories. Direct dependencies: `@cacheable/node-cache`, `@hapi/boom`, `async-mutex`, `libsignal`, `lru-cache`, `music-metadata`, `p-queue`, `pino` 9, `protobufjs`, `whatsapp-rust-bridge` (pinned 0.5.4) and `ws`: about 42 packages added in total. The peer `sharp` is not optional in its metadata, so pnpm installs it with its prebuilt binaries; it is only used to make thumbnails when sending media, which this project never does. Lifecycle scripts of `baileys` (a Node version check) and `protobufjs` stay blocked by pnpm.

### Running it

The bridge is its own process (`dist/whatsapp-bridge.js`, built by `pnpm build`; `tsx src/whatsapp-bridge.ts` in development) so a WhatsApp problem cannot take the assistant down.

| Variable | Notes |
| --- | --- |
| `WHATSAPP_ENABLED` | Must be exactly `true`. Otherwise the process records status `disabled` and idles. |
| `TOKEN_ENCRYPTION_KEY` | Required: the session is stored encrypted. Without it the bridge idles. |
| `TOKEN_ENCRYPTION_KEY_PREVIOUS` | Optional, for rotation; session rows are rewrapped on start. |
| `DATA_DIR` | Same database and data directory as the server. The lock file `whatsapp-bridge.lock` lives here. |
| `LOG_LEVEL` | Default `info`. Baileys itself is capped at `warn`. |

Pairing happens from Configuración, and the bridge never offers a QR nobody asked for:
- **Without a session** the bridge waits, with status `logged_out`.
- **Asking:** tapping «Vincular» in Configuración asks it to connect (`POST /api/connections/whatsapp/wake`, which sets `wa_sync_state.wake_requested_at`). The bridge checks every 5 seconds and honors a request for 2 minutes.
- **The code or QR:** while status is `pairing`, the encrypted code (or the QR, if the owner asked for one in the chat) is available through `WhatsAppStatusSource.pairingCard()` (a `pairing` card). Configuración refreshes every 3 seconds while WhatsApp is down, so it shows each new code as WhatsApp rotates them. A QR is scanned from WhatsApp, Linked devices.
- **Expiry:** one QR session per request. If it expires, the bridge waits again and Configuración offers «Vincular».
- **Unlinking:** «Desconectar», then «Confirmar», in Configuración (`POST /api/connections/whatsapp/unlink`, the same column with `|unlink`) makes the bridge leave the account whether it is connected or down. It asks WhatsApp to remove this device (`logout`), forgets the session and the linked account (the saved number stays, for the next code) and waits in `logged_out` with a detail starting «Sin vincular:», so the monitor sends no notice. A pending unlink wins over a reconnection that is due. Configuración then offers «Vincular». Since 2026-12-14 at the owner's request; before, the button only explained how to unlink from the phone.

Stalled sessions: a session can stay connected, with its heartbeat, and stop receiving messages (WhatsApp answers nothing). In the owner's waking hours (10:00–22:00 of one day, the silence starting and ending inside them), when the account is busy (at least 300 messages from others in the three days before the last one) and nothing came in for 90 minutes, the bridge connects again once; if 45 more minutes pass the same way, it links again by itself, at most once every 12 hours: it asks WhatsApp to remove this device from the account (`logout`, five seconds at most, as for the owner's «Desconectar»), forgets the session and asks for a pairing code to the saved number, which reaches the owner as a push notification and in Configuración. WhatsApp needs the phone to approve a new device, so the owner types the code; nothing else is left to do. The moment of the last automatic link is kept encrypted (`wa_auth_state`, key `relinked_at`) so a restart does not repeat it; without a saved number nothing is unlinked. Silence counts any message, the owner's own included, which also sync. If the code is not typed in time the bridge ends in `logged_out` with a notice the monitor does tell the owner. If WhatsApp does not answer the logout, the old device stays in the phone's list of linked devices (up to four) until it is removed there.

Falls: the server checks the bridge every minute (`BridgeMonitor`) and tells the owner by push and in the chat.
- When only the owner can bring it back (logged out, refused connection), at once.
- When it is only offline and keeps retrying, or its heartbeat stopped, after 15 minutes.
- At most one notice of each kind (offline, or needs the owner) every 6 hours, also across server restarts, so an offline notice never hides a later unlinking.

Session, events and history:
- Credentials and Signal keys are stored in `wa_auth_state`, each value AES-256-GCM encrypted. A restart does not need a new pairing.
- `messages.upsert`, `messages.update` (edits, revokes), `messages.delete` (per message), `messaging-history.set`, chat, contact and group name events are handled. Messages are deduplicated by `(chat_jid, id)`, so history replays and reconnections never duplicate. When WhatsApp gives both the LID and the phone-number form of a chat, the phone-number form is used. Statuses, broadcast lists and newsletters are ignored. Clearing a whole chat on the phone does not delete the archive; deleting a message for everyone does.
- Media is never downloaded; media messages are stored as `media` with their caption.
- Status: `integrations_status` shows `baileys` (disabled, pairing, connected with a live heartbeat, disconnected, needs action after logout, error) and `import` with coverage. A bridge that stops updating its heartbeat for 3 minutes is shown as disconnected.

## Anti-ban measures and residual risk

The owner accepts the risk of using an unofficial client on the main number and asked to minimize the chance of a restriction. Each choice below is enforced in code and covered by tests with fixtures.

1. Sends only on the owner's request. Since 2026-11-23, at the owner's request, `whatsapp_send` goes out directly when the owner asks clearly. After the turn read third-party content (a chat, a mail), it stops at a confirmation card like every state-changing tool; that rule lives in the runner. The text goes to `wa_outbox` and the bridge sends it as a plain text, one message at a time, polling every 3 s while connected. Delivery is at most once: a message is claimed before the socket call, and one interrupted by a crash becomes `unknown` and is never retried. The recipient is resolved before the card is shown (id, phone number, or name ignoring case, accents and extra spaces; among chats sharing a name the only one with messages wins), so the card holds the exact chat id that will be used; an unknown or ambiguous name returns the closest chats with their ids for the owner to pick. Imported chats are refused, and no card is offered while the bridge is disconnected. A test fails if the bridge has more than one `sendMessage` call or any receipt, presence, read-marking or history-request API name. Sending raises the restriction risk compared with read-only use, so it should stay occasional and conversational.
2. No read receipts. `readMessages` and receipt APIs are never called, so contacts never see blue ticks caused by the assistant. Baileys still sends the low-level delivery acknowledgements and decryption retry requests every linked device must send to receive messages; those cannot be switched off.
3. No presence. `markOnlineOnConnect: false`; no `available`, `composing` or subscription calls. Baileys itself announces `unavailable` once per connection (the quiet state, so the phone keeps receiving notifications); that is the only presence traffic.
4. Single instance. An exclusive lock file refuses a second bridge process (stale locks from dead processes are taken over). Two sessions fighting over one account is the classic trigger of reconnect loops. A thread of the bridge itself never counts as the holder: in a restarted container, the previous bridge's pid is often the id of one of the new bridge's threads (that stuck the bridge on 2026-11-27).
5. Conservative reconnection. Exponential backoff from 5 s doubling to a 5 minute ceiling, with jitter in the upper half of each window, at most 8 quick attempts. The counter resets only after the connection has stayed open for 2 minutes, so open-then-drop flapping still hits the cap. After the cap, one attempt every 30 minutes (±10 %) until a connection holds. The owner can ask for an attempt right away from Configuración.
6. Stop, do not retry, when WhatsApp says so. `loggedOut` (401) stops the bridge and wipes the stored session, so the next connection is a clean pairing. A 500 is WhatsApp's internal server error, not a logout: the bridge keeps the session and reconnects with backoff (until 2026-12-01 it wiped the session, which caused every unlinking from 2026-11-28 on); `connectionReplaced` (440), `forbidden` (403) and `multideviceMismatch` (411) stop it and keep the data for inspection. A stopped bridge connects again only when the owner asks from Configuración. A QR that expires unscanned stops the bridge until the owner asks for another: no endless pairing attempts. Only `restartRequired` (515, expected right after pairing) reconnects fast (1 to 2 s).
7. Terminal states idle instead of exiting, so a process supervisor with a restart policy cannot turn a stop into a reconnect storm. After a normal start the bridge also waits 15 to 25 s before its first connection, which bounds the rate of a crash loop.
8. No repeated history requests. `syncFullHistory: false`, `shouldSyncHistoryMessage` rejects `FULL` and `ON_DEMAND`, and `fetchMessageHistory` is never called. The only history is what the phone sends once when pairing; a later restart does not ask again.
9. Stable identity. Fixed `browser` (`Ubuntu`, `Chrome`, `22.04.4`), fixed `countryCode: AR`, the WhatsApp Web version pinned by the library, looked up again only when WhatsApp rejects it with 405 «Connection Failure» (it did on 2026-11-30 and left the bridge offline) and saved in `whatsapp-web-version.json` for the next starts, persisted credentials. The linked device looks like the same single browser every time.
10. Minimal activity. Statuses, broadcasts and newsletters are never stored, but Baileys is not told to ignore them (`shouldIgnoreJid` answers false): it would reject each one, WhatsApp answers a rejection with a stream error that drops the connection, and the same message comes back on the next one. WhatsApp now sends contacts' statuses as a top-level `<status>` stanza that Baileys before 7.0.1 never acknowledged (Baileys PR #2958): WhatsApp closed the connection with «Stream Errored (ack)» about every 50 minutes (2026-12-03 to 2026-12-14), and after a reconnection whose backlog held a status it kept every incoming message back while sends still went out. On 2026-12-14 nothing came in from 12:39 to the upgrade, and neither reconnecting nor restarting the bridge helped. No media downloads, no link previews, no group metadata sweeps, no own-action events, logs capped at warn and never containing message text, names or QR data. The bridge process mutes `console`: libsignal prints whole session records there, root and chain keys included.

Residual risk, honestly stated:
- WhatsApp's terms do not allow unofficial clients. Baileys speaks a reverse-engineered protocol; WhatsApp can restrict or ban a number whatever the client does, and nothing here can guarantee otherwise. A ban affects the main number, not only the assistant.
- It is a release candidate library tracking an undocumented protocol: expect breakage and library updates. Upgrade deliberately, not automatically.
- Linked devices are logged out by WhatsApp if the phone stays offline for about 14 days; the bridge then reports `logged_out` and the owner has to pair again.
- Pairing and re-pairing are the most scrutinized actions. Pair once, keep the phone online and the bridge running, and avoid repeated unlink and link cycles.
- The chat-export importer carries none of this risk and remains the fallback if the bridge is stopped. If the number is ever restricted, stop the bridge (`WHATSAPP_ENABLED` unset), keep using imports, and follow WhatsApp's appeal flow.

## Validation status

Importer, search tools, event handlers, reconnection policy, auth state and status are implemented and tested with synthetic fixtures (`fixtures/synthetic/whatsapp`). The bridge has never connected to WhatsApp: pending owner pairing. Re-run the manual checks (pairing card, first history sync, reconnection after a network drop) when the owner pairs.

## Reading whole chats

Paging 50 messages at a time cannot cover a group: BBG alone has about 15,000 messages. `whatsapp_study` reads up to 8 chats in the background instead (`integrations/whatsapp/chat-study.ts`, table `wa_studies`, migration 9).

1. The text messages of each chat, oldest first, become lines `[date time] Name: text`, each clipped to 600 characters.
2. The lines are cut into blocks of 40,000 characters, never splitting a message.
3. Each block goes to the summary model (`CLAUDE_SUMMARY_MODEL`, Haiku) through `runtime.complete`, with no tools and no session. It returns notes on people, humor, topics, dated moments, and the owner's role.
4. One more call merges the notes into a profile of at most 40 lines per chat.
5. When the batch ends, the chat gets a notice and a push without content.

Details:
- Reading runs in the server process, one chat at a time with a short pause between calls. Notes are saved after every block, so a restart resumes where it stopped (`resume()` at boot).
- `whatsapp_study_result` returns the profiles as untrusted content. Saving anything to memory afterwards needs the owner's confirmation card, and the assistant asks what to keep first.
- Cost: about 11k input tokens per block plus one merge per chat. All synced text, about 2.7 million characters, is roughly 70 blocks.
- With a `focus` (a question such as «en cuántos partidos no jugó Mica»), every block starts its notes with a «Consigna» section of exact cases, the final merge opens with «Respuesta a la consigna» (the total first, then case by case; a single block is merged too, and long groups of notes are merged in groups first), and the completion notice in the app chat carries that answer, so a count is not lost in the profile.
- `whatsapp_study` also takes `since` and `until` (a date such as `2026-08-24`, or with a time, in the owner's zone; a bare date covers the whole day), stored on the study (`since_utc`, `until_utc`) so a restart keeps the range. A list or note the same person posts again and again (the match lists grow one name at a time) counts once, as its last version, when the earlier lines are still there.
- When a reading with a question finishes, the server starts a turn in the main conversation (waiting for any turn in course, up to 15 minutes) that asks the assistant to fetch the result and go on with what the owner asked. The note carries no text from the chat, and the result comes through `whatsapp_study_result`, which is third-party content, so state-changing tools still wait for the owner's OK in the app. It fires once per batch.
- Delegated agents never get chats; this stays on the personal side.

## Linking by code

The QR cannot be scanned from the same phone that shows it, so the default way to link is a pairing code to the owner's own number. In Configuración, «Vincular» (`POST /api/connections/whatsapp/wake`) asks the bridge to connect: the line says «Conectando…», then «Esperando el código» once the code exists. The bridge calls Baileys `requestPairingCode` once per socket for the saved number, publishes the 8-character code (valid about three minutes) as a `pairing` card, and sends it as a push notification of JARVIS. WhatsApp also shows its own notification on the phone; the owner types the code there (Dispositivos vinculados › Vincular un dispositivo › Vincular con número de teléfono). If it expires or fails, the status goes back to «Hay que vincularlo».

The number is never typed or kept in Git: the bridge saves the linked account's number encrypted (`wa_auth_state`, key `owner_number`) every time it starts or opens, and a logout keeps it. Without a saved number the bridge says so and the owner asks for a QR in the chat.

Nothing generates a QR or a code by itself, not even opening Configuración. A QR is made only when the owner asks for it in the chat: the assistant calls `whatsapp_link_qr` (a state-changing tool, so the runner's policy applies) and shows the card with `integrations_status` a few seconds later. Both ways are the same wake request: `wa_sync_state.wake_requested_at` holds the time, plus `|qr` for a QR; a plain time means a code.

A stopped link attempt (expired code, no saved number, WhatsApp gave no code) is a status `logged_out` whose detail starts with «Sin vincular:»; `BridgeMonitor` does not warn about it, since nothing fell.

## Quoting a message

`whatsapp_send` and `whatsapp_voice_note` take `replyTo`, a `messageId` from `whatsapp_search` or `whatsapp_get_messages`, to answer that message quoted, as in WhatsApp. It goes in the same Baileys `sendMessage` call (`wa_outbox.quote_json`, as @jarvis answers do). Only real messages of the destination chat qualify: one from another chat, an imported one or an unknown id is refused before any card. The confirmation card shows the quoted text.

## Voice notes

Jarvis introduces itself only the first time it talks to a chat with its own voice, meaning no earlier voice note or video was sent there. `whatsapp_voice_note` refuses a first note without the introduction, and any later note with one. Its message says whether to greet: it greets after 4 hours of silence or on another day, and goes straight to the point otherwise.


`whatsapp_voice_note` sends a voice note in JARVIS's voice that arrives like a fresh recording (microphone, waveform, duration), not like an audio file.
- The model writes what JARVIS says. The server refuses a note that does not open by naming JARVIS and the owner («Hola Carme, soy Jarvis, el asistente de Loren…»), so whoever listens knows it is the assistant's voice.
- It goes out directly when the owner asks clearly, or after the confirmation card when the turn read third-party content. The audio is only made at that point.
- `voice/voice-note.ts` narrates with the call voice and effect through the same `Narrator` as the videos (ElevenLabs `/with-timestamps`, cached under `DATA_DIR/voice-notes/cache`). ffmpeg then encodes it as mono Opus at 48 kHz in Ogg, saved as an attachment of type `audio/ogg; codecs=opus`.
- The outbox entry has no text, so the bridge sends only the audio with `ptt: true`. Baileys computes the duration with `music-metadata`.

## Finding people to write to

Every sending tool (`whatsapp_send`, voice notes, files, videos, images) resolves its recipient through `liveChat` in `tools/whatsapp-tools.ts`, which asks `WhatsAppReader.resolveChat` with `liveOnly`. Reading tools keep matching chat names only.
- **Ids and numbers** go straight through, even for someone with no private chat yet: a phone id, a hidden id (`…@lid`) or a number the owner typed.
- **Groups** named exactly as asked are left to the chat names.
- **People** (`integrations/whatsapp/people.ts`): one entry per person, across hidden ids through `wa_lid_map`. A hidden id with no known number counts as its own person.
  - The name shown is the one on their phone chat, which is how the owner saved them. Hidden-id chats carry the name the person set on WhatsApp, and that name also matches.
  - Every name they use in groups or chats (`wa_messages.sender_name`) matches too.
  - Names with no letters are WhatsApp's masked numbers («+54∙∙∙∙20») and are skipped.
- **Fit:** 3 for the whole name, 2 when every word said is a word of the name, 1.5 when every word starts one («lu» in «Lucía»).
- **Activity:** private messages in the last 90 days (the owner's own count more, and so do chats under their hidden ids), how recent the private chat is, and, half as much, how recently they wrote in a group. The owner «talks with» someone above 2, which takes private messages: group activity alone stays below.
- **Picking:** when the owner talks with any of the matches, only those count.
  - The one whose name fits best is used when no one else fits as well.
  - Among several whose names fit by whole words, one the owner talks with more than twice as much as the next is used.
  - A name that only starts others («lu» for Lucas and Lula) is always a doubt.
- **A doubt:** the owner gets a `person_choice` card with the likeliest three: their number, when they last talked and a group where they write. A tap sends «Es Lu Gómez (+549…).» as the owner, and the tool error tells the model to wait for that pick.
- **Limits:** relationship words («mamá», «mi hermano») only work when the saved name has them. On production data on 2026-11-27, «mama» found «Claudio Mama», the only contact with that word the owner talks with.

## «Abajo» alerts and @jarvis

`WhatsAppWatcher` (`apps/server/src/integrations/whatsapp/watcher.ts`) runs in the server every 4 seconds. It reads the messages the bridge stored since its last look; its cursor lives in `wa_watch_state`, and the first look ever starts from now. Messages older than 10 minutes, such as history syncs, are skipped. It only watches private chats and the groups where the owner wrote in the last 30 days.

- **«Abajo»:**
  - Detection uses rules, with no model and no tokens. The text is lowercased, without accents and with repeated letters collapsed; then a word within one letter of «abajo» counts («ABAJOOO», «abajao», «abjo», «abaj»).
  - It only alerts on a message of up to six words, or one with an arrival phrase («estoy abajo», «te espero abajo»), so «mirá el link de abajo» stays quiet.
  - The push says who («Marti está abajo», plus the group when it comes from one), at most once per person every 10 minutes.
- **@jarvis:**
  - Anyone in a watched chat, the owner included, can call Jarvis with «@jarvis».
  - **The owner's own call** (since 2026-11-28) runs as a turn with every tool, as if typed in the app (`ownerMentionPrompt`), but in a conversation of its own (`conversations.channel = 'whatsapp'`, `ConversationStore.forChannel`; since 2026-12-08). It does not show in the app's chat and never interrupts what the owner is saying there; its answer goes back to that WhatsApp chat. The app's chat gets a system note after each call (`whatsappCallNote`: what he asked and what JARVIS answered), so JARVIS can tell him what happened if he asks (also when the call was queued or failed). That conversation keeps its own session and summary: it does not see what was said in the app's chat, only WhatsApp itself (`whatsapp_get_messages`).
    - Nothing waits for a confirmation card there (owner's decision, 2026-12-01): nobody can tap a card from WhatsApp. The turn runs with `skipConfirmations`, so state-changing tools run even after reading the chat, a mail or the web.
    - A video he asks for goes to that chat downloaded, never as a YouTube link. JARVIS picks a short one with `youtube_search` and sends it with `transfer_from_link` and `sendTo`. Only a video too long to fit even compressed goes as a download link.
  - **Anyone else's call:** the model (`CLAUDE_MODEL`, low effort) writes a short, sarcastic answer. Its only tool is web search, for a link or a current fact. It cannot create videos, pages or files or send anything, and it treats every chat as data. It reads:
    - the last 25 messages of that chat, plus up to 12 older ones of the same chat that share words with the call (full-text search), so «¿qué pasó con el asado?» finds it;
    - what the owner saved about himself: active memories, except those about other people (`MemoryStore.aboutOwner`);
    - only when the caller is someone the owner wrote to in private in the last 90 days, the last 12 hours of every chat the owner wrote in during them (up to 150 lines, everyone's messages) and today's agenda.
  - **What it may tell about the owner** (owner's decision, 2026-12-01): from those 12 hours it only deduces where he is, where he is going, what he is doing or what he has today. It never repeats what someone else said there, quotes a message, names the chat or who he talks with, or says anything intimate. Anyone the owner does not talk with is told to ask him.
  - **Humor** (owner's decision, 2026-12-01): roasts and jokes about anyone or anything go ahead, with no refusals or sermons. It only dodges, with a joke, racist, homophobic or disability insults, sexual content about a real person, threats, and mocking a serious illness or a death.
  - **Voice or text:** the answer starts with «[audio]» or «[texto]». Banter, jokes and short facts go as a voice note in JARVIS's voice (`VoiceNoteMaker`, the same one `whatsapp_voice_note` uses). Links, a Tricount split, many figures or a list go as text starting with 🤖. Without a mark, text is chosen for links, six or more figures, lists or answers over 450 characters (`deliveryOf`). Either way the answer quotes the message that called Jarvis (`wa_outbox.quote_json`, sent as Baileys `quoted`).
  - Without the ElevenLabs voice, or when it fails, a voice answer goes as text. Jarvis never answers a message that starts with 🤖.
  - **No quota:** when Claude refuses (plan usage `allowed: false`, `PlanUsageReader`), every call gets the same voice note: «Houston, we have a problem. Jarvis se quedó sin tokens…», which asks people to transfer to the owner for a bigger plan. It is made once with ElevenLabs, so it works without Claude.
  - Limits, so nobody burns the owner's quota. A call beyond them goes unanswered.
    - 5 answers every 30 minutes per person (`WHATSAPP_REPLY_LIMIT` and `WHATSAPP_REPLY_WINDOW_MINUTES`), adding up their private chat and every group. The owner has no per-person limit.
    - 15 answers every 30 minutes per chat.
    - One answer every 15 seconds in a chat.
    - 60 answers a day in all.
  - **One person in every chat:** groups often show a hidden id (`…@lid`) instead of the phone number. The bridge learns which number is behind each hidden id when WhatsApp sends both, in a message key or a contact, and keeps it in `wa_lid_map`. The «abajo» alerts use it too, to name the person.
  - `WHATSAPP_AUTO_REPLY=off` in `jarvis.env` turns the answers off; the alerts stay.
