# MIRRO — The Living Workspace

MIRRO is a collaborative infinite whiteboard for teams to arrange ideas, discuss board objects, and use AI-assisted workflows. The browser's Yjs document is synchronized over Hocuspocus; API and Sync persist Yjs updates to PostgreSQL before broadcasting their changes. PostgreSQL is the source of truth.

**Live frontend:** [https://mirro-web-66v7.onrender.com](https://mirro-web-66v7.onrender.com)

## Features and verification status

| Area | Implementation | Automated coverage in this repository | Verification status |
|---|---|---|---|
| Canvas | Sticky notes, rectangles, ellipses, text, connectors, and frames; select, move, resize, zoom, and pan. | `tests/board-model.test.ts`, `apps/web/src/canvas/renderer.test.tsx`, `tests/eval-api.test.ts` | Implemented. The full suite was not run for this documentation change. |
| Collaboration | Hocuspocus/Yjs sync, collaborative text, presence, browser IndexedDB cache, reconnect, and per-client undo/redo. | `apps/web/src/collaboration/hocuspocus.persistence.test.tsx` includes a 10-client convergence test and a write-rejection/recovery test. | Implemented. Two-browser and offline reconnect behavior were reported manually in earlier development verification; not repeated here. No production verification. |
| Persistence and history | PostgreSQL incremental updates, idempotency receipts, snapshots, compaction, recovery, and owner-authorized restore. | `tests/eval-api.test.ts` contains PostgreSQL integration cases for persistence, restart, compaction, restore, and concurrent edits. | Implemented. A focused 2,000-object API benchmark is recorded below; no production verification. |
| Roles, comments, and notifications | Board-scoped owner/editor/commenter/viewer permissions, Yjs comment threads and mentions, durable notification outbox, authenticated notification retrieval/read status. | `tests/eval-api.test.ts` covers roles, invalid references, mentions, outbox retry, and notification access. | Implemented. Automated test cases are present; the full integration suite was not run here. |
| AI | Gemini-powered clustering, diagram generation, and board summaries in the hosted deployment; deterministic mock provider remains the local default. Board edits are applied through Yjs and have undo support. | `tests/ai-mock.test.ts`, `tests/ai-worker.test.ts`, `tests/ai-undo.test.ts`, and AI cases in `tests/eval-api.test.ts`. | Implemented. The live frontend was checked; production AI job execution was not independently smoke-tested for this submission. |
| Deployment | Render frontend, separate Fastify API and Hocuspocus Sync services, Neon PostgreSQL, Upstash Redis, and an AI worker launched alongside the API. | `tests/production-security.test.ts` covers production secret, CORS, environment loading, and frontend URL validation. | The supplied live frontend returned its application shell. API, Sync, AI, persistence, and production load behavior were not independently verified here. |

These are implementation and test-coverage statements, not a claim that every listed test currently passes. Previously recorded benchmark measurements are reported under [Tests and benchmarks](#tests-and-benchmarks).

## Technology stack

- **Web:** React 19, TypeScript, Vite, Tailwind CSS v4, Motion, Zustand, Lucide React, HTML Canvas 2D.
- **Realtime and local editing:** Yjs, Hocuspocus 2.15.x, `y-indexeddb`.
- **API:** Node.js, Fastify 5, Zod, Drizzle ORM and `pg`.
- **Persistence and queue:** Neon PostgreSQL and Upstash Redis in the hosted deployment; local Compose uses PostgreSQL 16 and Redis 7; BullMQ 5.
- **AI:** Google Gemini for hosted clustering, diagram generation, and summaries; deterministic mock provider for local development by default.
- **Workspace and tests:** pnpm workspaces, TypeScript, Vitest.

The root manifest specifies pnpm `12.30.1`. The repository does not pin a Node.js version.

## Architecture overview

In the hosted deployment, Render serves the frontend and runs separate Fastify API and Hocuspocus Sync services. The API service launches the BullMQ AI worker as a child process. API and Sync maintain separate Yjs document caches, persist to Neon PostgreSQL, and use Upstash Redis for bidirectional update notices; PostgreSQL remains authoritative. The browser keeps a local Y.Doc for immediate interaction and offline caching.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the system diagram, data model, persistence and recovery flow, authorization, AI lifecycle, performance evidence, and limitations.

## Prerequisites

- Node.js (the project does not declare a minimum version).
- pnpm `12.30.1`.
- Docker Compose, or separately managed PostgreSQL and Redis instances.
- PostgreSQL and Redis reachable at the URLs in `.env`.
- Optional: a Gemini API key only if using the Gemini provider.

## Local installation and startup

Commands below use PowerShell:

```powershell
Copy-Item .env.example .env
```

Edit `.env`. For the included Compose defaults, set `DATABASE_URL` to:

```text
postgresql://mirro:mirro_local_only@localhost:5432/mirro
```

That password is for local development only. Replace the `JWT_SECRET` and `INTERNAL_SERVICE_TOKEN` placeholders with strong random values even for local use. Keep the `.env.example` placeholders; never put real credentials in it.

Then install dependencies, start PostgreSQL and Redis, and run all three development processes:

```powershell
pnpm install
docker compose up -d --wait
pnpm dev
```

The root `dev` script starts the API, worker, and web app in parallel. The web app is served at `http://localhost:5173`, the REST API at `http://localhost:4000`, and Hocuspocus at `ws://localhost:4001`. The API creates/updates its database schema on startup.

The equivalent individual development scripts are:

```powershell
pnpm dev:api
pnpm dev:worker
pnpm dev:web
```

Run these in separate terminals if starting services individually. `pnpm infra:up` and `pnpm infra:down` are also defined for Compose infrastructure.

## Environment configuration

The API and worker load the repository-root `.env` using dotenv. Vite also reads the root environment file. Environment variables already supplied by the process take precedence over `.env`.

| Variable | Purpose |
|---|---|
| `MIRRO_SERVICE_ROLE`, `PORT` | `api` runs Fastify, `sync` runs Hocuspocus, and an unset role runs both for local development. Render's `PORT` supplies the selected service's listen port. |
| `API_PORT`, `HOCUSPOCUS_PORT` | Local REST and Hocuspocus listen ports. |
| `WEB_URL`, `CORS_ORIGINS` | Web origin and comma-separated exact CORS origin allowlist. |
| `API_URL` | API URL used by the worker to report job status. |
| `DATABASE_URL`, `REDIS_URL` | PostgreSQL and Redis connections. |
| `NODE_ENV` | In production, the API requires strong `JWT_SECRET` and `INTERNAL_SERVICE_TOKEN`; the worker requires the internal token. |
| `JWT_SECRET`, `INTERNAL_SERVICE_TOKEN` | API signing and API/worker authentication secrets. Production rejects missing, short, placeholder, or known development values. |
| `ENABLE_EVAL_API` | Evaluation session endpoint opt-in; disabled by default. |
| `AI_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_MODEL` | `mock` or `gemini` provider selection and Gemini configuration. |
| `VITE_API_URL`, `VITE_WS_URL` | Frontend API and WebSocket base URLs. Production builds require non-localhost HTTPS and WSS URLs respectively. |

The complete example and local defaults are in [.env.example](./.env.example). Do not expose server secrets through `VITE_*` variables. Do not use the Compose or Drizzle local fallback password in a deployed environment.

## Evaluation API

Set `ENABLE_EVAL_API=true` in the API environment to enable `POST /api/eval/session`. Without explicit opt-in that route returns `404`. The evaluation session endpoint creates a new board and returns fresh, board-scoped role tokens; it does not use permanent test credentials.

### Create a session

```http
POST /api/eval/session
```

No request body or authentication header is required. A successful response is `201 Created` with this exact shape:

```json
{
  "board_id": "generated-board-id",
  "owner_token": "generated-owner-token",
  "editor_token": "generated-editor-token",
  "commenter_token": "generated-commenter-token",
  "viewer_token": "generated-viewer-token"
}
```

The values above describe the response format only; they are not usable credentials. Create a fresh session and use its returned values. Send a role token as `Authorization: Bearer <token>`. Tokens are scoped to the board created by that session.

### Board object endpoints

All paths below use the returned `board_id`. Valid object types are `sticky`, `rect`, `ellipse`, `text`, `connector`, and `frame`.

| Method and path | Authorization | Request | Successful response |
|---|---|---|---|
| `GET /api/boards/:board_id/objects` | Any role token for this board | No body | `200 { "objects": [...] }` |
| `POST /api/boards/:board_id/objects` | Owner or editor | JSON object, e.g. `{"type":"sticky","x":100,"y":200,"w":220,"h":160,"text":"Eval sticky"}` | `201 { "id": "...", "object": { ... } }` |
| `PATCH /api/boards/:board_id/objects/:object_id` | Owner or editor | JSON object containing fields to update, e.g. `{"x":350,"text":"Updated"}` | `200 { "id": "...", "object": { ... } }` |
| `DELETE /api/boards/:board_id/objects/:object_id` | Owner or editor | No body | `200 { "deleted": true, "id": "..." }` |

Missing or invalid bearer tokens return `401`; an insufficient role or a token scoped to another board returns `403`. Object fields include coordinates and dimensions as individual `x`, `y`, `w`, and `h` values.

Example PowerShell usage with dynamically obtained credentials:

```powershell
$api = "http://localhost:4000"
$session = Invoke-RestMethod -Method Post -Uri "$api/api/eval/session"
$ownerHeaders = @{ Authorization = "Bearer $($session.owner_token)" }
$editorHeaders = @{ Authorization = "Bearer $($session.editor_token)" }
$viewerHeaders = @{ Authorization = "Bearer $($session.viewer_token)" }

$created = Invoke-RestMethod -Method Post `
  -Uri "$api/api/boards/$($session.board_id)/objects" `
  -Headers $ownerHeaders `
  -ContentType "application/json" `
  -Body '{"type":"sticky","x":100,"y":200,"w":220,"h":160,"text":"Eval sticky"}'

Invoke-RestMethod -Method Get `
  -Uri "$api/api/boards/$($session.board_id)/objects" `
  -Headers $viewerHeaders

Invoke-RestMethod -Method Patch `
  -Uri "$api/api/boards/$($session.board_id)/objects/$($created.id)" `
  -Headers $editorHeaders `
  -ContentType "application/json" `
  -Body '{"x":350,"text":"Updated by editor"}'
```

`OWNER` can manage the board; `EDITOR` can create and edit objects; `COMMENTER` can create comments but cannot mutate objects; `VIEWER` can read but cannot mutate or comment. The same role checks are enforced by the API and WebSocket server.

## Tests and benchmarks

Root package scripts:

```powershell
pnpm typecheck
pnpm test
```

PostgreSQL integration cases are skipped unless enabled. With PostgreSQL and Redis available:

```powershell
$env:ENABLE_EVAL_API = "true"
$env:RUN_INTEGRATION_TESTS = "true"
pnpm test
```

`pnpm build` builds the workspace packages, API, worker, and web application. Because it is a production Vite build, set real deployment URLs first:

```powershell
$env:VITE_API_URL = "<HTTPS API URL>"
$env:VITE_WS_URL = "<WSS realtime URL>"
pnpm build
```

Replace those placeholders; production builds reject missing, insecure, or localhost frontend URLs.

Previously recorded focused benchmarks run locally:

- `tests/board-model.test.ts` — `handles 2,000 board objects efficiently`: **85.2 ms** to create and serialize 2,000 in-memory objects; list/read portion **30.1 ms**.
- `tests/eval-api.test.ts` — `recovers and serializes a 2,000-object board in under two seconds`: **157.7 ms** for PostgreSQL snapshot recovery plus API board serialization, with exactly 2,000 objects asserted.

These are single local test measurements, not browser TTI, production latency, or repeated-run statistics. No browser performance measurement or production test was performed for this documentation change.

## AI usage disclosure

MIRRO was developed with AI assistance; it is not represented as exclusively manually authored. The hosted AI worker uses Google Gemini for AI Cluster, AI Diagram Generation, and AI Board Summary. In local development `AI_PROVIDER` defaults to the deterministic `mock` provider. When using Gemini, the worker sends only the selected notes, diagram prompt, or board content required by the operation to Google's Gemini API. AI output is schema-validated before use. Clustering and diagrams are applied as Yjs document changes; summaries do not mutate canvas objects.

## Deployment status and limitations

The hosted topology is a Render frontend, separate Render Fastify API and Hocuspocus Sync services, Neon PostgreSQL, and Upstash Redis. The API process starts the AI worker alongside Fastify. The live frontend is [https://mirro-web-66v7.onrender.com](https://mirro-web-66v7.onrender.com); it returned the application shell when checked for this submission. The API, Sync, Gemini job execution, database recovery, and production load were not independently smoke-tested here. Deployment settings are platform-managed; this repository has no checked-in Render manifest or application Dockerfile. `docker-compose.yml` starts local PostgreSQL and Redis only. Backups, monitoring, and deployment orchestration remain platform responsibilities.

For the split Render deployment, set `MIRRO_SERVICE_ROLE=api` on the Fastify service and `MIRRO_SERVICE_ROLE=sync` on the Hocuspocus service; both use the platform-provided `PORT`. Build the workspace before starting them. The API role launches the BullMQ worker alongside Fastify. Local `pnpm dev` continues to run the worker as its own process and leaves the service role unset so the API process also starts Hocuspocus.

Other known limitations:

- Schema setup runs through API startup DDL and `pnpm db:push`; there is no checked-in versioned Drizzle migration history.
- The 2,000-object measurements above are local model/API tests, not browser rendering or interaction performance.
- The realtime integration test exercises 10 simultaneous editor clients; this is not a production capacity guarantee.
- Update idempotency receipts are retained for the lifetime of a board to support old offline replays; storage grows until the board is deleted.
- `/api/health` reports PostgreSQL status; it is not a complete Redis/worker readiness or production monitoring check.
- Redis Pub/Sub notices are transient; PostgreSQL reconciliation on document load and the two-second sweep of loaded boards recover missed notices. The sweep adds database reads in proportion to active documents.

### AI Usage and Limitations

MIRRO integrates Google Gemini for AI-powered idea clustering, diagram generation, and board summaries.

The project currently uses the Gemini API free tier, which has usage and rate limits. If the quota is exceeded, AI features may become temporarily unavailable until the quota resets. The application displays an appropriate message in this situation.

Core whiteboard functionality, including drawing, collaboration, and board persistence, is designed to work independently of AI availability.
