# Deploy

One small Linux VPS runs everything with Docker Compose: the server (API, WebSocket, web app), the reminders worker, Caddy (HTTPS), a backup sidecar, and optionally the WhatsApp bridge and the local voice sidecars. Nothing is deployed from this repository by automation: the owner approves the spending and runs these steps. What a first month costs is in `docs/costs.md`.

## What runs

| Service | Image | Published ports | Profile |
| --- | --- | --- | --- |
| `server` | `jarvis:<tag>` (this repo's `Dockerfile`) | none (Caddy reaches it on 8080) | always |
| `worker` | same image, `node dist/worker.js` | none | always |
| `caddy` | `caddy:2.11.7-alpine` (pinned by digest) | 80, 443 tcp, 443 udp | always |
| `backup` | `jarvis-backup:<tag>` (`infra/backup`) | none | always |
| `whatsapp-bridge` | same image, `node dist/whatsapp-bridge.js` | none | `whatsapp` |
| `piper` | `jarvis-piper:<tag>` (`infra/voice/piper`), not built by CI: `docker compose up` builds it on the server when the tag has no image yet (a small image, its layers stay cached) | none, private network without internet | always |
| `whisper` | `infra/voice/faster-whisper` | none, private network without internet | `voice` |
| `agent-runner` | `jarvis-agent-runner:<tag>` (`Dockerfile` target `agent-runner`: adds git, bubblewrap, socat) | none, own network `agents` | `agents` |

All containers: `restart: unless-stopped`, read-only root filesystem, all capabilities dropped (Caddy keeps only `NET_BIND_SERVICE`), `no-new-privileges`, CPU, memory and PID limits, JSON logs rotated at 10 MB x 5 files. The application image runs as UID 10001. The data lives in two volumes:

- `jarvis-data` (`/data`): `jarvis.db`, `memory/loren.md`, `claude/`;
- `work-data` (`/work`): `work.db`, task workspaces, the inbox of attachments and project contexts.

`agent-runner` mounts only `work-data` and reads only `/etc/jarvis/agents.env`.

## 1. Decisions and accounts (owner)

1. A server: see `docs/costs.md`. Any Debian 13 or Ubuntu 24.04 LTS machine with 2 vCPU and 2 GB or more works; 4 GB leaves room. Use a region near Buenos Aires if latency matters.
2. A domain. Point an `A` record (and `AAAA` if the server has IPv6) at the server. Caddy obtains and renews the certificate by itself; ports 80 and 443 must reach it.
3. An S3-compatible bucket for backups (Backblaze B2 or Cloudflare R2) with an application key limited to that bucket.
4. Optional: Google OAuth client (Gmail), YouTube API key, Groq and ElevenLabs keys. See `.env.example` and `docs/integrations/`.

## 2. Prepare the host

Run as root once, then work as the deploy user.

```bash
adduser --disabled-password deploy && usermod -aG sudo deploy
mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && chown -R deploy: /home/deploy/.ssh

sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
systemctl reload ssh

apt-get update && apt-get install -y ufw unattended-upgrades
ufw default deny incoming && ufw default allow outgoing
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp
ufw enable
dpkg-reconfigure -plow unattended-upgrades
```

Install Docker Engine and the Compose plugin from Docker's official apt repository (https://docs.docker.com/engine/install/), add `deploy` to the `docker` group, and install `git`. Optional: `fail2ban` for SSH.

Docker publishes container ports by editing iptables itself, bypassing `ufw` rules. That is acceptable here because only Caddy publishes ports (80 and 443); the voice and bridge services publish nothing. Do not add `ports:` to other services.

## 3. Code and secrets

```bash
sudo mkdir -p /opt/jarvis /etc/jarvis && sudo chown deploy: /opt/jarvis
git clone <repository url> /opt/jarvis && cd /opt/jarvis
sudo install -m 600 -o deploy /dev/null /etc/jarvis/jarvis.env
sudo install -m 600 -o deploy /dev/null /etc/jarvis/backup.env
install -m 600 /dev/null /opt/jarvis/.env
```

`.env.example` documents every variable and which file it belongs to. Edit the three files by hand; never commit them.

`/opt/jarvis/.env` (read by Compose for interpolation only):

```
JARVIS_DOMAIN=jarvis.example.com
ACME_EMAIL=owner@example.com
BACKUP_RETENTION_DAYS=30
JARVIS_SECRETS_DIR=/home/deploy/jarvis-secrets
```

`JARVIS_SECRETS_DIR` is the folder the worker mounts read-only at `/run/secrets` (default `/etc/jarvis/secrets`). It holds only the APNs key, `apns.p8`. Keep it inside `deploy`'s home (`700`), the folder `711` and the file `444`: the worker's user must cross the folder and read the file through the mount, and nobody else on the host can reach the home.

`/etc/jarvis/jarvis.env` (server, worker, bridge). Generate the values on your own computer, not on the server:

```
PUBLIC_ORIGIN=https://jarvis.example.com
OWNER_PASSWORD_HASH='<output of: pnpm --filter @jarvis/server hash-password>'
CLAUDE_CODE_OAUTH_TOKEN=<output of: claude setup-token>
TOKEN_ENCRYPTION_KEY=<output of: openssl rand -base64 32>
VAPID_PUBLIC_KEY=...        # pnpm --filter @jarvis/server vapid:generate
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:owner@example.com
APNS_KEY_ID=...             # the iPhone app's notifications; see docs/iphone/signing.md
APNS_TEAM_ID=...
APNS_KEY_FILE=/run/secrets/apns.p8
AZURE_DEVOPS_ORG=...       # optional, builds the iPhone app on Azure Pipelines; see docs/iphone/azure-pipelines.md
AZURE_DEVOPS_PROJECT=...
AZURE_DEVOPS_PAT=...        # scope Build (Read & execute) only
AZURE_DEVOPS_BUILD_PIPELINE=...
AZURE_DEVOPS_SIGN_PIPELINE=...
```

Rules that matter:

- Claude on the server uses the owner's subscription: run `claude setup-token` on your own machine (browser sign-in) and paste the printed token as `CLAUDE_CODE_OAUTH_TOKEN`. Do not use `--bare` (it ignores that variable), do not copy credential files or cookies, and never set `ANTHROPIC_API_KEY` (the runtime also strips it). `CLAUDE_CONFIG_DIR=/data/claude` is set by the image.
- Wrap `OWNER_PASSWORD_HASH` in single quotes: it contains `$`.
- Keep a copy of `TOKEN_ENCRYPTION_KEY` and of the restic password in your password manager, outside the server and outside the backups. Without the key the stored Google and WhatsApp credentials are unreadable after a restore (you reconnect the accounts); without the restic password the backups cannot be opened at all.
- Delete variables you do not set instead of leaving them empty: an empty `PORT=` is read as an empty string.
- `VAPID_*` are all or none; the subject is `mailto:` or `https://`.
- `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_KEY_FILE` are all or none, and only the worker reads them. The `.p8` file is mounted read-only into the worker, never copied into the data volume or the repository. `APNS_BUNDLE_ID` defaults to the app's identifier.

`/etc/jarvis/backup.env` (backup sidecar only):

```
RESTIC_REPOSITORY=s3:https://s3.us-west-004.backblazeb2.com/<bucket>/jarvis
RESTIC_PASSWORD=<long random string>
AWS_ACCESS_KEY_ID=<application key id>
AWS_SECRET_ACCESS_KEY=<application key>
AWS_DEFAULT_REGION=us-west-004
BACKUP_TIME=03:30
# BACKUP_PING_URL=https://hc-ping.com/<uuid>   optional dead-man's switch
```

For Cloudflare R2 use `RESTIC_REPOSITORY=s3:https://<account id>.r2.cloudflarestorage.com/<bucket>/jarvis` and `AWS_DEFAULT_REGION=auto`. The first backup initializes the repository. `BACKUP_TIME` is local time (America/Argentina/Buenos_Aires).

## 4. First deploy

```bash
cd /opt/jarvis
infra/scripts/deploy.sh "$(git rev-parse --short HEAD)"
```

The script pulls the images CI built and checked for that commit (`ghcr.io/<owner>/<name>:<commit>`, see "Images from CI" below) and names them `jarvis:<tag>`, `jarvis-backup:<tag>` and so on. When they are missing (CI still running, or the host not logged in to the registry) it builds them on the server instead. Before switching it waits while any Construir session is in the middle of a turn (`build_sessions` in `work.db`; the single `build_state` row before work migration 011), because the switch restarts the agent runner; after `JARVIS_BUILD_WAIT_MINUTES` (30 by default, under the publisher's 45-minute deploy limit) it goes ahead and Construir resumes the turn on restart. It then waits while JARVIS is still answering in the chat (a turn in `jarvis.db` with no end, started after the running server), because a chat turn cut by the restart is never answered; after `JARVIS_CHAT_WAIT_SECONDS` (300 by default) it goes ahead. It records the tag and the previous one in `/opt/jarvis/.env`, and runs `docker compose up -d --wait`. When a previous deployment exists it first runs a backup (`backup.sh`) and refuses to continue if that fails. Optional profiles:

```bash
echo 'COMPOSE_PROFILES=voice' >> .env        # local Piper and faster-whisper (needs 4 vCPU / 8 GB)
echo 'COMPOSE_PROFILES=whatsapp' >> .env    # comma-separate to enable both
```

Local voice also needs `STT_PROVIDER=faster-whisper`, `FASTER_WHISPER_URL=http://whisper:8000/v1`, `TTS_PROVIDER=piper`, `PIPER_URL=http://piper:5000` in `jarvis.env`. The WhatsApp bridge is a single container sharing `/data` with the server and holds a lock file there; never scale it. It stays idle unless `WHATSAPP_ENABLED=true`.

### Images from CI

Since 2026-12-11 (owner's decision) nothing heavy runs on the server. Every push to `main` or to a `publish/` branch runs the `ci` workflow, and once lint, typecheck, tests and the image checks pass, its `images` job builds the five images (`jarvis`, `jarvis-video`, `jarvis-agent-runner`, `jarvis-warp`, `jarvis-backup`) and pushes them to GitHub's registry tagged with the commit. Layers are cached in the registry (`jarvis-cache`), so a deploy downloads only what changed. The same job keeps the newest 20 versions of each image and removes the rest (`infra/scripts/prune-registry.sh`). GitHub does not charge for its container registry today and promises a month's notice before it does.

CI retries a failed image build and push up to twice (after 10s and 20s) before stopping the release.

The packages are public, like the repository, so the server pulls them with no login (owner's decision, 2026-12-11). They hold nothing secret: the code is the repository's and the bundled tools (Claude Code, Antigravity, Codex, yt-dlp) are their vendors' public downloads. To make them private, change each package's visibility on GitHub and log the host in once, as `deploy`, with a classic token that has only `read:packages`: `docker login ghcr.io --username <owner> --password-stdin`.

## 5. Check it works

```bash
docker compose ps                                        # server and backup "healthy", others "Up"
curl -fsS https://jarvis.example.com/healthz             # {"ok":true}
docker compose logs --tail=20 worker                     # "worker started"
docker compose exec backup restic snapshots              # one snapshot after the first backup
```

Then open `https://<domain>` in the phone browser, sign in, and install the PWA. Connecting accounts and the rest of the routine tasks are in `docs/runbook.md`.

## 6. Updates and rollback

```bash
cd /opt/jarvis && git pull --ff-only
infra/scripts/deploy.sh "$(git rev-parse --short HEAD)"      # snapshot, pull, start (after CI is green)
infra/scripts/deploy.sh rollback                             # previous tag
```

After a successful deploy, `deploy.sh` keeps only the running tag and the previous one of the `jarvis*` images. It drops the build cache when the images came from CI and trims it to 10 GB when it had to build them, so repeated deploys do not fill the disk.

The WhatsApp bridge is left running when its bundle (`dist/whatsapp-bridge.js`) and its Baileys version are the same in the new image. Every restart is a new login for WhatsApp, and dozens in a day made it drop the session (2026-11-30). Its image is kept while it runs.

The server also hosts the workspace, a separate installation in `/opt/workspace` with its own containers, data and network. Its code is the private repository `lminervino18/lorenzo-juan`, whose CI deploys it through `/opt/workspace/ci-deploy.sh`. It shares this Caddy: when `/opt/workspace/attach-caddy.sh` exists, `deploy.sh` (deploy and rollback) starts every other service first and lets that script start Caddy with one more site. When nothing of Caddy changed it is not recreated. If the script fails, Caddy starts with the sites of JARVIS alone and the deploy goes on with a warning. A `docker compose up -d` by hand drops the workspace's site: run the script after it.

Database migrations only move forward. Rolling back the image does not undo a migration; if the new version migrated the database and the old one cannot read it, restore the pre-deploy snapshot as described in `docs/runbook.md`.

## 7. Verifying the toolchain without a server

Everything above except the server itself is tested on a developer machine and in CI:

```bash
docker build --target runtime -t jarvis:local .
infra/scripts/restore-test.sh      # synthetic database, local restic repository
```

`restore-test.sh` seeds a synthetic database while the server runs, backs it up twice, wipes the volume, restores, compares row counts of every table, and boots the server on the restored database.

## Delegated work (profile `agents`)

See [agents.md](agents.md) for the design and [claude-runtime.md](claude-runtime.md#chosen-mode-owner-decision-2026-11-21) for how agents use the plan.

1. **Account.** Agents run on the owner's subscription. In claude.ai, keep extra usage disabled and turn off model training in the privacy settings before any company material goes in.
2. **Agent token.** Run `claude setup-token` on your own machine a second time, so agents get a token separate from the chat's. Then run `install -m 600 infra/agents/agents.env.example /etc/jarvis/agents.env` and set `AGENT_CLAUDE_CODE_OAUTH_TOKEN`. Do not copy anything from `jarvis.env` into it.
3. **Projects.** One folder per company system, created when access exists. The `projects/` tree lives in the work area (`/srv/jarvis/work` with the host runner).
   - `projects/<slug>/CONTEXT.md` is mandatory: what the system is, conventions, and how to test.
   - `projects/<slug>/repo/` is optional: a git clone, or plain files.
4. **Start, as a host service** (the setup validated on Debian 13; see "Bash sandbox on the target host" in `agents.md`). Once, as root, with the server and worker stopped so `work.db` can move:
   ```bash
   JARVIS_TAG=<tag> docker compose --profile agents build agent-runner
   docker compose stop server worker backup
   install -m 755 infra/agents/install-host-runner.sh /usr/local/sbin/jarvis-agent-runner-install
   echo "deploy ALL=(root) NOPASSWD: /usr/local/sbin/jarvis-agent-runner-install" > /etc/sudoers.d/jarvis-agent-runner && chmod 440 /etc/sudoers.d/jarvis-agent-runner
   /usr/local/sbin/jarvis-agent-runner-install <tag>
   echo "COMPOSE_FILE=docker-compose.yml:infra/agents/compose.host-runner.yml" >> /opt/jarvis/.env
   docker compose up -d --wait
   ```
   - The installer copies the old `work-data` volume to `/srv/jarvis/work` the first time.
   - From then on, `deploy.sh` brings the runner image with the others (pulled from CI, or built when missing) and reinstalls the service with each tag, including on rollback.
   - With Bash enabled and the sandbox required, the runner refuses to start when bubblewrap cannot work; `journalctl -u jarvis-agent-runner` shows why.
   - The Docker variant (`COMPOSE_PROFILES=agents`) is still available for hosts where the container sandbox works; `AGENT_BASH=false` is the last resort.
5. **Check.** In the chat, ask "¿están andando los agentes?"; `integrations_status` reports the runner's heartbeat. Then run the controlled task from a development checkout (`pnpm --filter @jarvis/server demo:tasks --claude`) to see the full path with real models.

