# YNK — self-hosted work OS

A complete, ClickUp-style workspace you run on your own PC: **projects, docs/wiki, chat, dashboards, whiteboards, goals, time tracking and local AI**, with realtime collaboration and no mandatory cloud service.

Everything runs through Docker Compose on one machine. Access it on your LAN, over Tailscale, or through Cloudflare Tunnel — no subscription required.

```
 Internet / LAN
      │
   Caddy :8080  ──►  /api, /ws  ──►  ynk-api (Fastify + Socket.io + Yjs + BullMQ workers)
      │                                 │
      └──►  ynk-web (Vite SPA)          ├── ynk-db      PostgreSQL 16 + pgvector + ltree + pg_trgm
                                        ├── ynk-redis   Redis 7 (queues, presence, cache)
                                        ├── ynk-minio   S3-compatible object storage
                                        ├── ollama      local LLM + embeddings
                                        ├── whisper     faster-whisper transcriptions
                                        └── coturn      TURN for WebRTC huddles (optional)
```

## What's inside

| Area | Details |
| --- | --- |
| Tasks | Hierarchical space → folder → list → task, subtasks, multiple list placements, dependencies with cycle guard, recurring tasks, custom IDs, priorities, tags, watchers, checklists |
| Views | List, Board (dnd-kit), Table (spreadsheet + bulk actions), Calendar, Gantt, Timeline, Workload, Box, Mind map, Map (Leaflet), Activity, embedded views |
| Custom fields | 44 field types across text, numeric, date, choice, structural and AI families, scoped to workspace/space/list |
| Docs & wiki | TipTap editor, nested pages, Yjs collaborative editing, page links + backlinks, versions, verified wiki badges, Markdown/HTML export |
| Chat | Channels, group and direct messages, threads, reactions, convert message → task, file attachments, huddles |
| Collaboration | Socket.io presence and live task events, Yjs document persistence, comments with assignments and annotations, activity feed, notifications |
| Planning | Goals/OKRs with targets, sprints, dashboards with widgets, reports (overview, workload, velocity, time leaderboard), timesheets + CSV export |
| Automation | Trigger → condition → action engine on a BullMQ queue, run history |
| AI (local) | YNK Brain RAG chat with citations, workspace Q&A, write/rewrite, task suggestions, agents, embeddings via pgvector, Whisper transcription |
| Security | JWT access + refresh sessions, TOTP 2FA, `ynk_` API keys (SHA-256 hashed), RBAC per workspace/space/list, share links, audit log |
| Admin | Instance stats, service health, queue metrics, backups, user and workspace administration |
| Extras | Global command palette (⌘K), task tray + timer, keyboard-first UI, dark/light themes, forms, templates, import, trash, webhooks |

## Requirements

- **Docker Desktop** (Windows/macOS) or **Docker Engine + Compose v2** (Linux)
- 8 GB RAM minimum (16 GB recommended if you run a 7–8B local model)
- Optional NVIDIA GPU for faster Ollama inference (`--profile gpu`)

## Quick start

### Linux / macOS

```bash
cp .env.example .env          # then edit secrets and your LAN hostname
./scripts/start.sh            # builds, starts the stack and applies the schema
```

### Windows (PowerShell)

```powershell
Copy-Item .env.example .env
.\scripts\start.ps1
```

Open **http://localhost:8080** (or `http://<your-lan-ip>:8080`).

The owner account is seeded on first start from `YNK_BOOTSTRAP_EMAIL` / `YNK_BOOTSTRAP_PASSWORD` in `.env` (defaults: `owner@ynk.local` / `ChangeMe123!`). Change the password immediately under Settings → Security. Interactive API docs (Swagger) are at `/api/swagger`.

### Services and ports

| Service | Container | Host port (default, set in `.env`) | Purpose |
| --- | --- | --- | --- |
| Caddy (entry point) | `ynk-caddy` | 8080 (`HTTP_PORT`) | Reverse proxy, the URL you open |
| Web (SPA) | `ynk-web` | 3000 (`WEB_HOST_PORT`) | Static build served by nginx |
| API | `ynk-api` | 54000 (`API_HOST_PORT`) | Fastify REST + GraphQL + WebSockets |
| PostgreSQL | `ynk-db` | 55432 (`POSTGRES_HOST_PORT`) | Database (pgvector, ltree, pg_trgm) |
| Redis | `ynk-redis` | 56379 (`REDIS_HOST_PORT`) | Queues, presence cache |
| MinIO | `ynk-minio` | 59000 / 59001 (`MINIO_HOST_PORT` / `MINIO_CONSOLE_HOST_PORT`) | S3 API / console |
| Ollama | `ynk-ollama` | 51434 (`OLLAMA_HOST_PORT`) | Local models |
| Whisper | `ynk-whisper` | 58000 (`WHISPER_HOST_PORT`) | Speech-to-text |
| TURN | `ynk-coturn` | 53478 (`TURN_HOST_PORT`) | WebRTC relay |

All data lives in `./data/` (`postgres`, `redis`, `minio`, `ollama`, `caddy`, `whisper-models`, `backups`). Nothing leaves the machine.

File storage is optional. Start it with `docker compose --profile storage up -d --no-deps --no-build ynk-minio`. The storage profile uses a pinned Chainguard MinIO image and limits the container to 384 MiB. Check **Developer console → Service health** after startup.

The API creates its private S3 bucket at startup. To initialize the bucket after adding MinIO to an already running stack, use the API container's configured credentials without restarting it:

```sh
docker compose exec -T ynk-api node -e "require('/app/apps/api/dist/services/storage.js').ensureBucket()"
```

## Local AI setup

Pull models once; they are stored in `./data/ollama`:

```bash
docker compose exec ynk-ollama ollama pull llama3.1:8b        # chat model
docker compose exec ynk-ollama ollama pull nomic-embed-text   # embeddings
```

Then index the workspace: **Settings → AI & models → Reindex**.

- Chat model and temperature are set through `OLLAMA_CHAT_MODEL` and `OLLAMA_TEMPERATURE`.
- Embeddings use `OLLAMA_EMBED_MODEL` and 768-dimension vectors in `ai_embeddings`.
- Whisper model size: `WHISPER_MODEL=small` (or `base`, `medium`).
- If no model is available, the UI says so instead of calling an external API.

## Access from other devices

**LAN:** set `APP_ORIGIN=http://<lan-ip>:8080` in `.env`, then open that URL on phones/laptops.

**Tailscale (recommended, no port forwarding):** install Tailscale on the host and client, then use the host's tailnet IP or MagicDNS name with port 8080. Set `APP_ORIGIN` to that URL so cookies and WebSocket origins match.

**Cloudflare Tunnel:** create a tunnel to `http://ynk-caddy:80`, add the hostname to `.env`, and set `APP_ORIGIN=https://your.domain`. Caddy serves the SPA and proxies `/api`, `/ws` and `/storage`.

## Backups

```bash
./scripts/backup.sh                 # database + MinIO objects into ./backups
./scripts/restore.sh backups/<file> # restore a dump
```

PowerShell equivalents: `backup.ps1` and `restore.ps1`. Scheduled backups can also be started from **Admin → Run backup** (recorded in `backup_jobs`). Copy `./backups` off the machine for real disaster recovery.

## Optional Web Push notifications

Run `node scripts/generate-vapid.mjs mailto:admin@example.com`, using a real operator email or HTTPS contact URL. Copy all three lines into the deployment's private `.env` file. Keep the private key on the server and keep the same key pair across deploys. If you rotate it, users must disable and re-enable Web Push on their devices.

Apply the new environment to the API with `docker compose up -d --no-deps --no-build ynk-api` after the API image with Web Push support has been published. A plain container restart does not read changes to `.env`. When running the API outside Docker, restart the API process after updating its environment.

Open **Settings → Notifications** over HTTPS or localhost, choose **Enable web push**, then use **Send test notification**. On iPhone and iPad, first add YNK to the Home Screen and open it from there. Each browser and device has its own subscription. Workspace pushes contain a generic message so task and chat content stays inside YNK.

## Development (without Docker)

The web app can run on its own and falls back to a rich in-browser demo dataset when `/api/health` is unreachable — every view, modal and interaction works, changes live in memory.

```bash
npm install
npm run dev -w apps/web      # http://localhost:3000
npm run dev -w apps/api      # http://localhost:4000 (needs Postgres + Redis)
```

Useful checks:

```bash
npm run typecheck -w apps/web
npm run typecheck -w apps/api
npm run build -w apps/web
node scripts/apply-schema.mjs     # apply SQL to a fresh database
```

Vite proxies `/api`, `/ws` and `/storage` to `http://127.0.0.1:4000`; override with `VITE_API_URL`, `VITE_WS_URL`.

## API

- REST under `/api` — OpenAPI-friendly JSON, `Authorization: Bearer <jwt>` or `Authorization: Bearer ynk_...`.
- GraphQL at `POST /api/graphql` (tasks, hierarchy, goals, docs).
- WebSockets: `/ws` (Socket.io events: `task.created`, `task.updated`, `message.created`, `doc.updated`, `notification.created`, huddle signalling) and `/ws/yjs` (Yjs document sync).
- Workspace context: `x-ynk-workspace: <id>` header for multi-workspace accounts.
- Signed share links: `/api/share/:token` for public read-only tasks/docs/boards/forms.

Every write is permission-checked server-side and recorded in `activity`, with `audit_log` for security-relevant actions.

## Repository layout

```
apps/api/            Fastify server, routes, workers, realtime, automation engine
apps/web/            React + TypeScript + Tailwind SPA (11 views, docs, chat, AI)
infra/postgres/init/ 001_schema.sql (55+ tables), 002_functions.sql (triggers, views)
services/whisper/    faster-whisper HTTP service
scripts/             start/stop/backup/restore (bash + PowerShell), schema runner
docker-compose.yml   Full local stack
Caddyfile            Reverse proxy and SPA fallback
```

## Notes and limitations

- This build targets a single-machine, self-hosted deployment. Horizontal scaling needs external Postgres/Redis and shared storage — the code paths are already stateless apart from those services.
- WebRTC huddles are real multi-peer calls: `POST /calls` creates a call session with ICE servers, then Socket.io relays `call:join`, `call:signal` (SDP offer/answer and ICE), `call:state`, `call:leave` and `call:end` through the `call:<id>` room. Media is peer-to-peer, newcomers offer to everyone already in the room, screen sharing swaps the video sender track, and recordings upload through `POST /calls/:id/recording`. Set `TURN_URL`, `TURN_USERNAME` and `TURN_PASSWORD` (or point at the bundled `ynk-coturn`) for peers behind strict NATs.
- The web preview in this environment runs the demo adapter because Docker/Postgres are unavailable; server, schema and API are validated by typecheck and SQL parsing, not by a live database.

## Company onboarding

1. Open YNK, choose **Create an account**, and register with your work email. New accounts land on **Companies**. Choose **Create company** to start a workspace as its owner, or accept an invitation from an existing company.
2. As platform administrator, open **Server admin → Company administrators**, or go directly to `/platform`. Select the buyer's company, enter the email on their registered account, and confirm **Grant company Admin**. This grants access to that company only. An existing owner keeps the owner role.
3. In a company, open **Settings → Members & roles**. Company owners and admins can invite registered accounts by email. Staff sign in and open **Companies** to accept. Use the company picker to switch between accepted companies.
4. Use the member's role menu to change their role. **Remove member** asks for confirmation and revokes company, space, and channel access. Owners are protected, and administrators cannot remove other administrators. An owner can remove an administrator. Use the assignee field in task quick add or the assignee picker in an existing task.

Registration is controlled by `YNK_ALLOW_SIGNUP` on the API service. Invitations are shown in YNK and do not send email. No SMTP setup is required for in-app invitations. Share the site address and ask staff to register or sign in with the invited address. YNK does not verify mailbox ownership during registration. Verify the identity of the buyer or staff member separately before granting company access.

### Workspace roles

| Role | Access |
| --- | --- |
| Owner | Staff tools and company management. Owner membership is protected. Owners can manage company admins. |
| Admin | Staff tools plus membership, space, custom-field, automation, API key, integration, and AI agent/settings management. Admin peers and the owner are protected from admin removal. |
| Manager | Create, assign, review, and manage tasks in permitted spaces. Use the review queue and team reports. Company settings and member management require a company Admin or Owner. |
| Staff | Use Home, LineUp, permitted work, and collaboration tools. Update the status or description of assigned or self-created tasks, comment, and attach proof. The stored workspace role is `member`. |
| Guest | Home, read-only tasks in explicitly shared spaces, scoped search, personal notifications, and personal settings. |
| Platform developer | Open `/platform` to inspect companies, check totals and service health, and grant company Admin or transfer ownership. The prior owner becomes a company Admin on transfer. |

New companies and the first server workspace start with a General space and starter list. Sample records are available in the disconnected frontend preview.

The Developer console requires the server-admin flag and matches `YNK_DEVELOPER_USER_ID` when configured. Otherwise it matches the configured `YNK_BOOTSTRAP_EMAIL`. Companies have no application-level seat, company-count, or task-creation quota. List endpoints paginate results.

In **Settings → Members & roles**, workspace administrators can assign invited and active members to Company Admin, CEO, Manager, Staff, Accountant, Guest, or a custom role. CEO, Accountant, and custom roles start with Staff-level access. Feature switches restrict access within the existing workspace and item permissions. Deleting a role requires a replacement for its members. The workspace owner retains recovery access and can delete the Company Admin role.

For existing deployments, apply `infra/postgres/migrations/20261209_workspace_roles.sql` before deploying the role-aware API. The migration preserves legacy memberships. Fresh deployments initialize the same catalog automatically.

**Teams Hub** shows Managers, CEO, Admins, and the Owner how estimated work compares with member capacity. Those roles and Accountants can export visible tasks as CSV from Everything or a list. Task managers can schedule occurrences from a task's **Recurring task template** panel. Each occurrence starts with an unchecked copy of its template's checklist. Company Admins can create task notification rules under **Settings → Automations**.

Move a task into **In Review** to put it in the team review queue. A Manager or company Admin can approve it or request changes and leave a note. Staff can complete it after approval. Company Admins can read review and membership events in **Settings → Security**.

Existing installations should apply `infra/postgres/migrations/20261208_task_review_and_manager.sql` before restarting the API with this release. The migration keeps current memberships and tasks.
