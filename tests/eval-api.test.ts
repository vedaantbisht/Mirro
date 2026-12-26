import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { buildApp } from '../apps/api/src/server.js';
import { db, ensureDatabaseSchema, pool } from '../apps/api/src/database/client.js';
import { config } from '../apps/api/src/config.js';
import { aiJobs, boardMembers } from '../apps/api/src/database/schema.js';
import {
  BoardDocManager,
  docManager,
  getBoardUpdateOperationId,
  persistBoardUpdate,
} from '../apps/api/src/services/docManager.js';
import {
  startBoardUpdatePublisher,
  startBoardUpdateSubscriber,
} from '../apps/api/src/services/boardUpdatePropagation.js';
import { gateIncomingMessage } from '../apps/api/src/collaboration/hocuspocus.js';
import { createBoardDoc, createObject, listComments, listObjects, updateObject } from '@mirro/board-model';
import * as Y from 'yjs';
import type { FastifyInstance } from 'fastify';

const runIntegration = Boolean(process.env.RUN_INTEGRATION_TESTS === 'true');

function encodeVarUint(value: number): number[] {
  const bytes: number[] = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value > 0) byte |= 0x80;
    bytes.push(byte);
  } while (value > 0);
  return bytes;
}

function encodeSyncUpdate(boardId: string, update: Uint8Array): Uint8Array {
  const documentName = Buffer.from(boardId, 'utf8');
  return new Uint8Array([
    ...encodeVarUint(documentName.length),
    ...documentName,
    ...encodeVarUint(0),
    ...encodeVarUint(2),
    ...encodeVarUint(update.length),
    ...update,
  ]);
}

async function findFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

function startApiProcess(apiPort: number, hocuspocusPort: number) {
  let output = '';
  const env = {
    ...process.env,
    API_PORT: String(apiPort),
    HOCUSPOCUS_PORT: String(hocuspocusPort),
    DATABASE_URL: config.databaseUrl,
    ENABLE_EVAL_API: 'true',
  };
  delete env.VITEST;
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: path.resolve(process.cwd(), 'apps/api'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    output = `${output}${chunk.toString()}`.slice(-8000);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output = `${output}${chunk.toString()}`.slice(-8000);
  });
  return { child, output: () => output };
}

function startSyncProcess(syncPort: number) {
  let output = '';
  const env = {
    ...process.env,
    MIRRO_SERVICE_ROLE: 'sync',
    PORT: String(syncPort),
    HOCUSPOCUS_PORT: String(syncPort),
    DATABASE_URL: config.databaseUrl,
  };
  delete env.VITEST;
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: path.resolve(process.cwd(), 'apps/api'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    output = `${output}${chunk.toString()}`.slice(-8000);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output = `${output}${chunk.toString()}`.slice(-8000);
  });
  return { child, output: () => output };
}

async function waitForApi(
  child: ChildProcess,
  url: string,
  output: () => string
): Promise<void> {
  const deadline = Date.now() + 15000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`API process exited (${child.exitCode}): ${output()}`);
    }
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok && (await response.json()).database === 'up') return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`API process did not become ready: ${String(lastError)} ${output()}`);
}

async function waitForProcessOutput(
  child: ChildProcess,
  output: () => string,
  expected: string
): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (output().includes(expected)) return;
    if (child.exitCode !== null) {
      throw new Error(`Process exited (${child.exitCode}) before "${expected}": ${output()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Process did not report "${expected}": ${output()}`);
}

async function waitForBoardLockWaiters(boardId: string, count: number): Promise<void> {
  const deadline = Date.now() + 15000;
  const lockKey = `mirro:board-updates:${boardId}`;
  while (Date.now() < deadline) {
    const result = await pool.query(
      `WITH lock_key AS (SELECT hashtextextended($1, 0) AS value)
       SELECT count(*)::int AS count
       FROM pg_locks, lock_key
       WHERE locktype = 'advisory'
         AND NOT granted
         AND objsubid = 1
         AND classid::bigint = ((lock_key.value >> 32) & 4294967295)
         AND objid::bigint = (lock_key.value & 4294967295)`,
      [lockKey]
    );
    if (result.rows[0].count >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Expected ${count} waiters for board ${boardId}'s advisory lock`);
}

async function stopApiProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  let timeout: NodeJS.Timeout | undefined;
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), 10000);
    }),
  ]);
  if (timeout) clearTimeout(timeout);
  if (!stopped) child.kill();
  await exited;
}

describe.skipIf(!runIntegration)('MIRRO Evaluation API & RBAC (PostgreSQL integration)', () => {
  let app: FastifyInstance;
  let session: {
    board_id: string;
    owner_token: string;
    editor_token: string;
    commenter_token: string;
    viewer_token: string;
  };
  let createdObjectId = '';

  beforeAll(async () => {
    await ensureDatabaseSchema();
    app = await buildApp();
    await app.ready();

    const res = await app.inject({ method: 'POST', url: '/api/eval/session' });
    expect(res.statusCode).toBe(201);
    session = res.json();
    expect(session.board_id).toBeTruthy();
    expect(session.owner_token).toBeTruthy();
    expect(session.editor_token).toBeTruthy();
    expect(session.commenter_token).toBeTruthy();
    expect(session.viewer_token).toBeTruthy();
  });

  afterAll(async () => {
    if (app) await app.close();
    await pool.end();
  });

  it('rejects missing or invalid bearer tokens with 401', async () => {
    const r1 = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
    });
    expect(r1.statusCode).toBe(401);

    const r2 = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: 'Bearer totally-invalid-token' },
    });
    expect(r2.statusCode).toBe(401);
  });

  it('allows OWNER to create and expose x, y, w, h individually', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.owner_token}` },
      payload: { type: 'sticky', x: 100, y: 200, w: 220, h: 160, text: 'Eval sticky' },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.id).toBeTruthy();
    createdObjectId = body.id;

    const getRes = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.viewer_token}` },
    });
    expect(getRes.statusCode).toBe(200);
    const objs = getRes.json().objects;
    const found = objs.find((o: { id: string }) => o.id === createdObjectId);
    expect(found).toMatchObject({
      type: 'sticky',
      x: 100,
      y: 200,
      w: 220,
      h: 160,
      text: 'Eval sticky',
    });
  });

  it('allows EDITOR to patch existing object and persists across cache eviction (restart recovery)', async () => {
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/boards/${session.board_id}/objects/${createdObjectId}`,
      headers: { authorization: `Bearer ${session.editor_token}` },
      payload: { x: 350, text: 'Updated by editor' },
    });
    expect(patchRes.statusCode).toBe(200);

    // Simulate server restart by evicting in-memory Y.Doc cache
    await docManager.evict(session.board_id);

    const getRes = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.owner_token}` },
    });
    expect(getRes.statusCode).toBe(200);
    const found = getRes.json().objects.find((o: { id: string }) => o.id === createdObjectId);
    expect(found.x).toBe(350);
    expect(found.text).toBe('Updated by editor');
  });

  it('denies COMMENTER and VIEWER from mutating objects (403)', async () => {
    for (const token of [session.commenter_token, session.viewer_token]) {
      const postRes = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/objects`,
        headers: { authorization: `Bearer ${token}` },
        payload: { type: 'rect', x: 0, y: 0, w: 100, h: 100, text: 'Nope' },
      });
      expect(postRes.statusCode).toBe(403);

      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/boards/${session.board_id}/objects/${createdObjectId}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { x: 999 },
      });
      expect(patchRes.statusCode).toBe(403);

      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/boards/${session.board_id}/objects/${createdObjectId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(delRes.statusCode).toBe(403);
    }
  });

  it('allows OWNER, EDITOR and COMMENTER to comment but denies VIEWER (403)', async () => {
    for (const token of [session.owner_token, session.editor_token, session.commenter_token]) {
      const okRes = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/comments`,
        headers: {
          authorization: `Bearer ${token}`,
          'Idempotency-Key': randomUUID(),
        },
        payload: { text: 'Great sticky note!' },
      });
      expect(okRes.statusCode).toBe(201);
    }

    const denyRes = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/comments`,
      headers: { authorization: `Bearer ${session.viewer_token}` },
      payload: { text: 'Should fail' },
    });
    expect(denyRes.statusCode).toBe(403);
  });

  it('validates comment object and thread references and rejects outside collaborators', async () => {
    const headers = {
      authorization: `Bearer ${session.commenter_token}`,
      'Idempotency-Key': randomUUID(),
    };
    const missingIdempotencyKey = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/comments`,
      headers: { authorization: `Bearer ${session.commenter_token}` },
      payload: { text: 'Missing request identity' },
    });
    expect(missingIdempotencyKey.statusCode).toBe(400);

    const invalidObject = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/comments`,
      headers,
      payload: { text: 'Bad object', objectId: randomUUID() },
    });
    expect(invalidObject.statusCode).toBe(400);

    const invalidParent = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/comments`,
      headers,
      payload: { text: 'Orphan reply', parentId: randomUUID() },
    });
    expect(invalidParent.statusCode).toBe(400);

    const invalidMention = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/comments`,
      headers,
      payload: { text: '@stranger', mentionedUserIds: [randomUUID()] },
    });
    expect(invalidMention.statusCode).toBe(400);
  });

  it('persists and authorizes mention notifications while broadcasting the Yjs comment', async () => {
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        name: 'Mention Target',
        email: `mention-${randomUUID()}@example.test`,
        password: 'strong-test-password',
      },
    });
    expect(registration.statusCode).toBe(201);
    const registered = registration.json();
    const mentionedObject = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.owner_token}` },
      payload: { type: 'sticky', x: 10, y: 20, w: 200, h: 150, text: 'Mention target object' },
    });
    expect(mentionedObject.statusCode).toBe(201);
    const mentionedObjectId = mentionedObject.json().id as string;
    await db.insert(boardMembers).values({
      boardId: session.board_id,
      userId: registered.user.id,
      role: 'COMMENTER',
    });

    const liveClientDoc = createBoardDoc();
    Y.applyUpdate(liveClientDoc, await docManager.encodeState(session.board_id));
    const broadcastEvents: string[] = [];
    docManager.setBroadcaster((boardId, update) => {
      broadcastEvents.push(`${boardId}:${update.byteLength}`);
      if (boardId === session.board_id) Y.applyUpdate(liveClientDoc, update);
    });

    try {
      const posted = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/comments`,
        headers: {
          authorization: `Bearer ${session.commenter_token}`,
          'Idempotency-Key': randomUUID(),
        },
        payload: {
          text: '@Mention Target please review',
          objectId: mentionedObjectId,
          mentionedUserIds: [registered.user.id],
        },
      });
      expect(posted.statusCode, posted.body).toBe(201);
      const createdComment = posted.json().comment;
      expect(broadcastEvents).not.toHaveLength(0);
      expect(listComments(liveClientDoc)).toContainEqual(createdComment);

      const userHeaders = { authorization: `Bearer ${registered.token}` };
      const listed = await app.inject({ method: 'GET', url: '/api/notifications', headers: userHeaders });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().notifications).toEqual([
        expect.objectContaining({
          boardId: session.board_id,
          commentId: createdComment.id,
          objectId: mentionedObjectId,
          actorName: 'Commenter Guest',
          preview: '@Mention Target please review',
          readAt: null,
        }),
      ]);

      const notificationId = listed.json().notifications[0].id;
      const marked = await app.inject({
        method: 'PATCH',
        url: `/api/notifications/${notificationId}/read`,
        headers: userHeaders,
      });
      expect(marked.statusCode).toBe(200);

      const unauthorizedRead = await app.inject({
        method: 'PATCH',
        url: `/api/notifications/${notificationId}/read`,
        headers: { authorization: `Bearer ${session.viewer_token}` },
      });
      expect(unauthorizedRead.statusCode).toBe(403);

      await docManager.evict(session.board_id);
      const persisted = await app.inject({
        method: 'GET',
        url: `/api/boards/${session.board_id}/comments`,
        headers: { authorization: `Bearer ${session.owner_token}` },
      });
      expect(persisted.json().comments).toContainEqual(createdComment);

      const readBack = await app.inject({ method: 'GET', url: '/api/notifications', headers: userHeaders });
      expect(readBack.json().notifications[0].readAt).toBeTruthy();
    } finally {
      docManager.setBroadcaster(null);
      liveClientDoc.destroy();
    }
  });

  it('commits a multi-mention comment once and retries failed notification delivery idempotently', async () => {
    const recipientIds: string[] = [];
    for (const name of ['Outbox Target One', 'Outbox Target Two']) {
      const registration = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          name,
          email: `outbox-${randomUUID()}@example.test`,
          password: 'strong-test-password',
        },
      });
      expect(registration.statusCode).toBe(201);
      recipientIds.push(registration.json().user.id);
    }
    await db.insert(boardMembers).values(
      recipientIds.map((userId) => ({
        boardId: session.board_id,
        userId,
        role: 'COMMENTER',
      }))
    );

    const idempotencyKey = randomUUID();
    const functionName = `mirro_fail_notification_${randomUUID().replace(/-/g, '')}`;
    const triggerName = `${functionName}_trigger`;
    const sequenceName = `${functionName}_sequence`;
    const request = () =>
      app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/comments`,
        headers: {
          authorization: `Bearer ${session.commenter_token}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: {
          text: '@Outbox Target One and @Outbox Target Two',
          mentionedUserIds: recipientIds,
        },
      });

    try {
      await pool.query(`CREATE SEQUENCE ${sequenceName}`);
      await pool.query(`
        CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.board_id = '${session.board_id.replace(/'/g, "''")}' THEN
            PERFORM nextval('${sequenceName}');
            RAISE EXCEPTION 'injected notification insert failure';
          END IF;
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER ${triggerName}
        BEFORE INSERT ON notifications
        FOR EACH ROW EXECUTE FUNCTION ${functionName}();
      `);
      const posted = await request();
      expect(posted.statusCode).toBe(201);
      const comment = posted.json().comment;
      const attempts = await pool.query(`SELECT is_called FROM ${sequenceName}`);
      expect(attempts.rows[0].is_called).toBe(true);

      const outboxWhileUnavailable = await pool.query(
        'SELECT idempotency_key, delivered_at FROM notification_outbox WHERE comment_id = $1',
        [comment.id]
      );
      expect(outboxWhileUnavailable.rows).toHaveLength(2);
      expect(outboxWhileUnavailable.rows.every((row) => row.delivered_at === null)).toBe(true);
      const noDeliveredRows = await pool.query(
        'SELECT id FROM notifications WHERE comment_id = $1',
        [comment.id]
      );
      expect(noDeliveredRows.rows).toHaveLength(0);

      const boardUpdatesBeforeRetry = await pool.query(
        'SELECT id FROM board_updates WHERE board_id = $1',
        [session.board_id]
      );
      const duplicateWhileUnavailable = await request();
      expect(duplicateWhileUnavailable.statusCode).toBe(201);
      expect(duplicateWhileUnavailable.json().comment.id).toBe(comment.id);
      const reusedKey = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/comments`,
        headers: {
          authorization: `Bearer ${session.commenter_token}`,
          'Idempotency-Key': idempotencyKey,
        },
        payload: { text: 'Different body with reused key' },
      });
      expect(reusedKey.statusCode).toBe(409);
      const comments = await app.inject({
        method: 'GET',
        url: `/api/boards/${session.board_id}/comments`,
        headers: { authorization: `Bearer ${session.owner_token}` },
      });
      expect(comments.json().comments.filter((item: { id: string }) => item.id === comment.id)).toHaveLength(1);
      const boardUpdatesAfterRetry = await pool.query(
        'SELECT id FROM board_updates WHERE board_id = $1',
        [session.board_id]
      );
      expect(boardUpdatesAfterRetry.rows).toHaveLength(boardUpdatesBeforeRetry.rows.length);

      await pool.query(`DROP TRIGGER ${triggerName} ON notifications`);
      await pool.query(`DROP FUNCTION ${functionName}()`);
      const deliveredRetry = await request();
      expect(deliveredRetry.statusCode).toBe(201);
      expect(deliveredRetry.json().comment.id).toBe(comment.id);

      const delivered = await pool.query(
        `SELECT user_id, idempotency_key, read_at
         FROM notifications WHERE comment_id = $1 ORDER BY user_id`,
        [comment.id]
      );
      expect(delivered.rows).toHaveLength(2);
      expect(new Set(delivered.rows.map((row) => row.user_id)).size).toBe(2);
      expect(new Set(delivered.rows.map((row) => row.idempotency_key)).size).toBe(2);
      expect(delivered.rows.every((row) => row.read_at === null)).toBe(true);
      const deliveredOutbox = await pool.query(
        'SELECT delivered_at FROM notification_outbox WHERE comment_id = $1',
        [comment.id]
      );
      expect(deliveredOutbox.rows.every((row) => row.delivered_at !== null)).toBe(true);

      const deliveredDuplicate = await request();
      expect(deliveredDuplicate.statusCode).toBe(201);
      const noDuplicateNotifications = await pool.query(
        'SELECT id FROM notifications WHERE comment_id = $1',
        [comment.id]
      );
      expect(noDuplicateNotifications.rows).toHaveLength(2);
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON notifications`);
      await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      await pool.query(`DROP SEQUENCE IF EXISTS ${sequenceName}`);
    }
  });

  it('enforces cross-board token isolation', async () => {
    const otherRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const otherSession = otherRes.json();

    const hijack = await app.inject({
      method: 'GET',
      url: `/api/boards/${otherSession.board_id}/objects`,
      headers: { authorization: `Bearer ${session.owner_token}` },
    });
    expect(hijack.statusCode).toBe(403);
  });

  it('creates and restores version snapshots with OWNER-only enforcement', async () => {
    const snapRes = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/snapshots`,
      headers: { authorization: `Bearer ${session.owner_token}` },
      payload: { label: 'Before experiment' },
    });
    expect(snapRes.statusCode).toBe(201);
    const snapId = snapRes.json().snapshot.id;

    // Add a temporary object after checkpoint
    const addRes = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.editor_token}` },
      payload: { type: 'ellipse', x: 500, y: 500, w: 150, h: 120, text: 'Temp node' },
    });
    expect(addRes.statusCode).toBe(201);
    const tempId = addRes.json().id;

    // EDITOR cannot restore snapshots (OWNER only)
    const denyRestore = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/snapshots/${snapId}/restore`,
      headers: { authorization: `Bearer ${session.editor_token}` },
    });
    expect(denyRestore.statusCode).toBe(403);

    // OWNER restores snapshot via forward compensating transaction
    const okRestore = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/snapshots/${snapId}/restore`,
      headers: { authorization: `Bearer ${session.owner_token}` },
    });
    expect(okRestore.statusCode).toBe(200);
    expect(okRestore.json().restored).toBe(true);

    const afterObjs = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.owner_token}` },
    });
    const ids = afterObjs.json().objects.map((o: { id: string }) => o.id);
    expect(ids).not.toContain(tempId);
    expect(ids).toContain(createdObjectId);
  });

  it('compacts updates into snapshots and recovers later updates after eviction', async () => {
    const objectRes = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.owner_token}` },
      payload: { type: 'sticky', x: 700, y: 800, w: 200, h: 150, text: 'Snapshot compaction' },
    });
    expect(objectRes.statusCode).toBe(201);
    const snapshotComment = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/comments`,
      headers: {
        authorization: `Bearer ${session.owner_token}`,
        'Idempotency-Key': randomUUID(),
      },
      payload: { text: 'Persist in snapshot history' },
    });
    expect(snapshotComment.statusCode).toBe(201);

    const before = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}`,
      headers: { authorization: `Bearer ${session.owner_token}` },
    });
    const objectCount = before.json().objects.length;
    const updatesBeforeSnapshot = await pool.query(
      'SELECT operation_id, update_data FROM board_updates WHERE board_id = $1',
      [session.board_id]
    );
    expect(updatesBeforeSnapshot.rows.length).toBeGreaterThan(0);
    const snapshotRes = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/snapshots`,
      headers: { authorization: `Bearer ${session.owner_token}` },
      payload: { label: 'Compaction checkpoint' },
    });
    expect(snapshotRes.statusCode).toBe(201);
    expect(snapshotRes.json().snapshot.objectCount).toBe(objectCount);

    const history = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/snapshots`,
      headers: { authorization: `Bearer ${session.owner_token}` },
    });
    const version = history.json().snapshots.find(
      (snapshot: { id: string }) => snapshot.id === snapshotRes.json().snapshot.id
    );
    expect(version.label).toBe('Compaction checkpoint');
    expect(Number.isNaN(Date.parse(version.createdAt))).toBe(false);

    const remainingUpdates = await pool.query(
      'SELECT id FROM board_updates WHERE board_id = $1',
      [session.board_id]
    );
    expect(remainingUpdates.rows).toHaveLength(0);

    for (const row of updatesBeforeSnapshot.rows) {
      await docManager.acceptIncomingUpdate(
        session.board_id,
        new Uint8Array(Buffer.from(row.update_data, 'base64'))
      );
    }
    const duplicateReplays = await pool.query(
      'SELECT id FROM board_updates WHERE board_id = $1',
      [session.board_id]
    );
    expect(duplicateReplays.rows).toHaveLength(0);

    const afterSnapshot = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.editor_token}` },
      payload: { type: 'rect', x: 900, y: 1000, w: 180, h: 100, text: 'After checkpoint' },
    });
    expect(afterSnapshot.statusCode).toBe(201);

    await docManager.evict(session.board_id);
    const recovered = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}`,
      headers: { authorization: `Bearer ${session.owner_token}` },
    });
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json().objects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'Snapshot compaction' }),
        expect.objectContaining({ text: 'After checkpoint' }),
      ])
    );
    expect(recovered.json().comments).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: 'Persist in snapshot history' })])
    );
  });

  it('preserves edits received while a restore checkpoint is being written', async () => {
    const objectRes = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.owner_token}` },
      payload: { type: 'sticky', x: 25, y: 50, w: 200, h: 150, text: 'Concurrent restore target' },
    });
    const objectId = objectRes.json().id;
    const snapshotRes = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/snapshots`,
      headers: { authorization: `Bearer ${session.owner_token}` },
      payload: { label: 'Before concurrent update' },
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/boards/${session.board_id}/objects/${objectId}`,
      headers: { authorization: `Bearer ${session.editor_token}` },
      payload: { x: 450 },
    });

    const liveClientDoc = createBoardDoc();
    Y.applyUpdate(liveClientDoc, await docManager.encodeState(session.board_id));
    docManager.setBroadcaster((boardId, update) => {
      if (boardId === session.board_id) Y.applyUpdate(liveClientDoc, update);
    });
    const createSnapshot = docManager.createSnapshot.bind(docManager);
    let injectedConcurrentEdit = false;
    docManager.createSnapshot = async (boardId, label, createdBy) => {
      const checkpoint = await createSnapshot(boardId, label, createdBy);
      if (boardId === session.board_id && label === 'Before restore checkpoint') {
        await docManager.mutate(boardId, (doc) =>
          updateObject(doc, objectId, { x: 900 }, 'concurrent-restore-test')
        );
        injectedConcurrentEdit = true;
      }
      return checkpoint;
    };

    try {
      const restored = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/snapshots/${snapshotRes.json().snapshot.id}/restore`,
        headers: { authorization: `Bearer ${session.owner_token}` },
      });
      expect(restored.statusCode).toBe(200);
      expect(injectedConcurrentEdit).toBe(true);

      const objects = await app.inject({
        method: 'GET',
        url: `/api/boards/${session.board_id}/objects`,
        headers: { authorization: `Bearer ${session.owner_token}` },
      });
      expect(objects.json().objects.find((item: { id: string }) => item.id === objectId).x).toBe(900);
      expect(listObjects(liveClientDoc).find((item) => item.id === objectId)?.x).toBe(900);
    } finally {
      docManager.createSnapshot = createSnapshot;
      docManager.setBroadcaster(null);
      liveClientDoc.destroy();
    }
  });

  it('recovers and serializes a 2,000-object board in under two seconds', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const perfSession = sessionRes.json();
    await docManager.mutate(perfSession.board_id, (doc) => {
      doc.transact(() => {
        for (let i = 0; i < 2000; i++) {
          createObject(
            doc,
            {
              type: 'sticky',
              x: (i % 50) * 240,
              y: Math.floor(i / 50) * 190,
              w: 220,
              h: 170,
              text: `Performance note ${i}`,
            },
            'performance-test',
            'performance-seed'
          );
        }
      }, 'performance-seed');
    });
    await docManager.createSnapshot(perfSession.board_id, '2,000-object benchmark', 'test');
    await docManager.evict(perfSession.board_id);

    const startedAt = performance.now();
    const response = await app.inject({
      method: 'GET',
      url: `/api/boards/${perfSession.board_id}`,
      headers: { authorization: `Bearer ${perfSession.owner_token}` },
    });
    const elapsedMs = performance.now() - startedAt;
    expect(response.statusCode).toBe(200);
    expect(response.json().objects).toHaveLength(2000);
    expect(elapsedMs).toBeLessThan(2000);
    console.log(`[bench] 2000-object snapshot recovery + board serialization: ${elapsedMs.toFixed(1)}ms`);
  });

  it('supports creating all 6 object types via REST API', async () => {
    const types = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'] as const;
    let connectorId: string | null = null;
    for (const type of types) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/objects`,
        headers: { authorization: `Bearer ${session.owner_token}` },
        payload: { type, x: 10, y: 20, w: 180, h: 120, text: `REST ${type}` },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().id).toBeTruthy();
      if (type === 'connector') connectorId = res.json().id as string;
    }

    expect(connectorId).toBeTruthy();
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/boards/${session.board_id}/objects/${connectorId}`,
      headers: { authorization: `Bearer ${session.owner_token}` },
      payload: {
        fromOffsetX: 24,
        fromOffsetY: 12,
        toOffsetX: -16,
        toOffsetY: 8,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const readRes = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { authorization: `Bearer ${session.viewer_token}` },
    });
    expect(readRes.statusCode).toBe(200);
    expect(
      readRes.json().objects.find((object: { id: string }) => object.id === connectorId)
    ).toMatchObject({
      fromOffsetX: 24,
      fromOffsetY: 12,
      toOffsetX: -16,
      toOffsetY: 8,
    });
  });

  it('rejects a second cluster application without changing frames or creating an undo snapshot', async () => {
    const headers = { authorization: `Bearer ${session.owner_token}` };
    const objectsBefore = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers,
    });
    const frameCountBefore = objectsBefore
      .json()
      .objects.filter((object: { type: string }) => object.type === 'frame').length;
    const createObject = async (type: 'sticky' | 'frame', text: string, x: number) => {
      const response = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/objects`,
        headers,
        payload: { type, x, y: 0, w: 200, h: 150, text },
      });
      expect(response.statusCode).toBe(201);
      return response.json();
    };

    const noteOne = await createObject('sticky', 'Cluster note one', 100);
    const noteTwo = await createObject('sticky', 'Cluster note two', 350);
    const userFrame = await createObject('frame', 'User-created frame', 700);
    const jobId = randomUUID();
    await db.insert(aiJobs).values({
      id: jobId,
      boardId: session.board_id,
      userId: 'regression-test',
      kind: 'cluster',
      status: 'completed',
      input: { objectIds: [noteOne.id, noteTwo.id] },
      result: {
        clusters: [{ label: 'Test cluster', color: '#E9F7B6', objectIds: [noteOne.id, noteTwo.id] }],
      },
    });

    const snapshotsBefore = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/snapshots`,
      headers,
    });
    const concurrentApplies = await Promise.all(
      Array.from({ length: 2 }, () =>
        app.inject({
          method: 'POST',
          url: `/api/boards/${session.board_id}/ai/jobs/${jobId}/apply`,
          headers,
          payload: {},
        })
      )
    );
    expect(concurrentApplies.map((response) => response.statusCode).sort()).toEqual([200, 409]);

    const objectsAfterFirst = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers,
    });
    const firstObjects = objectsAfterFirst.json().objects;
    expect(firstObjects.filter((object: { type: string }) => object.type === 'frame')).toHaveLength(
      frameCountBefore + 2
    );
    expect(firstObjects.map((object: { id: string }) => object.id)).toContain(userFrame.id);
    expect(firstObjects.map((object: { id: string }) => object.id)).toContain(noteOne.id);
    expect(firstObjects.map((object: { id: string }) => object.id)).toContain(noteTwo.id);
    expect(firstObjects.find((object: { id: string }) => object.id === noteOne.id).text).toBe('Cluster note one');
    expect(firstObjects.find((object: { id: string }) => object.id === noteTwo.id).text).toBe('Cluster note two');
    expect(firstObjects.find((object: { id: string }) => object.id === userFrame.id).text).toBe('User-created frame');

    const duplicateApply = await app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/ai/jobs/${jobId}/apply`,
      headers,
      payload: {},
    });
    expect(duplicateApply.statusCode).toBe(409);
    expect(duplicateApply.json().error).toMatch(/already been applied/i);

    const objectsAfterDuplicate = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers,
    });
    expect(objectsAfterDuplicate.json().objects).toHaveLength(firstObjects.length);
    expect(
      objectsAfterDuplicate.json().objects.map((object: { id: string }) => object.id).sort()
    ).toEqual(firstObjects.map((object: { id: string }) => object.id).sort());
    expect(
      objectsAfterDuplicate.json().objects.filter((object: { type: string }) => object.type === 'frame')
    ).toHaveLength(frameCountBefore + 2);
    const snapshotsAfter = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/snapshots`,
      headers,
    });
    expect(snapshotsAfter.json().snapshots).toHaveLength(snapshotsBefore.json().snapshots.length + 1);
  });

  it('applies a diagram job at most once across concurrent and repeated requests', async () => {
    const jobId = randomUUID();
    await db.insert(aiJobs).values({
      id: jobId,
      boardId: session.board_id,
      userId: 'regression-test',
      kind: 'diagram',
      status: 'completed',
      input: { prompt: 'A two-node test diagram' },
      result: {
        title: 'Repeatable diagram',
        nodes: [
          { id: 'start', label: 'Start', type: 'ellipse' },
          { id: 'finish', label: 'Finish', type: 'rect' },
        ],
        edges: [{ from: 'start', to: 'finish', label: 'continue' }],
      },
    });
    const headers = { authorization: `Bearer ${session.owner_token}` };
    const before = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers,
    });
    const snapshotsBefore = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/snapshots`,
      headers,
    });
    const framesBefore = before.json().objects.filter((object: { type: string }) => object.type === 'frame').length;

    const concurrentApplies = await Promise.all(
      Array.from({ length: 2 }, () =>
        app.inject({
          method: 'POST',
          url: `/api/boards/${session.board_id}/ai/jobs/${jobId}/apply`,
          headers,
          payload: {},
        })
      )
    );
    expect(concurrentApplies.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    const applied = concurrentApplies.find((response) => response.statusCode === 200)!;
    expect(applied.json()).toMatchObject({ applied: true, kind: 'diagram' });
    expect(applied.json().createdIds).toHaveLength(4);
    expect(applied.json().undo).toMatchObject({
      before: [],
      after: expect.arrayContaining([expect.objectContaining({ type: 'frame' })]),
    });

    const afterFirst = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers,
    });
    expect(afterFirst.json().objects).toHaveLength(before.json().objects.length + 4);
    expect(afterFirst.json().objects.filter((object: { type: string }) => object.type === 'frame')).toHaveLength(
      framesBefore + 1
    );
    const objectIds = afterFirst.json().objects.map((object: { id: string }) => object.id);
    expect(new Set(objectIds).size).toBe(objectIds.length);

    const duplicateApply = await app.inject({
        method: 'POST',
        url: `/api/boards/${session.board_id}/ai/jobs/${jobId}/apply`,
        headers,
        payload: {},
      });
    expect(duplicateApply.statusCode).toBe(409);

    const after = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers,
    });
    expect(after.json().objects.map((object: { id: string }) => object.id).sort()).toEqual(objectIds.sort());
    const snapshotsAfter = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/snapshots`,
      headers,
    });
    expect(snapshotsAfter.json().snapshots).toHaveLength(snapshotsBefore.json().snapshots.length + 1);
  });

  it('propagates a persisted diagram to an already-connected sync client process', async () => {
    const syncPort = await findFreePort();
    const syncProcess = startSyncProcess(syncPort);
    const clientDoc = createBoardDoc();
    let provider: HocuspocusProvider | undefined;
    let stopPublisher: (() => Promise<void>) | undefined;

    try {
      await waitForProcessOutput(syncProcess.child, syncProcess.output, 'MIRRO Hocuspocus WS listening');
      await waitForProcessOutput(syncProcess.child, syncProcess.output, 'Redis subscriber ready');

      const sessionResponse = await app.inject({ method: 'POST', url: '/api/eval/session' });
      expect(sessionResponse.statusCode).toBe(201);
      const integrationSession = sessionResponse.json();
      stopPublisher = startBoardUpdatePublisher(docManager);

      const synced = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('Sync client did not receive its initial Yjs state')),
          10000
        );
        provider = new HocuspocusProvider({
          url: `ws://127.0.0.1:${syncPort}`,
          name: integrationSession.board_id,
          document: clientDoc,
          token: integrationSession.owner_token,
          onSynced: () => {
            clearTimeout(timeout);
            resolve();
          },
        });
      });
      await synced;
      expect(listObjects(clientDoc)).toHaveLength(0);

      const jobId = randomUUID();
      await db.insert(aiJobs).values({
        id: jobId,
        boardId: integrationSession.board_id,
        userId: 'regression-test',
        kind: 'diagram',
        status: 'completed',
        input: { prompt: 'A live two-node diagram' },
        result: {
          title: 'Live propagation',
          nodes: [
            { id: 'start', label: 'Start', type: 'ellipse' },
            { id: 'finish', label: 'Finish', type: 'rect' },
          ],
          edges: [{ from: 'start', to: 'finish', label: 'continue' }],
        },
      });
      const applied = await app.inject({
        method: 'POST',
        url: `/api/boards/${integrationSession.board_id}/ai/jobs/${jobId}/apply`,
        headers: { authorization: `Bearer ${integrationSession.owner_token}` },
        payload: {},
      });
      expect(applied.statusCode).toBe(200);
      const createdIds = applied.json().createdIds as string[];
      expect(createdIds).toHaveLength(4);

      const persisted = await app.inject({
        method: 'GET',
        url: `/api/boards/${integrationSession.board_id}/objects`,
        headers: { authorization: `Bearer ${integrationSession.owner_token}` },
      });
      const persistedIds = new Set(
        persisted.json().objects.map((object: { id: string }) => object.id)
      );
      expect(createdIds.every((id) => persistedIds.has(id))).toBe(true);

      const deadline = Date.now() + 10000;
      while (
        Date.now() < deadline &&
        !createdIds.every((id) => listObjects(clientDoc).some((object) => object.id === id))
      ) {
        if (syncProcess.child.exitCode !== null) {
          throw new Error(`Sync process exited before receiving the diagram: ${syncProcess.output()}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(createdIds.every((id) => listObjects(clientDoc).some((object) => object.id === id))).toBe(true);

      docManager.setUpdateNotifier(async () => {
        throw new Error('injected Redis publish failure');
      });
      const missedNoticeJobId = randomUUID();
      await db.insert(aiJobs).values({
        id: missedNoticeJobId,
        boardId: integrationSession.board_id,
        userId: 'regression-test',
        kind: 'diagram',
        status: 'completed',
        input: { prompt: 'A diagram with a missed update notice' },
        result: {
          title: 'Missed notice recovery',
          nodes: [{ id: 'only', label: 'Recovered', type: 'rect' }],
          edges: [],
        },
      });
      const missedNoticeApply = await app.inject({
        method: 'POST',
        url: `/api/boards/${integrationSession.board_id}/ai/jobs/${missedNoticeJobId}/apply`,
        headers: { authorization: `Bearer ${integrationSession.owner_token}` },
        payload: {},
      });
      expect(missedNoticeApply.statusCode).toBe(200);
      const missedNoticeIds = missedNoticeApply.json().createdIds as string[];
      const recoveryDeadline = Date.now() + 10000;
      while (
        Date.now() < recoveryDeadline &&
        !missedNoticeIds.every((id) => listObjects(clientDoc).some((object) => object.id === id))
      ) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(
        missedNoticeIds.every((id) => listObjects(clientDoc).some((object) => object.id === id))
      ).toBe(true);
    } finally {
      provider?.destroy();
      clientDoc.destroy();
      if (stopPublisher) await stopPublisher();
      await stopApiProcess(syncProcess.child);
    }
  }, 30000);

  it('preserves concurrent API and WebSocket edits during snapshot compaction', async () => {
    const syncPort = await findFreePort();
    const syncProcess = startSyncProcess(syncPort);
    const clientDoc = createBoardDoc();
    let provider: HocuspocusProvider | undefined;
    let stopPublisher: (() => Promise<void>) | undefined;
    let stopSubscriber: (() => Promise<void>) | undefined;
    let lockClient: Awaited<ReturnType<typeof pool.connect>> | undefined;
    let lockTransactionOpen = false;

    try {
      const apiSessionResponse = await app.inject({ method: 'POST', url: '/api/eval/session' });
      expect(apiSessionResponse.statusCode).toBe(201);
      const apiSession = apiSessionResponse.json();
      const baseline = await app.inject({
        method: 'POST',
        url: `/api/boards/${apiSession.board_id}/objects`,
        headers: { authorization: `Bearer ${apiSession.owner_token}` },
        payload: { type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'Snapshot baseline' },
      });
      expect(baseline.statusCode).toBe(201);
      stopPublisher = startBoardUpdatePublisher(docManager);
      stopSubscriber = startBoardUpdateSubscriber(docManager, () => [apiSession.board_id]);

      await waitForProcessOutput(syncProcess.child, syncProcess.output, 'MIRRO Hocuspocus WS listening');
      await waitForProcessOutput(syncProcess.child, syncProcess.output, 'Redis subscriber ready');
      const synced = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('Sync client did not receive its initial Yjs state')),
          10000
        );
        provider = new HocuspocusProvider({
          url: `ws://127.0.0.1:${syncPort}`,
          name: apiSession.board_id,
          document: clientDoc,
          token: apiSession.owner_token,
          onSynced: () => {
            clearTimeout(timeout);
            resolve();
          },
        });
      });
      await synced;

      lockClient = await pool.connect();
      await lockClient.query('BEGIN');
      lockTransactionOpen = true;
      await lockClient.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`mirro:board-updates:${apiSession.board_id}`]
      );

      const snapshotRequest = app.inject({
        method: 'POST',
        url: `/api/boards/${apiSession.board_id}/snapshots`,
        headers: { authorization: `Bearer ${apiSession.owner_token}` },
        payload: { label: 'Concurrent compaction' },
      });
      await waitForBoardLockWaiters(apiSession.board_id, 1);

      const apiEditRequest = app.inject({
        method: 'POST',
        url: `/api/boards/${apiSession.board_id}/objects`,
        headers: { authorization: `Bearer ${apiSession.owner_token}` },
        payload: { type: 'rect', x: 300, y: 0, w: 180, h: 100, text: 'API during compaction' },
      });
      const websocketObject = createObject(
        clientDoc,
        { type: 'sticky', x: 600, y: 0, w: 200, h: 150, text: 'WebSocket during compaction' },
        'snapshot-race-test'
      );
      await waitForBoardLockWaiters(apiSession.board_id, 3);

      await lockClient.query('COMMIT');
      lockTransactionOpen = false;
      const [snapshotResponse, apiEditResponse] = await Promise.all([
        snapshotRequest,
        apiEditRequest,
      ]);
      expect(snapshotResponse.statusCode).toBe(201);
      expect(apiEditResponse.statusCode).toBe(201);
      const apiObjectId = apiEditResponse.json().id as string;

      const deadline = Date.now() + 15000;
      let recoveredObjects: ReturnType<typeof listObjects> = [];
      let apiCacheReceivedWebsocketEdit = false;
      let syncClientReceivedApiEdit = false;
      while (Date.now() < deadline) {
        const response = await app.inject({
          method: 'GET',
          url: `/api/boards/${apiSession.board_id}/objects`,
          headers: { authorization: `Bearer ${apiSession.owner_token}` },
        });
        recoveredObjects = response.json().objects;
        const clientIds = new Set(listObjects(clientDoc).map((object) => object.id));
        apiCacheReceivedWebsocketEdit = recoveredObjects.some(
          (object: { id: string }) => object.id === websocketObject.id
        );
        syncClientReceivedApiEdit = clientIds.has(apiObjectId);
        if (apiCacheReceivedWebsocketEdit && syncClientReceivedApiEdit) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(apiCacheReceivedWebsocketEdit).toBe(true);
      expect(syncClientReceivedApiEdit).toBe(true);

      await docManager.reconcileFromDatabase(apiSession.board_id);
      await docManager.evict(apiSession.board_id);
      const afterReload = await app.inject({
        method: 'GET',
        url: `/api/boards/${apiSession.board_id}/objects`,
        headers: { authorization: `Bearer ${apiSession.owner_token}` },
      });
      const recoveredIds = afterReload.json().objects.map((object: { id: string }) => object.id);
      expect(recoveredIds).toContain(apiObjectId);
      expect(recoveredIds).toContain(websocketObject.id);
      expect(new Set(recoveredIds).size).toBe(recoveredIds.length);
      expect(listObjects(clientDoc).map((object) => object.id)).toContain(apiObjectId);
    } finally {
      if (lockTransactionOpen && lockClient) await lockClient.query('ROLLBACK');
      lockClient?.release();
      provider?.destroy();
      clientDoc.destroy();
      if (stopSubscriber) await stopSubscriber();
      if (stopPublisher) await stopPublisher();
      await stopApiProcess(syncProcess.child);
    }
  }, 45000);

  it('persists useful terminal AI failures for authenticated job retrieval', async () => {
    const jobId = randomUUID();
    await db.insert(aiJobs).values({
      id: jobId,
      boardId: session.board_id,
      userId: 'regression-test',
      kind: 'diagram',
      status: 'processing',
      input: { prompt: 'A diagram' },
    });

    const reported = await app.inject({
      method: 'PATCH',
      url: `/api/internal/ai/jobs/${jobId}`,
      headers: { authorization: `Bearer ${config.internalServiceToken}` },
      payload: {
        status: 'failed',
        kind: 'diagram',
        error: 'Provider request timed out',
      },
    });
    expect(reported.statusCode).toBe(200);

    const retrieved = await app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/ai/jobs/${jobId}`,
      headers: { authorization: `Bearer ${session.owner_token}` },
    });
    expect(retrieved.statusCode).toBe(200);
    expect(retrieved.json().job).toMatchObject({
      id: jobId,
      status: 'failed',
      error: 'Provider request timed out',
    });
  });

  it('isolates read callbacks from the authoritative document', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const boardId = sessionRes.json().board_id as string;
    const manager = new BoardDocManager();

    await manager.read(boardId, (doc) =>
      createObject(
        doc,
        { type: 'sticky', x: 1, y: 2, w: 200, h: 150, text: 'Read-only clone mutation' },
        'read-test'
      )
    );

    expect(await manager.read(boardId, listObjects)).toHaveLength(0);
    const rows = await pool.query('SELECT id FROM board_updates WHERE board_id = $1', [boardId]);
    expect(rows.rows).toHaveLength(0);
    await manager.evict(boardId);
  });

  it('retries an insert failure with the same operation ID and recovers after eviction', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const boardId = sessionRes.json().board_id as string;
    let failBeforeInsert = true;
    const manager = new BoardDocManager(async (id, operationId, update) => {
      if (failBeforeInsert) {
        failBeforeInsert = false;
        throw new Error('injected failure before commit');
      }
      return persistBoardUpdate(id, operationId, update);
    });

    await expect(
      manager.mutate(boardId, (doc) =>
        createObject(
          doc,
          { type: 'sticky', x: 1, y: 2, w: 200, h: 150, text: 'Retry me' },
          'persistence-test'
        )
      )
    ).rejects.toThrow('persistence is unavailable');

    expect(await manager.read(boardId, listObjects)).toHaveLength(0);
    const beforeRetry = await pool.query(
      'SELECT id FROM board_updates WHERE board_id = $1',
      [boardId]
    );
    expect(beforeRetry.rows).toHaveLength(0);

    await manager.ensureWritable(boardId);
    const persisted = await pool.query(
      'SELECT operation_id, update_data FROM board_updates WHERE board_id = $1',
      [boardId]
    );
    expect(persisted.rows).toHaveLength(1);
    const storedUpdate = new Uint8Array(Buffer.from(persisted.rows[0].update_data, 'base64'));
    expect(persisted.rows[0].operation_id).toBe(
      getBoardUpdateOperationId(boardId, storedUpdate)
    );
    expect(await manager.read(boardId, listObjects)).toContainEqual(
      expect.objectContaining({ text: 'Retry me' })
    );

    await manager.evict(boardId);
    const restartedManager = new BoardDocManager();
    expect(await restartedManager.read(boardId, listObjects)).toContainEqual(
      expect.objectContaining({ text: 'Retry me' })
    );
    await restartedManager.evict(boardId);
  });

  it('retains an update across a database insert failure before commit', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const createdSession = sessionRes.json();
    const boardId = createdSession.board_id as string;
    const functionName = `mirro_fail_insert_${randomUUID().replace(/-/g, '')}`;
    const triggerName = `${functionName}_trigger`;
    await pool.query(`
      CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.board_id = '${boardId.replace(/'/g, "''")}' THEN
          RAISE EXCEPTION 'injected update insert failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER ${triggerName}
      BEFORE INSERT ON board_updates
      FOR EACH ROW EXECUTE FUNCTION ${functionName}();
    `);

    try {
      const postObject = (text: string) =>
        app.inject({
          method: 'POST',
          url: `/api/boards/${boardId}/objects`,
          headers: { authorization: `Bearer ${createdSession.owner_token}` },
          payload: { type: 'sticky', x: 10, y: 10, w: 200, h: 150, text },
        });

      expect((await postObject('Retry after database insert failure')).statusCode).toBe(503);
      const rolledBack = await pool.query(
        'SELECT id FROM board_updates WHERE board_id = $1',
        [boardId]
      );
      expect(rolledBack.rows).toHaveLength(0);

      await pool.query(`DROP TRIGGER ${triggerName} ON board_updates;`);
      await pool.query(`DROP FUNCTION ${functionName}();`);
      expect((await postObject('New write after recovery')).statusCode).toBe(201);

      const persisted = await pool.query(
        'SELECT operation_id FROM board_updates WHERE board_id = $1',
        [boardId]
      );
      expect(persisted.rows).toHaveLength(2);
      expect(new Set(persisted.rows.map((row: { operation_id: string }) => row.operation_id)).size).toBe(2);
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON board_updates;`);
      await pool.query(`DROP FUNCTION IF EXISTS ${functionName}();`);
    }
  });

  it('deduplicates an ambiguous commit when the same update is retried', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const boardId = sessionRes.json().board_id as string;
    let reportAmbiguousOnce = true;
    const manager = new BoardDocManager(async (id, operationId, update) => {
      const result = await persistBoardUpdate(id, operationId, update);
      if (reportAmbiguousOnce) {
        reportAmbiguousOnce = false;
        throw new Error('injected lost commit acknowledgement');
      }
      return result;
    });

    await expect(
      manager.mutate(boardId, (doc) =>
        createObject(
          doc,
          { type: 'sticky', x: 4, y: 5, w: 200, h: 150, text: 'Ambiguous commit' },
          'persistence-test'
        )
      )
    ).rejects.toThrow('persistence is unavailable');

    const afterAmbiguousCommit = await pool.query(
      'SELECT id FROM board_updates WHERE board_id = $1',
      [boardId]
    );
    expect(afterAmbiguousCommit.rows).toHaveLength(1);

    await manager.flush(boardId);
    const afterRetry = await pool.query(
      'SELECT id FROM board_updates WHERE board_id = $1',
      [boardId]
    );
    expect(afterRetry.rows).toHaveLength(1);
    await manager.evict(boardId);
    expect(await manager.read(boardId, listObjects)).toContainEqual(
      expect.objectContaining({ text: 'Ambiguous commit' })
    );
    await manager.evict(boardId);
  });

  it('rolls back a metadata failure and blocks API writes until recovery', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const createdSession = sessionRes.json();
    const boardId = createdSession.board_id as string;
    const functionName = `mirro_fail_metadata_${randomUUID().replace(/-/g, '')}`;
    const triggerName = `${functionName}_trigger`;
    await pool.query(`
      CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = '${boardId.replace(/'/g, "''")}' THEN
          RAISE EXCEPTION 'injected metadata failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER ${triggerName}
      BEFORE UPDATE ON boards
      FOR EACH ROW EXECUTE FUNCTION ${functionName}();
    `);

    try {
      const postObject = (text: string) =>
        app.inject({
          method: 'POST',
          url: `/api/boards/${boardId}/objects`,
          headers: { authorization: `Bearer ${createdSession.owner_token}` },
          payload: { type: 'sticky', x: 10, y: 10, w: 200, h: 150, text },
        });

      expect((await postObject('First uncommitted request')).statusCode).toBe(503);
      expect((await postObject('Must be rejected while unhealthy')).statusCode).toBe(503);
      const failedWrites = await pool.query(
        'SELECT id FROM board_updates WHERE board_id = $1',
        [boardId]
      );
      expect(failedWrites.rows).toHaveLength(0);

      await pool.query(`DROP TRIGGER ${triggerName} ON boards;`);
      await pool.query(`DROP FUNCTION ${functionName}();`);

      expect((await postObject('Retry after recovery')).statusCode).toBe(201);
      await docManager.evict(boardId);
      const recovered = await app.inject({
        method: 'GET',
        url: `/api/boards/${boardId}`,
        headers: { authorization: `Bearer ${createdSession.owner_token}` },
      });
      expect(recovered.json().objects).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ text: 'First uncommitted request' }),
          expect.objectContaining({ text: 'Retry after recovery' }),
        ])
      );
      const durableUpdates = await pool.query(
        'SELECT operation_id FROM board_updates WHERE board_id = $1',
        [boardId]
      );
      expect(durableUpdates.rows).toHaveLength(2);
      expect(new Set(durableUpdates.rows.map((row: { operation_id: string }) => row.operation_id)).size).toBe(2);
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON boards;`);
      await pool.query(`DROP FUNCTION IF EXISTS ${functionName}();`);
    }
  });

  it('serializes concurrent writes and makes concurrent flushes wait for the failure', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const boardId = sessionRes.json().board_id as string;
    let releaseFirst!: () => void;
    let enteredFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      enteredFirst = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstWrite = true;
    let writeAttempts = 0;
    const manager = new BoardDocManager(async (id, operationId, update) => {
      writeAttempts++;
      if (firstWrite) {
        firstWrite = false;
        enteredFirst();
        await firstGate;
        throw new Error('injected concurrent write failure');
      }
      return persistBoardUpdate(id, operationId, update);
    });

    const firstMutation = manager.mutate(boardId, (doc) =>
      createObject(doc, { type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'First' }, 'test')
    );
    await firstStarted;
    const secondMutation = manager.mutate(boardId, (doc) =>
      createObject(doc, { type: 'sticky', x: 1, y: 1, w: 200, h: 150, text: 'Second' }, 'test')
    );
    const flushOne = manager.flush(boardId);
    const flushTwo = manager.flush(boardId);
    let allSettled = false;
    void Promise.allSettled([firstMutation, secondMutation, flushOne, flushTwo]).then(() => {
      allSettled = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(allSettled).toBe(false);

    releaseFirst();
    const failed = await Promise.allSettled([
      firstMutation,
      secondMutation,
      flushOne,
      flushTwo,
    ]);
    expect(failed.every((result) => result.status === 'rejected')).toBe(true);
    expect(writeAttempts).toBe(1);
    expect(await manager.read(boardId, listObjects)).toHaveLength(0);

    await manager.ensureWritable(boardId);
    await manager.mutate(boardId, (doc) =>
      createObject(doc, { type: 'sticky', x: 1, y: 1, w: 200, h: 150, text: 'Second' }, 'test')
    );
    const rows = await pool.query(
      'SELECT operation_id FROM board_updates WHERE board_id = $1',
      [boardId]
    );
    expect(rows.rows).toHaveLength(2);
    expect(new Set(rows.rows.map((row: { operation_id: string }) => row.operation_id)).size).toBe(2);
    await manager.evict(boardId);
    expect(await manager.read(boardId, listObjects)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'First' }),
        expect.objectContaining({ text: 'Second' }),
      ])
    );
    await manager.evict(boardId);
  });

  it('waits to evict a pending document and refuses eviction after a failed write', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const boardId = sessionRes.json().board_id as string;
    let releaseWrite!: () => void;
    let enteredWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      enteredWrite = resolve;
    });
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let failFirst = true;
    let blockFirst = true;
    const manager = new BoardDocManager(async (id, operationId, update) => {
      if (blockFirst) {
        blockFirst = false;
        enteredWrite();
        await writeGate;
      }
      if (failFirst) {
        failFirst = false;
        throw new Error('injected eviction failure');
      }
      return persistBoardUpdate(id, operationId, update);
    });

    const mutation = manager.mutate(boardId, (doc) =>
      createObject(doc, { type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'Eviction' }, 'test')
    );
    await writeStarted;
    let evicted = false;
    const eviction = manager.evict(boardId).then(() => {
      evicted = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(evicted).toBe(false);
    releaseWrite();
    await expect(mutation).rejects.toThrow('persistence is unavailable');
    await expect(eviction).rejects.toThrow('persistence is unavailable');
    expect(evicted).toBe(false);

    await manager.evict(boardId);
    expect(await manager.read(boardId, listObjects)).toContainEqual(
      expect.objectContaining({ text: 'Eviction' })
    );
    await manager.evict(boardId);
  });

  it('recovers pending updates before checkpointing and restoring', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const boardId = sessionRes.json().board_id as string;
    let failFirst = true;
    const manager = new BoardDocManager(async (id, operationId, update) => {
      if (failFirst) {
        failFirst = false;
        throw new Error('injected checkpoint recovery failure');
      }
      return persistBoardUpdate(id, operationId, update);
    });

    await expect(
      manager.mutate(boardId, (doc) =>
        createObject(
          doc,
          { type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'Checkpoint baseline' },
          'test'
        )
      )
    ).rejects.toThrow('persistence is unavailable');

    const checkpoint = await manager.createSnapshot(boardId, 'Recovered checkpoint', 'test');
    const later = await manager.mutate(boardId, (doc) =>
      createObject(
        doc,
        { type: 'rect', x: 300, y: 0, w: 180, h: 100, text: 'Remove on restore' },
        'test'
      )
    );
    expect(later.id).toBeTruthy();

    await manager.restoreSnapshot(boardId, checkpoint.id, 'test');
    await manager.evict(boardId);
    const recovered = await manager.read(boardId, listObjects);
    expect(recovered).toContainEqual(expect.objectContaining({ text: 'Checkpoint baseline' }));
    expect(recovered).not.toContainEqual(expect.objectContaining({ text: 'Remove on restore' }));
    await manager.evict(boardId);
  });

  it('recovers acknowledged updates after a separate API process restart', async () => {
    const apiPort = await findFreePort();
    let hocuspocusPort = await findFreePort();
    while (hocuspocusPort === apiPort) hocuspocusPort = await findFreePort();
    const baseUrl = `http://127.0.0.1:${apiPort}`;
    let firstProcess: ReturnType<typeof startApiProcess> | undefined;
    let restartedProcess: ReturnType<typeof startApiProcess> | undefined;

    try {
      firstProcess = startApiProcess(apiPort, hocuspocusPort);
      await waitForApi(firstProcess.child, baseUrl, firstProcess.output);
      const sessionResponse = await fetch(`${baseUrl}/api/eval/session`, { method: 'POST' });
      expect(sessionResponse.status).toBe(201);
      const session = await sessionResponse.json();
      const auth = { authorization: `Bearer ${session.owner_token}` };

      const createFirst = await fetch(`${baseUrl}/api/boards/${session.board_id}/objects`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'sticky',
          x: 10,
          y: 20,
          w: 200,
          h: 150,
          text: 'Acknowledged before process restart',
        }),
      });
      expect(createFirst.status).toBe(201);
      const firstObject = await createFirst.json();

      const patchFirst = await fetch(
        `${baseUrl}/api/boards/${session.board_id}/objects/${firstObject.id}`,
        {
          method: 'PATCH',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({ x: 90, text: 'Patched before process restart' }),
        }
      );
      expect(patchFirst.status).toBe(200);

      const createSecond = await fetch(`${baseUrl}/api/boards/${session.board_id}/objects`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'rect',
          x: 300,
          y: 400,
          w: 180,
          h: 100,
          text: 'Second acknowledged update',
        }),
      });
      expect(createSecond.status).toBe(201);
      const secondObject = await createSecond.json();

      await stopApiProcess(firstProcess.child);
      firstProcess = undefined;

      restartedProcess = startApiProcess(apiPort, hocuspocusPort);
      await waitForApi(restartedProcess.child, baseUrl, restartedProcess.output);
      const recoveredResponse = await fetch(
        `${baseUrl}/api/boards/${session.board_id}`,
        { headers: auth }
      );
      expect(recoveredResponse.status).toBe(200);
      expect((await recoveredResponse.json()).objects).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: firstObject.id,
            x: 90,
            text: 'Patched before process restart',
          }),
          expect.objectContaining({
            id: secondObject.id,
            text: 'Second acknowledged update',
          }),
        ])
      );
    } finally {
      if (firstProcess) await stopApiProcess(firstProcess.child);
      if (restartedProcess) await stopApiProcess(restartedProcess.child);
    }
  }, 60000);

  it('delivers a committed comment outbox after an API process restart', async () => {
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        name: 'Restart Notification Target',
        email: `restart-notification-${randomUUID()}@example.test`,
        password: 'strong-test-password',
      },
    });
    expect(registration.statusCode).toBe(201);
    const target = registration.json();
    const apiPort = await findFreePort();
    let hocuspocusPort = await findFreePort();
    while (hocuspocusPort === apiPort) hocuspocusPort = await findFreePort();
    const baseUrl = `http://127.0.0.1:${apiPort}`;
    const functionName = `mirro_restart_notification_${randomUUID().replace(/-/g, '')}`;
    const triggerName = `${functionName}_trigger`;
    let firstProcess: ReturnType<typeof startApiProcess> | undefined;
    let restartedProcess: ReturnType<typeof startApiProcess> | undefined;
    let boardId: string | undefined;
    let commentId: string | undefined;

    try {
      firstProcess = startApiProcess(apiPort, hocuspocusPort);
      await waitForApi(firstProcess.child, baseUrl, firstProcess.output);
      const sessionResponse = await fetch(`${baseUrl}/api/eval/session`, { method: 'POST' });
      expect(sessionResponse.status).toBe(201);
      const session = await sessionResponse.json();
      boardId = session.board_id;
      await db.insert(boardMembers).values({
        boardId,
        userId: target.user.id,
        role: 'COMMENTER',
      });

      await pool.query(`
        CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.board_id = '${boardId.replace(/'/g, "''")}' THEN
            RAISE EXCEPTION 'injected pending-notification failure';
          END IF;
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER ${triggerName}
        BEFORE INSERT ON notifications
        FOR EACH ROW EXECUTE FUNCTION ${functionName}();
      `);

      const idempotencyKey = randomUUID();
      const posted = await fetch(`${baseUrl}/api/boards/${boardId}/comments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.commenter_token}`,
          'content-type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          text: 'Comment pending durable notification',
          mentionedUserIds: [target.user.id],
        }),
      });
      expect(posted.status).toBe(201);
      const comment = (await posted.json()).comment;
      commentId = comment.id;
      const pending = await pool.query(
        'SELECT idempotency_key FROM notification_outbox WHERE comment_id = $1 AND delivered_at IS NULL',
        [commentId]
      );
      expect(pending.rows).toHaveLength(1);
      const noNotificationYet = await pool.query(
        'SELECT id FROM notifications WHERE comment_id = $1',
        [commentId]
      );
      expect(noNotificationYet.rows).toHaveLength(0);

      await stopApiProcess(firstProcess.child);
      firstProcess = undefined;
      await pool.query(`DROP TRIGGER ${triggerName} ON notifications`);
      await pool.query(`DROP FUNCTION ${functionName}()`);

      restartedProcess = startApiProcess(apiPort, hocuspocusPort);
      await waitForApi(restartedProcess.child, baseUrl, restartedProcess.output);
      let delivered: Array<{ id: string; commentId: string; readAt: string | null }> = [];
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline && delivered.length === 0) {
        const response = await fetch(`${baseUrl}/api/notifications`, {
          headers: { authorization: `Bearer ${target.token}` },
        });
        expect(response.status).toBe(200);
        delivered = (await response.json()).notifications.filter(
          (notification: { commentId: string }) => notification.commentId === commentId
        );
        if (delivered.length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(delivered).toHaveLength(1);
      expect(delivered[0].readAt).toBeNull();

      const duplicate = await fetch(`${baseUrl}/api/boards/${boardId}/comments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.commenter_token}`,
          'content-type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          text: 'Comment pending durable notification',
          mentionedUserIds: [target.user.id],
        }),
      });
      expect(duplicate.status).toBe(201);
      expect((await duplicate.json()).comment.id).toBe(commentId);
      const noDuplicate = await pool.query(
        'SELECT id FROM notifications WHERE comment_id = $1',
        [commentId]
      );
      expect(noDuplicate.rows).toHaveLength(1);
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON notifications`);
      await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      if (firstProcess) await stopApiProcess(firstProcess.child);
      if (restartedProcess) await stopApiProcess(restartedProcess.child);
    }
  }, 60000);

  it('rejects WebSocket updates before Hocuspocus applies them while unhealthy', async () => {
    const sessionRes = await app.inject({ method: 'POST', url: '/api/eval/session' });
    const boardId = sessionRes.json().board_id as string;
    let failWrites = true;
    const manager = new BoardDocManager(async (id, operationId, update) => {
      if (failWrites) throw new Error('injected WebSocket persistence failure');
      return persistBoardUpdate(id, operationId, update);
    });
    await expect(
      manager.mutate(boardId, (doc) =>
        createObject(doc, { type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'Queued API update' }, 'test')
      )
    ).rejects.toThrow('persistence is unavailable');

    const clientDoc = createBoardDoc();
    let clientUpdate = new Uint8Array();
    clientDoc.on('update', (update: Uint8Array) => {
      clientUpdate = update;
    });
    createObject(
      clientDoc,
      { type: 'sticky', x: 400, y: 0, w: 200, h: 150, text: 'WebSocket update' },
      'client'
    );

    const payload = {
      documentName: boardId,
      update: encodeSyncUpdate(boardId, clientUpdate),
      connection: { context: { user: { role: 'EDITOR' } }, readOnly: false },
    };
    await gateIncomingMessage(manager, payload);
    expect(payload.connection.readOnly).toBe(true);
    expect(await manager.read(boardId, listObjects)).toHaveLength(0);

    failWrites = false;
    await gateIncomingMessage(manager, payload);
    expect(payload.connection.readOnly).toBe(false);
    expect(await manager.read(boardId, listObjects)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'Queued API update' }),
        expect.objectContaining({ text: 'WebSocket update' }),
      ])
    );
    const rows = await pool.query(
      'SELECT operation_id FROM board_updates WHERE board_id = $1',
      [boardId]
    );
    expect(rows.rows).toHaveLength(2);
    clientDoc.destroy();
    await manager.evict(boardId);
  });
});
