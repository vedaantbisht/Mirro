import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { asc, desc, eq, gt, and, lte } from 'drizzle-orm';
import {
  createBoardDoc,
  generateId,
  listObjects,
  restoreSnapshotState,
} from '@mirro/board-model';
import { db } from '../database/client.js';
import {
  boardSnapshots,
  boardUpdateReceipts,
  boardUpdates,
  boards,
  notificationOutbox,
} from '../database/schema.js';

type ExternalBroadcastFn = (boardId: string, update: Uint8Array) => void;
type NotificationOutboxEntry = typeof notificationOutbox.$inferInsert;

export interface PersistedUpdateResult {
  id: number;
  inserted: boolean;
}

export type BoardUpdateWriter = (
  boardId: string,
  operationId: string,
  update: Uint8Array,
  outboxEntries?: readonly NotificationOutboxEntry[]
) => Promise<PersistedUpdateResult>;

interface PendingUpdate {
  operationId: string;
  update: Uint8Array;
  notificationOutbox: Map<string, NotificationOutboxEntry>;
}

interface ManagedDoc {
  doc: Y.Doc;
  lastUpdateId: number;
  pendingUpdates: Map<string, PendingUpdate>;
  activeFlush: Promise<void> | null;
  persistenceError: Error | null;
  evicting: boolean;
  updatesSinceSnapshot: number;
  snapshotTimer?: NodeJS.Timeout;
}

const ORIGIN_DB_LOAD = 'mirro-db-load';
const ORIGIN_DURABLE_UPDATE = 'mirro-durable-update';

export class BoardPersistenceUnavailableError extends Error {
  readonly statusCode = 503;

  constructor(boardId: string, cause: Error) {
    super(`Board ${boardId} persistence is unavailable`, { cause });
    this.name = 'BoardPersistenceUnavailableError';
  }
}

export function getBoardUpdateOperationId(boardId: string, update: Uint8Array): string {
  return createHash('sha256')
    .update(boardId)
    .update('\0')
    .update(update)
    .digest('hex');
}

export async function persistBoardUpdate(
  boardId: string,
  operationId: string,
  update: Uint8Array,
  outboxEntries: readonly NotificationOutboxEntry[] = []
): Promise<PersistedUpdateResult> {
  const encoded = Buffer.from(update).toString('base64');
  return db.transaction(async (tx) => {
    const persistOutbox = async () => {
      if (outboxEntries.length === 0) return;
      await tx
        .insert(notificationOutbox)
        .values([...outboxEntries])
        .onConflictDoNothing({ target: notificationOutbox.idempotencyKey });
    };

    const receipt = await tx
      .select({ id: boardUpdateReceipts.updateId })
      .from(boardUpdateReceipts)
      .where(eq(boardUpdateReceipts.operationId, operationId))
      .limit(1);
    if (receipt.length > 0) {
      await persistOutbox();
      return { id: receipt[0].id, inserted: false };
    }

    const inserted = await tx
      .insert(boardUpdates)
      .values({ boardId, operationId, updateData: encoded })
      .onConflictDoNothing({ target: boardUpdates.operationId })
      .returning({ id: boardUpdates.id });

    if (inserted.length === 0) {
      const existing = await tx
        .select({ id: boardUpdates.id })
        .from(boardUpdates)
        .where(eq(boardUpdates.operationId, operationId))
        .limit(1);
      if (existing.length > 0) {
        await tx
          .insert(boardUpdateReceipts)
          .values({ operationId, boardId, updateId: existing[0].id })
          .onConflictDoNothing({ target: boardUpdateReceipts.operationId });
        await persistOutbox();
        return { id: existing[0].id, inserted: false };
      }
      const racedReceipt = await tx
        .select({ id: boardUpdateReceipts.updateId })
        .from(boardUpdateReceipts)
        .where(eq(boardUpdateReceipts.operationId, operationId))
        .limit(1);
      if (racedReceipt.length === 0) {
        throw new Error(`Could not resolve persisted board update ${operationId}`);
      }
      await persistOutbox();
      return { id: racedReceipt[0].id, inserted: false };
    }

    const updateId = inserted[0].id;
    await tx.insert(boardUpdateReceipts).values({ operationId, boardId, updateId });
    await persistOutbox();
    await tx
      .update(boards)
      .set({ updatedAt: new Date() })
      .where(eq(boards.id, boardId));

    return { id: updateId, inserted: true };
  });
}

export class BoardDocManager {
  private cache = new Map<string, ManagedDoc>();
  private loading = new Map<string, Promise<ManagedDoc>>();
  private broadcastFn: ExternalBroadcastFn | null = null;

  constructor(private readonly updateWriter: BoardUpdateWriter = persistBoardUpdate) {}

  setBroadcaster(fn: ExternalBroadcastFn | null): void {
    this.broadcastFn = fn;
  }

  async read<T>(boardId: string, reader: (doc: Y.Doc) => T): Promise<T> {
    const managed = await this.getManaged(boardId);
    const readDoc = createBoardDoc();
    try {
      Y.applyUpdate(readDoc, Y.encodeStateAsUpdate(managed.doc), ORIGIN_DB_LOAD);
      return await reader(readDoc);
    } finally {
      readDoc.destroy();
    }
  }

  private async getManaged(boardId: string): Promise<ManagedDoc> {
    const existing = this.cache.get(boardId);
    if (existing) return existing;

    const inflight = this.loading.get(boardId);
    if (inflight) return inflight;

    const promise = this.loadFromDatabase(boardId).finally(() => {
      this.loading.delete(boardId);
    });
    this.loading.set(boardId, promise);
    return promise;
  }

  private async loadFromDatabase(boardId: string): Promise<ManagedDoc> {
    const doc = createBoardDoc();
    let lastUpdateId = 0;

    const snapshots = await db
      .select()
      .from(boardSnapshots)
      .where(eq(boardSnapshots.boardId, boardId))
      .orderBy(desc(boardSnapshots.lastUpdateId), desc(boardSnapshots.createdAt))
      .limit(1);

    if (snapshots.length > 0) {
      const snap = snapshots[0];
      const buf = Buffer.from(snap.stateData, 'base64');
      Y.applyUpdate(doc, new Uint8Array(buf), ORIGIN_DB_LOAD);
      lastUpdateId = snap.lastUpdateId ?? 0;
    }

    const updates = await db
      .select()
      .from(boardUpdates)
      .where(
        lastUpdateId > 0
          ? and(eq(boardUpdates.boardId, boardId), gt(boardUpdates.id, lastUpdateId))
          : eq(boardUpdates.boardId, boardId)
      )
      .orderBy(asc(boardUpdates.id));

    if (updates.length > 0) {
      const mergedUpdate = Y.mergeUpdates(
        updates.map((row) => new Uint8Array(Buffer.from(row.updateData, 'base64')))
      );
      Y.applyUpdate(doc, mergedUpdate, ORIGIN_DB_LOAD);
      for (const row of updates) {
        if (row.id > lastUpdateId) lastUpdateId = row.id;
      }
    }

    const managed: ManagedDoc = {
      doc,
      lastUpdateId,
      pendingUpdates: new Map(),
      activeFlush: null,
      persistenceError: null,
      evicting: false,
      updatesSinceSnapshot: updates.length,
    };

    this.cache.set(boardId, managed);
    return managed;
  }

  private operationId(boardId: string, update: Uint8Array): string {
    return getBoardUpdateOperationId(boardId, update);
  }

  private queueBoardUpdate(
    boardId: string,
    managed: ManagedDoc,
    update: Uint8Array,
    outboxEntries: readonly NotificationOutboxEntry[] = []
  ): string {
    const operationId = this.operationId(boardId, update);
    const existing = managed.pendingUpdates.get(operationId);
    if (existing) {
      for (const entry of outboxEntries) {
        existing.notificationOutbox.set(entry.idempotencyKey, entry);
      }
      return operationId;
    }

    managed.pendingUpdates.set(operationId, {
      operationId,
      update: new Uint8Array(update),
      notificationOutbox: new Map(
        outboxEntries.map((entry) => [entry.idempotencyKey, entry])
      ),
    });
    return operationId;
  }

  private async drainPending(boardId: string, managed: ManagedDoc): Promise<void> {
    while (managed.pendingUpdates.size > 0) {
      const operation = managed.pendingUpdates.values().next().value as PendingUpdate;
      try {
        const persisted = await this.updateWriter(
          boardId,
          operation.operationId,
          operation.update,
          [...operation.notificationOutbox.values()]
        );
        managed.lastUpdateId = Math.max(managed.lastUpdateId, persisted.id);
        managed.updatesSinceSnapshot++;

        Y.applyUpdate(managed.doc, operation.update, ORIGIN_DURABLE_UPDATE);
        this.broadcastFn?.(boardId, operation.update);

        managed.pendingUpdates.delete(operation.operationId);
        this.scheduleAutomaticSnapshot(boardId, managed);
      } catch (err) {
        managed.persistenceError =
          err instanceof Error ? err : new Error(`Unknown persistence failure: ${String(err)}`);
        throw new BoardPersistenceUnavailableError(boardId, managed.persistenceError);
      }
    }

    managed.persistenceError = null;
  }

  private scheduleAutomaticSnapshot(boardId: string, managed: ManagedDoc): void {
    if (managed.updatesSinceSnapshot < 50 || managed.snapshotTimer) return;
    managed.snapshotTimer = setTimeout(() => {
      managed.snapshotTimer = undefined;
      this.createSnapshot(boardId, 'Auto checkpoint', 'system').catch((err) => {
        console.error('[docManager] auto-snapshot failed:', err);
      });
    }, 5000);
  }

  private startFlush(boardId: string, managed: ManagedDoc): Promise<void> {
    if (!managed.activeFlush) {
      const flushing = this.drainPending(boardId, managed);
      managed.activeFlush = flushing;
      void flushing.then(
        () => {
          if (managed.activeFlush === flushing) managed.activeFlush = null;
        },
        () => {
          if (managed.activeFlush === flushing) managed.activeFlush = null;
        }
      );
    }
    return managed.activeFlush;
  }

  private async flushManaged(boardId: string, managed: ManagedDoc): Promise<void> {
    while (managed.pendingUpdates.size > 0) {
      try {
        await this.startFlush(boardId, managed);
      } catch {
        const cause = managed.persistenceError ?? new Error('Unknown persistence failure');
        throw new BoardPersistenceUnavailableError(boardId, cause);
      }
    }

    if (managed.persistenceError) {
      throw new BoardPersistenceUnavailableError(boardId, managed.persistenceError);
    }
  }

  async ensureWritable(boardId: string): Promise<void> {
    const managed = await this.getManaged(boardId);
    this.assertNotEvicting(boardId, managed);
    if (managed.pendingUpdates.size > 0 || managed.persistenceError) {
      await this.flushManaged(boardId, managed);
    }
  }

  private assertNotEvicting(boardId: string, managed: ManagedDoc): void {
    if (managed.evicting) {
      throw new BoardPersistenceUnavailableError(
        boardId,
        new Error('Board document is being evicted')
      );
    }
  }

  async mutate<T>(
    boardId: string,
    mutation: (doc: Y.Doc) => T,
    notificationOutboxForResult?: (result: T) => readonly NotificationOutboxEntry[]
  ): Promise<T> {
    const managed = await this.getManaged(boardId);
    this.assertNotEvicting(boardId, managed);
    await this.ensureWritable(boardId);
    this.assertNotEvicting(boardId, managed);

    const workingDoc = createBoardDoc();
    try {
      Y.applyUpdate(workingDoc, Y.encodeStateAsUpdate(managed.doc), ORIGIN_DB_LOAD);
      const stateVector = Y.encodeStateVector(workingDoc);
      const result = mutation(workingDoc);
      const update = Y.encodeStateAsUpdate(workingDoc, stateVector);
      const decoded = Y.decodeUpdate(update);
      if (decoded.structs.length === 0 && decoded.ds.clients.size === 0) return result;

      this.queueBoardUpdate(
        boardId,
        managed,
        update,
        notificationOutboxForResult?.(result)
      );
      await this.flushManaged(boardId, managed);
      return result;
    } finally {
      workingDoc.destroy();
    }
  }

  async acceptIncomingUpdate(boardId: string, update: Uint8Array): Promise<void> {
    const decoded = Y.decodeUpdate(update);
    if (decoded.structs.length === 0 && decoded.ds.clients.size === 0) return;
    const managed = await this.getManaged(boardId);
    this.assertNotEvicting(boardId, managed);
    await this.ensureWritable(boardId);
    this.assertNotEvicting(boardId, managed);
    this.queueBoardUpdate(boardId, managed, update);
    await this.flushManaged(boardId, managed);
  }

  async applyRemoteUpdate(boardId: string, update: Uint8Array): Promise<void> {
    const managed = await this.getManaged(boardId);
    Y.applyUpdate(managed.doc, update, ORIGIN_DURABLE_UPDATE);
  }

  async flush(boardId: string): Promise<void> {
    const managed = this.cache.get(boardId) ?? (await this.loading.get(boardId));
    if (!managed) return;
    await this.flushManaged(boardId, managed);
  }

  async encodeState(boardId: string): Promise<Uint8Array> {
    const managed = await this.getManaged(boardId);
    return Y.encodeStateAsUpdate(managed.doc);
  }

  async createSnapshot(
    boardId: string,
    label: string,
    createdBy: string
  ): Promise<{ id: string; label: string; objectCount: number; createdAt: string }> {
    const managed = await this.getManaged(boardId);
    this.assertNotEvicting(boardId, managed);
    await this.flushManaged(boardId, managed);
    this.assertNotEvicting(boardId, managed);

    const snapshotLastUpdateId = managed.lastUpdateId;
    const updatesCovered = managed.updatesSinceSnapshot;
    const state = Y.encodeStateAsUpdate(managed.doc);
    const objectCount = listObjects(managed.doc).length;
    const id = generateId('snap');
    const createdAt = new Date();

    await db.transaction(async (tx) => {
      await tx.insert(boardSnapshots).values({
        id,
        boardId,
        label,
        stateData: Buffer.from(state).toString('base64'),
        lastUpdateId: snapshotLastUpdateId,
        objectCount,
        createdBy,
        createdAt,
      });
      if (snapshotLastUpdateId > 0) {
        await tx
          .delete(boardUpdates)
          .where(and(eq(boardUpdates.boardId, boardId), lte(boardUpdates.id, snapshotLastUpdateId)));
      }
    });

    managed.updatesSinceSnapshot = Math.max(0, managed.updatesSinceSnapshot - updatesCovered);
    return { id, label, objectCount, createdAt: createdAt.toISOString() };
  }

  async listSnapshots(boardId: string) {
    return db
      .select({
        id: boardSnapshots.id,
        label: boardSnapshots.label,
        objectCount: boardSnapshots.objectCount,
        createdBy: boardSnapshots.createdBy,
        createdAt: boardSnapshots.createdAt,
      })
      .from(boardSnapshots)
      .where(eq(boardSnapshots.boardId, boardId))
      .orderBy(desc(boardSnapshots.createdAt));
  }

  async restoreSnapshot(
    boardId: string,
    snapshotId: string,
    actorId: string
  ): Promise<{ added: number; updated: number; removed: number }> {
    const managed = await this.getManaged(boardId);
    this.assertNotEvicting(boardId, managed);
    await this.flushManaged(boardId, managed);
    this.assertNotEvicting(boardId, managed);
    const restoreStartedState = Y.encodeStateAsUpdate(managed.doc);

    const rows = await db
      .select()
      .from(boardSnapshots)
      .where(and(eq(boardSnapshots.id, snapshotId), eq(boardSnapshots.boardId, boardId)))
      .limit(1);

    if (rows.length === 0) {
      throw new Error('SNAPSHOT_NOT_FOUND');
    }

    await this.createSnapshot(boardId, 'Before restore checkpoint', actorId);

    const targetState = new Uint8Array(Buffer.from(rows[0].stateData, 'base64'));
    return this.mutate(boardId, (doc) =>
      restoreSnapshotState(doc, targetState, 'snapshot-restore', restoreStartedState)
    );
  }

  async evict(boardId: string): Promise<void> {
    const managed = this.cache.get(boardId) ?? (await this.loading.get(boardId));
    if (!managed) return;

    this.assertNotEvicting(boardId, managed);
    managed.evicting = true;
    try {
      await this.flushManaged(boardId, managed);
      if (this.cache.get(boardId) !== managed) return;
      if (managed.snapshotTimer) clearTimeout(managed.snapshotTimer);
      managed.doc.destroy();
      this.cache.delete(boardId);
    } catch (err) {
      managed.evicting = false;
      throw err;
    }
  }
}

export const docManager = new BoardDocManager();
