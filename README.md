# MIRRO — The Living Workspace

An AI-powered, real-time collaborative infinite whiteboard built with **Yjs**, **Hocuspocus**, **React + HTML Canvas 2D**, **Fastify**, **PostgreSQL (Drizzle ORM)**, **Redis + BullMQ**, and **Gemini AI** (with a deterministic grounded mock provider for local development and testing).

## Architecture

- `packages/shared` — Shared Zod schemas, API contracts, role/permission helpers (`OWNER`, `EDITOR`, `COMMENTER`, `VIEWER`), AI result schemas.
- `packages/board-model` — Authoritative `Y.Doc` data model (`objects`, `comments`, `metadata`), including comment threads and collaborator mention IDs, `Y.Text` editing, concurrent-edit-safe forward-compensating restore, deterministic flowchart layout, and non-destructive sticky note clustering.
- `apps/api` — Fastify REST API (`:4000`) + Hocuspocus WebSocket server (`:4001`) sharing a single PostgreSQL-backed `BoardDocManager`. Persists incremental Yjs updates, atomically compacts them into versioned snapshots, and enforces bearer-token auth and server-side RBAC on HTTP and WebSocket connections. Read routes receive isolated Y.Doc copies; mutations persist before changing the authoritative document.
- `apps/worker` — BullMQ background worker processing AI jobs (`cluster`, `diagram`, `summary`) with Zod validation and Gemini / mock providers.
- `apps/web` — React 19 + Vite + Tailwind CSS v4 + Motion + Zustand + HTML Canvas 2D infinite whiteboard with `y-indexeddb` offline persistence, live collaborator cursors, `Ctrl+K` command palette, comments, version history, and AI Studio drawers.

## Quick Start

1. **Copy environment variables** (never commit `.env`):
   ```powershell
   Copy-Item .env.example .env
   ```
   Update the placeholder values inside `.env` (database URL, random `JWT_SECRET`, `INTERNAL_SERVICE_TOKEN`, and optional `GEMINI_API_KEY`). API and worker development load this root `.env`; `CORS_ORIGINS` is a comma-separated origin allowlist.

2. **Start PostgreSQL and Redis**:
   ```powershell
   docker compose up -d --wait
   ```

3. **Install dependencies**:
   ```powershell
   pnpm install
   ```

4. **Run API, Worker, and Web**:
   ```powershell
   pnpm dev
   ```
   - Web app: http://localhost:5173
   - REST API: http://localhost:4000/api/health
   - Hocuspocus WS: ws://localhost:4001

## Evaluation API

Disabled by default (returns `404`). Set `ENABLE_EVAL_API=true` in `.env` only when automated evaluation requires these endpoints.

- `POST /api/eval/session` → returns `{ board_id, owner_token, editor_token, commenter_token, viewer_token }`
- `GET /api/boards/:board_id/objects` → requires any valid board token
- `POST /api/boards/:board_id/objects` → requires `OWNER` or `EDITOR`
- `PATCH /api/boards/:board_id/objects/:object_id` → requires `OWNER` or `EDITOR`
- `DELETE /api/boards/:board_id/objects/:object_id` → requires `OWNER` or `EDITOR`

All object endpoints expose `x`, `y`, `w`, `h` individually. Missing/invalid tokens return `401`; insufficient role returns `403`.

Comment creation requires an `Idempotency-Key` header. The web client reuses the key while retrying the same draft; reusing it for different comment content returns `409`. Mention notifications are committed to a PostgreSQL outbox with the Yjs update, then delivered idempotently by the API worker. Outbox and notification idempotency records are retained; no finite cleanup period is safe while requests or delivery retries may be replayed.

## Production frontend build

The production frontend requires absolute `VITE_API_URL=https://...` and `VITE_WS_URL=wss://...` values at build time. Localhost and insecure URLs are rejected. Set these variables in the production build environment before running `pnpm build`; the example values in `.env.example` are for local development only.

## Update receipt retention

Idempotency receipts are retained for the lifetime of a board, including after snapshot compaction deletes the corresponding update payloads. Offline clients may replay an old update after an unbounded disconnect, so a finite receipt TTL cannot guarantee deduplication. Board deletion cascades receipt cleanup. Bounded retention requires a replay-epoch or acknowledged replay-floor protocol that invalidates older client queues before receipts can be pruned.

## Tests

```powershell
# Unit & 2,000-object model benchmark
pnpm test

# Full PostgreSQL integration tests (with Postgres running)
$env:ENABLE_EVAL_API="true"; $env:RUN_INTEGRATION_TESTS="true"; pnpm test
```
