<p align="center">
  <img src="assets/brand/banner.svg" alt="J.A.R.V.IS — a private, voice-first personal assistant powered by Claude" width="100%">
</p>

# J.A.R.V.IS

A personal assistant for one person, powered by Claude. You talk to it by text or voice from the web app, the iPhone app, or by writing «@jarvis» in any WhatsApp chat. It answers, remembers what you tell it and gets things done: a reminder, a message, a video, a web page, even a change to its own code.

<p align="center">
  <img src="assets/screenshots/home-desktop.png" alt="Home screen on a computer, with the sections sidebar" width="100%">
</p>
<p align="center">
  <img src="assets/screenshots/home-phone.png" alt="Home screen on a phone" width="36%">
  &nbsp;&nbsp;
  <img src="assets/screenshots/chat-phone.png" alt="A conversation on a phone with a chart and a table" width="36%">
</p>
<p align="center"><sub>Demo mode, with fictitious data.</sub></p>

## What it can do

**Talk**
- Chat, dictation and full voice calls in a robotic JARVIS voice. You can interrupt it mid-sentence.
- Remembers what you tell it, and forgets it when you ask.
- Searches the web with sources, draws charts and tables, and plays YouTube in the chat.

**iPhone app**
- A native app, installed privately through TestFlight, that wraps the web app and adds what a web page cannot do.
- Voice calls that keep going with the screen locked and show in the Dynamic Island, started from a widget, Control Center, the Lock Screen, the Action button or Siri.
- Notifications you can answer from the Lock Screen, sharing from any app, a paper scanner, a contact picker and an optional Face ID lock.
- Real alarms and timers, reminders when you get to a place, and your location read once when a request needs it, never tracked.
- Live Activities while long work runs: Construir, tasks, videos and apps.
- Several of these are still being checked on a real iPhone; [docs/iphone/roadmap.md](docs/iphone/roadmap.md) keeps the state of each.

**Agenda**
- Events, reminders and agreements («quedamos el viernes a las 20»).
- Reminders arrive as notifications even when Claude is down.

**Mail and WhatsApp**
- Reads and sends mail from two Gmail accounts.
- Reads WhatsApp history; sends messages, files and voice notes in its own voice. It can also study whole group chats.
- «@jarvis» works in any chat. With you it uses every tool; with your friends it answers with sarcasm.
- Tells you when someone writes «abajo».

**Files**
- Transferencias moves photos, videos and any file between phone and computer in original quality, for 24 hours.
- Downloads videos and songs from YouTube, X and Instagram, cuts just the part you want («solo el gol») and converts them.
- Searches, uploads and shares on Google Drive, and makes PDFs.
- Reads what you attach: photos, PDFs, audio, video, Excel and Word.

**Create**
- Images, and AI videos from a prompt or your photos.
- Narrated videos with its voice, and edited videos made from your own footage.
- Web pages (invitations, surveys) and whole web apps, each behind its own link. Publicaciones lists them, and they go away after a week unless you pin them.
- Tricount-style expense splits.

**Work for you**
- Delegated tasks: background agents plan, do and review work in your repositories.
- Construir: you change JARVIS itself from the chat. A reviewer agent checks the change, and it publishes itself. It also watches the server and can restart services or roll back.
- Clients: finds freelance project requests that fit your profile, applies by mail and answers the clients, and hands you the conversation when it needs you.

**Choose the engine**
- Claude, OpenAI (Codex) and Antigravity. Configuración sets which one goes first for talking and for creating, and another takes over when one runs out.

## How it runs

- One server runs everything: the assistant (Fastify and SQLite), a worker for reminders, notifications and maintenance, and a container for the agents. CI builds the images, and the server only pulls them.
- The clients are thin: the web app (a PWA), the iPhone app, WhatsApp and, later, a small voice terminal.
- Every night it backs up, encrypted and off-site, and cleans what expired.
- Start with [docs/architecture.md](docs/architecture.md); deploys are in [docs/deploy.md](docs/deploy.md) and the iPhone app in [docs/iphone/](docs/iphone/README.md).

<sub>Personal project, MIT licensed, built with Claude through the Agent SDK. Not affiliated with Marvel or Anthropic. Technical docs are in [docs/](docs/).</sub>
