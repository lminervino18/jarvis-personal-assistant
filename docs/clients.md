# Clients: the daily lead hunt

Status: *implemented*, *tested with fixtures* (`apps/server/src/clients`). *Pending owner connection*: the platforms' email alerts still have to be turned on in each account.

JARVIS looks for freelance work for the owner and leaves proposals ready to send. It never writes to a client or applies on a platform: platforms forbid bots, so the owner sends every proposal from the platform.

## How it works

- **Every hour** the server reads what is new:
  - the platforms' mails in both Gmail accounts (Upwork, Workana, LinkedIn, Contra and Fiverr, by sender domain, last two days);
  - Hacker News's monthly threads (public Algolia API, no account): remote contract, freelance or part-time roles from «Who is hiring?» and requests from «Freelancer? Seeking freelancer?», posted in the last ten days. Each is the newest thread with that title and ten comments or more, whoever posted it.
- Account mails (codes, passwords, sign-ins, invoices) are marked as read and never reach the model.
- Haiku extracts each work request and scores it from 0 to 100 against the owner's profile. Every input is read only once.
- **Invitations and messages from a client** go to the chat and to the phone right away.
- **At 19:00** (the server's time zone), Sonnet writes a proposal for up to five of the best jobs scoring 60 or more. Each proposal is in the request's language, English or Spanish.
- The chat gets one message with, for each job, the link and a document card with «Copiar», plus a push notification. Jobs left out are not shown again.
- If a proposal fails, for example for lack of quota, the digest waits 30 minutes and tries again with the same jobs.

Mail and posts are third-party data: the prompts say so, and the model's output is validated with a schema. A link is kept only when it is https and points to the platform the request came from.

## The Trabajo section

An owner-only section of the app (`/trabajo`) with two views. It refreshes on its own.

- **Tablero:** the clients, in six columns: Posibles, Propuesta enviada, En reunión, En producción, Entregado and Cobrado.
  - Posibles holds the week's proposals and the clients who wrote or invited.
  - The owner moves each card with a tap. «Cobrado» asks for the amount, which adds to the month at the top, next to the next meeting.
  - «Perdido» takes a card off the board and cancels its meeting if it is still to come.
  - Proposals and messages left untouched for a week leave the board.
- **Reunión:** moving a card here can take a date. That creates a 30-minute event in JARVIS's agenda, with the owner's fixed Meet link (`meetUrl` in `/data/clients/settings.json`, outside Git) as its place and the request's link as its notes. A new date moves the same event.
- **Calendario:** JARVIS's agenda one week at a time, Monday to Sunday. Client meetings are marked and have an «Entrar» link.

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
