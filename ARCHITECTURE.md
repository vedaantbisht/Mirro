# MIRRO Architecture

This document describes the implementation currently in the repository. It does not claim production deployment or production verification.

## System diagram

```mermaid
flowchart LR
  subgraph Browser["Browser"]
    UI["React + Canvas UI"]
    YDOC["Yjs Y.Doc"]
    IDB["y-indexeddb local cache"]
    HP["Hocuspocus Provider"]
    UI <--> YDOC
    YDOC <--> IDB
    YDOC <--> HP
  end

  subgraph API["MIRRO API process"]
    REST["Fastify REST API"]
    HPS["Hocuspocus server"]
    DM["BoardDocManager\nper-board persistence gate"]
    REST <--> DM
    HPS <--> DM
  end

  PG[("PostgreSQL\nboard metadata, updates,\nreceipts, snapshots,\ncomments' Yjs state,\nnotifications, AI jobs")]
  REDIS[("Redis\nBullMQ queue")]
  WORKER["AI worker\nmock or Gemini provider"]
  GEMINI["Google Gemini API\noptional"]

  HP <-->|"authenticated Yjs sync\nWebSocket"| HPS
  DM <-->|"transactions, replay,\nsnapshot/compaction"| PG
  REST -->|"enqueue AI job"| REDIS
  REDIS -->|"mirro-ai queue"| WORKER
  WORKER -->|"authenticated status/result PATCH"| REST
  WORKER -->|"only when Gemini configured"| GEMINI
```

The API process hosts both Fastify and Hocuspocus. The worker is a separate process. The web client uses REST for board metadata and commands, and Hocuspocus for collaborative document sync.

## Data model

### Relational records

`apps/api/src/database/schema.ts` defines the Drizzle schema. At a high level:

- `users` own `workspaces`; `workspace_members` links users to workspaces.
- `boards` belong to a workspace and have an owner. `board_members` records board-level roles.
- `board_access_tokens` stores a hash, role, and board scope for share/evaluation tokens; raw opaque tokens are returned only at creation.
- `board_updates` stores ordered base64-encoded Yjs updates and stable operation IDs. `board_update_receipts` records operation-to-update identity for idempotent retry after compaction.
- `board_snapshots` stores full Yjs state, update watermark, label, author, timestamp, and object count.
- `ai_jobs` stores queue status, input, result/error, and whether a result was applied.
- `notifications` stores authenticated user's mention notifications and read timestamps. `notification_outbox` records durable pending delivery with an idempotency key.
- `activity_logs` records board activity summaries.

Foreign-key cascades tie board-scoped records to boards; deleting a board removes its persisted updates, receipts, snapshots, jobs, notifications, and outbox rows.

### Yjs document

Board objects and comments are not stored as separate relational object/comment tables. `packages/board-model` uses one Y.Doc per board with top-level `Y.Map`s named `objects`, `comments`, and `metadata`. Object text uses `Y.Text`; comments include object/thread references, mention user IDs, author data, and resolved state. Relational snapshots and incremental updates serialize this same Y.Doc.

## Realtime synchronization and conflicts

1. `useBoardSync` creates the browser Y.Doc, attaches IndexedDB persistence, and connects a Hocuspocus provider using the board ID and bearer token.
2. The API authenticates a WebSocket connection and resolves its board-scoped role. Only `OWNER` and `EDITOR` connections are writable; other roles are read-only.
3. Before Hocuspocus applies an incoming update, the server's `beforeHandleMessage` gate checks persistence health and passes the Yjs update to `BoardDocManager`.
4. The manager serializes writes for the board and commits the update, receipt, related outbox entries, and board metadata transactionally. Only after durable commit does it apply the update to the authoritative in-memory document and broadcast it to connected clients.
5. Yjs updates are state-based CRDT updates. They can be merged in different arrival orders and duplicate updates are idempotent. Concurrent insertions in a shared `Y.Text` converge. Concurrent writes to the same scalar `Y.Map` field resolve deterministically under Yjs item ordering; this is not semantic merging (for example, two simultaneous moves are not added as vectors).

The model's object maps contain scalar fields such as position and dimensions. Application operations like `moveObjects` update those fields; they do not implement a separate operational-transform or arithmetic merge policy.

## Persistence, compaction, and recovery

`BoardDocManager` keeps a per-board Y.Doc cache and pending operations. An operation ID is a SHA-256 digest of board ID plus the exact update bytes. PostgreSQL uniqueness and receipts make retries idempotent, including a retry after an ambiguous commit. Failed writes remain pending; a per-board persistence error gates further API and WebSocket writes until a subsequent flush resolves the outstanding work. Flush waits on the active serialized drain. The manager does not acknowledge a server mutation to its caller before its database write succeeds.

On document load, the manager applies the latest snapshot and then merges/applies updates newer than the snapshot watermark. The API calls `ensureDatabaseSchema()` before listening. `ensureDatabaseSchema()` executes idempotent DDL and compatibility `ALTER` statements. A `drizzle.config.ts` and `db:push` script exist, but there is no versioned migration directory/history.

Manual checkpoints persist a full encoded Yjs state, object count, label, author, and timestamp. Automatic checkpoints are scheduled after enough new updates. Compaction writes the snapshot and deletes only update rows at or below its covered update watermark in one database transaction. Receipts are intentionally not pruned: an offline client may replay an old operation after an arbitrarily long disconnect.

Restore loads a historical snapshot and applies a forward-compensating Yjs transaction to the active document; it does not replace the live Y.Doc. A pre-restore checkpoint is created. The restore helper compares its starting state with the state at restoration and preserves edits that arrived while checkpoint I/O was in progress. The resulting Yjs update follows the normal persistence and broadcast path.

## Offline editing and reconnect

`y-indexeddb` stores the browser's Y.Doc under a board-specific local database. Local edits therefore remain in that browser's IndexedDB while disconnected. The Hocuspocus provider reconnects and synchronizes Yjs state when connectivity returns; Yjs merges the offline state with updates from other clients. Server-side edits are still gated by durable PostgreSQL persistence.

This depends on the browser retaining its IndexedDB data. Clearing browser storage, using another browser/profile, or browser storage eviction removes that local offline copy. Offline browser data is not a substitute for server persistence.

## Authorization

Bearer credentials can be user JWTs or opaque board tokens. Opaque tokens are stored as hashes and scoped to one board. The role helpers in `packages/shared` define these capabilities:

| Role | Read board | Comment | Mutate canvas | Manage board / restore |
|---|---:|---:|---:|---:|
| `OWNER` | Yes | Yes | Yes | Yes |
| `EDITOR` | Yes | Yes | Yes | No |
| `COMMENTER` | Yes | Yes | No | No |
| `VIEWER` | Yes | No | No | No |

The API enforces access on REST routes, and the Hocuspocus server enforces it at authentication and before accepting writes. A board token cannot access another board. Evaluation role tokens are created per request by `POST /api/eval/session` when `ENABLE_EVAL_API=true`; this endpoint is disabled by default.

Comments are written through the API into the board's Yjs comments map so commenters can participate without arbitrary WebSocket document mutation. Comment requests require an `Idempotency-Key`; the server derives a stable comment ID from board, author, and request key, validates object/thread references, and validates mentions against board collaborators. The comment update and notification outbox entries are committed with the same Yjs persistence operation. An API outbox dispatcher inserts notifications idempotently and records delivery; authenticated users can retrieve their own notifications and mark them read.

## AI job lifecycle and undo

1. The API validates an AI request, stores a `queued` row in `ai_jobs`, and enqueues it to the Redis `mirro-ai` BullMQ queue. A Redis enqueue failure marks the job failed and returns `503`.
2. The worker reports `processing`, executes the selected provider, validates result schemas, then reports `completed` with a result or `failed` with an error through an internal authenticated API endpoint.
3. The web drawer polls job lists/status. Cluster and diagram results are explicitly applied by an authorized editor. The API claims the job as applied once, checkpoints the board, and calls the board-model transform inside `BoardDocManager.mutate`.
4. The Yjs mutation is persisted and broadcast like any other board edit. The response includes before/after information; the local Yjs UndoManager registers an AI undo marker. Undo/redo uses compensating Yjs edits and conditional field changes so unrelated concurrent edits are not blindly overwritten.
5. Summary jobs return information and do not mutate canvas objects.

**Failure window:** The API marks an AI job as applied before creating the pre-apply snapshot and applying the Yjs mutation. If the process crashes after the job is claimed but before the mutation completes, the job can remain marked as applied without its changes being applied. The current implementation does not automatically recover this state.

**Undo limitation:** AI undo/redo history is maintained in the browser's local Yjs UndoManager. It is session-local and does not survive a browser refresh or a new browser session.

The default provider is deterministic `mock`. When `AI_PROVIDER=gemini` and a usable `GEMINI_API_KEY` are configured, relevant board content and prompts are sent to Google's Gemini API. AI output is schema-validated before application.

## Performance evidence

The repository includes two 2,000-object benchmarks. During documentation preparation, the following focused tests were run on the local development environment:

- `tests/board-model.test.ts` / `handles 2,000 board objects efficiently`: **85.2 ms** for create plus serialization; **30.1 ms** for listing/reading the 2,000 objects.
- `tests/eval-api.test.ts` / `recovers and serializes a 2,000-object board in under two seconds`: **157.7 ms** for PostgreSQL snapshot recovery plus board API serialization; the test asserted exactly 2,000 returned objects.

These are single-run test timings and vary by machine. The second measurement is API recovery/serialization, not browser rendering. No real-browser TTI, memory, or panning/zooming benchmark is claimed here.

The browser renders using HTML Canvas 2D, and the model benchmark exercises 2,000 Yjs-backed objects. The measured tests do not establish a general rendering guarantee, production latency, or scaling limit.

## Design trade-offs and known limitations

- Yjs provides offline-capable eventual convergence, but scalar field conflicts have deterministic CRDT resolution rather than domain-specific merge semantics.
- Comments share the authoritative Yjs document; notifications are a separate relational delivery/read model linked through a transactional outbox.
- Update receipts are retained for the board lifetime to preserve idempotency for unbounded offline replay. This trades storage growth for safe deduplication.
- Database schema creation is runtime DDL rather than an ordered, versioned migration history. Production schema rollout and rollback procedures are not documented or verified.
- The 10-client integration test is evidence for that tested scenario only; it is not a capacity or availability guarantee for larger deployments.
- The API health endpoint checks PostgreSQL but does not establish Redis/worker readiness.
- The Compose file runs local PostgreSQL and Redis only. There is no application Dockerfile, production hosting configuration, deployment URL, TLS termination, backup policy, or production verification.
