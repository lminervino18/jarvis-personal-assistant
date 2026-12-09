# Clients: the daily lead hunt

Status: *implemented*, *tested with fixtures* (`apps/server/src/clients`). *Pending owner connection*: the platforms' email alerts still have to be turned on in each account.

JARVIS looks for freelance work for the owner and leaves proposals ready to send. It never applies on a platform by itself. On 2026-12-08 the owner asked for that, and it was turned down:
- platforms forbid proposals sent by a program, whoever allows it;
- they suspend the account, and on Upwork the ban is tied to the verified identity;
- doing it would mean getting past their bot detection.

Instead, sending takes one tap («Copiar y abrir») plus paste and send. The same goes for answering a client who writes on a platform: JARVIS writes the reply within minutes and the owner pastes it.

Mail is different. When a request asks for applications by mail, JARVIS sends one from the owner's Gmail without review (owner's decision, 2026-12-08). [Applications by mail](#applications-by-mail) explains how.

## How it works

- The server reads what is new:
  - **every 2 minutes**, the platforms' mails in both Gmail accounts (Upwork, Workana, LinkedIn, Contra and Fiverr, by sender domain, last two days). Checking is a Gmail search and uses no model: the model only reads a mail it has not read before;
  - **every hour**, Hacker News's monthly «Freelancer? Seeking freelancer?» thread (public Algolia API, no account): requests posted in the last ten days. It is the newest thread with that title and ten comments or more, whoever posted it.
- The hunt looks for client projects only, never jobs (owner's decision, 2026-12-09), so Hacker News's «Who is hiring?» is not read.
- Account mails (codes, passwords, sign-ins, invoices) and LinkedIn job alerts are marked as read and never reach the model.
- Haiku extracts each work request and scores it from 0 to 100 against the owner's profile. It leaves out any job posting, even a remote, contract or part-time one. Every input is read only once.
- **Invitations and messages from a client** get a reply right away (owner's decision, 2026-12-09):
  - Sonnet writes it in the client's language, short like a chat. It aims to close in writing with scope, price and timeline, and never shares contact details, meeting links or payments off the platform.
  - The chat and the phone get the message with the reply as a document card. On the board the card sits in «Posibles» with «Copiar y abrir».
  - When the client writes again in the same conversation (same link), the same card takes the new message and goes back to «Posibles» with a new reply, written with the previous message in view. Cards already in a meeting or in production keep their column.
  - No reply is written, only the alert, when the mail does not carry the client's words, it looks like a scam, or the reply carries a link that is not in the profile. Scams include the one common against new sellers: a vague message that pushes to open an attached file, which leads to a fake checkout asking for the seller's card (seen on Fiverr on 2026-12-09).
  - Every alert reminds the owner not to open files or links from the client and never to enter a card or password.
  - Fiverr's mails come as HTML only and the Gmail reader drops their links, so a card without a conversation link opens the platform's inbox. Such messages are not grouped into one conversation.
- **At 10:00** (the server's time zone: 8:00 in New York, 14:00 in Madrid, so a mail lands as the client's day starts), Sonnet writes a proposal for up to five of the best jobs scoring 60 or more. Each proposal is in the request's language, English or Spanish. It aims to close in writing, with scope, the matching offer's price and a timeline. It asks for a short call only when the request is big or cannot be quoted without talking.
- The chat gets one message with, for each job, the link and a document card with «Copiar». A push notification opens the Trabajo section. Jobs left out are not shown again.
- If a proposal fails, for example for lack of quota, the digest waits 30 minutes and tries again with the same jobs.

Mail and posts are third-party data: the prompts say so, and the model's output is validated with a schema. A link is kept only when it is https and points to the platform the request came from.

## Applications by mail

When the model reads a request it also returns the address the request asks to apply at. The address is kept only when:
- it comes from a forum post (Hacker News today; never a platform mail);
- it is a valid address;
- its local part and each part of its domain except the ending are in the post itself. «jobs [at] acme [dot] io» passes; an invented address does not.

At 10:00 a request with an address gets a mail instead of a platform proposal:
- **The mail.** A subject that follows what the post asks for (for example «HN» in the subject), the same closing-in-writing approach, and a signature with the profile's portfolio and GitHub.
- **Links.** Every link in it must be one of the profile's; otherwise it is not sent and stays a proposal.
- **Sending.** It goes out from the Gmail account whose address is `applyFrom` in `/data/clients/settings.json`. The request is claimed first (`emailed_at`, status «Propuesta enviada») and then sent. If Gmail fails, the claim is given back and the digest says so. A mail goes out once.
- **Replies.** JARVIS answers them on its own; see [Answers to clients](#answers-to-clients).

All the proposals are written before any is stored. A digest that fails half way and tries again 30 minutes later loses none of them.

## Answers to clients

Since 2026-12-09 (owner's decision) JARVIS runs the mail conversation with a client who answers an application. `LeadReplies` (`lead-replies.ts`) works like this:
- **When it looks.** Every 2 minutes, while there are conversations open. A conversation is open when the request was emailed in the last 30 days, its card is «Propuesta enviada», «En reunión» or «En producción», and it was not handed to the owner. One Gmail search covers 20 addresses.
- **What it answers with.** A new mail from the client is claimed first (`handled_through`), so it is handled once. JARVIS then reads the thread and asks Sonnet for a decision: reply, stay silent (automatic answers, thanks) or hand over. The prompt gets the profile, the original request, the application and the last 8 mails.
- **How much it can do.** The owner lets it handle everything with what the profile says, personal data included. It can close the deal within the profile's prices: the card goes to «En producción» with the agreed amount. If the request is big or unclear, or the client asks to talk, it offers 2 or 3 free half-hour slots from 18 to 21 (owner's time) on the next 5 working days. Once the client picks one, it books it in the agenda with the fixed Meet and the card goes to «En reunión».
- **What the owner must do.** Signing, invoicing or a technical test are left to the owner as a task in the chat, and the conversation goes on.
- **How it sends.** The answer goes out from the `applyFrom` account in the same Gmail thread (`threadId`, `In-Reply-To`). Its links must be the profile's or the Meet link, and the slot must be one of the free ones. Otherwise it is not sent and the conversation is handed over.
- **When it hands over.** When the profile lacks the answer, the mail looks like a scam, the decision fails three times, or the conversation reaches 8 answers. The card shows «Te toca responder» and JARVIS stays out of that conversation.
- **What the owner sees.** Every answer, call, closed deal or rejection («Perdido») goes to the chat with the text sent and a push.

## The Trabajo section

An owner-only section of the app (`/trabajo`) with two views. It refreshes on its own.

- **Tablero:** the clients, in six columns: Posibles, Propuesta enviada, En reunión, En producción, Entregado and Cobrado.
  - Posibles holds the week's proposals and the clients who wrote or invited.
  - A possible client with a proposal has «Copiar y abrir». One tap copies the proposal, opens the request on its platform and moves the card to «Propuesta enviada»; the owner pastes and sends.
  - The owner moves each card with a tap. «Cobrado» asks for the amount, which adds to the month at the top, next to the next meeting.
  - «Perdido» takes a card off the board and cancels its meeting if it is still to come.
  - Proposals and messages left untouched for a week leave the board.
- **Reunión:** moving a card here can take a date. That creates a 30-minute event in JARVIS's agenda, with the owner's fixed Meet link (`meetUrl` in `/data/clients/settings.json`, outside Git) as its place and the request's link as its notes. A new date moves the same event.
- **Calendario:** JARVIS's agenda one week at a time, Monday to Sunday. Client meetings are marked and have an «Entrar» link.

In the chat, `work_list` reads the board and `work_update` changes it:
- move a client;
- replace a proposal with the version the owner asked for;
- record the amount paid;
- schedule a meeting.

`work_list` returns third-party text, so a change after reading it waits for the owner's OK, like any other state change.

Routes, all owner-only:

- `GET /api/work/board`;
- `POST /api/work/leads/:id/move`;
- `GET /api/work/calendar?from&to`, for up to two months.

## The owner's profile

The rules come from `/data/clients/profile.md`, which is outside Git because it holds personal data:

- who the owner is;
- their verified projects (the only links a proposal may use);
- what they never claim;
- their offers with prices;
- which requests suit them;
- how they write proposals.

It comes from the freelance material (verified facts, offers and proposal templates). Without the file the hunt stays off and logs it once.

## Storage

The data lives in `jarvis.db`:

- `leads`: each request, its score and its proposal;
- `lead_inputs_seen`: the inputs already read, forgotten after 30 days;
- `lead_digests`: one row per day.

Requests left out, lost, or never acted on are deleted after 90 days. Paid and delivered work stays.

## Next stages

1. A demo page for each proposal.
2. A «Pedí presupuesto» intake page and a booking page (Monday to Friday, 18 to 21, 30 minutes, the owner's fixed Meet link) that moves the client to «En reunión» on its own.
3. A won project becomes a task that agents build, and its card moves to «En producción» on its own.
4. A weekly LinkedIn post draft.
5. With the owner, in Chrome:
   - turn on each platform's alerts;
   - activate the Fiverr gig;
   - create a Reddit account and OAuth app, so Reddit can be added as a source.
