import type { QueryResultRow } from 'pg';
import { pool } from '../database/client.js';

interface PendingNotification extends QueryResultRow {
  idempotency_key: string;
  notification_id: string;
  user_id: string;
  board_id: string;
  comment_id: string;
  object_id: string | null;
  actor_id: string;
  actor_name: string;
  preview: string;
  created_at: Date;
}

export async function dispatchPendingNotifications(limit = 100): Promise<number> {
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    const pending = await client.query<PendingNotification>(
      `SELECT idempotency_key, notification_id, user_id, board_id, comment_id,
              object_id, actor_id, actor_name, preview, created_at
       FROM notification_outbox
       WHERE delivered_at IS NULL
       ORDER BY created_at, idempotency_key
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit]
    );

    for (const notification of pending.rows) {
      await client.query(
        `INSERT INTO notifications (
           id, idempotency_key, user_id, board_id, comment_id, object_id,
           actor_id, actor_name, preview, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          notification.notification_id,
          notification.idempotency_key,
          notification.user_id,
          notification.board_id,
          notification.comment_id,
          notification.object_id,
          notification.actor_id,
          notification.actor_name,
          notification.preview,
          notification.created_at,
        ]
      );
      await client.query(
        `UPDATE notification_outbox
         SET delivered_at = NOW()
         WHERE idempotency_key = $1 AND delivered_at IS NULL`,
        [notification.idempotency_key]
      );
    }

    await client.query('COMMIT');
    transactionOpen = false;
    return pending.rowCount ?? 0;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('[notifications] outbox rollback failed:', rollbackError);
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

export function startNotificationOutboxWorker(intervalMs = 1000): () => Promise<void> {
  let stopping = false;
  let active: Promise<void> | null = null;

  const drain = (): Promise<void> => {
    if (stopping) return Promise.resolve();
    if (active) return active;

    active = dispatchPendingNotifications()
      .then(() => undefined)
      .catch((error: unknown) => {
        console.error('[notifications] outbox delivery deferred:', error);
      })
      .finally(() => {
        active = null;
      });
    return active;
  };

  const timer = setInterval(() => {
    void drain();
  }, intervalMs);
  timer.unref();
  void drain();

  return async () => {
    stopping = true;
    clearInterval(timer);
    await active;
  };
}
