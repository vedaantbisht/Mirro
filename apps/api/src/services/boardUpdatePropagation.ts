import Redis from 'ioredis';
import { config } from '../config.js';
import { docManager, type BoardDocManager } from './docManager.js';

export const BOARD_UPDATE_CHANNEL = 'mirro:board-updates';
const RECONCILE_INTERVAL_MS = 2000;

interface BoardUpdateNotice {
  boardId: string;
  updateId: number;
}

export function startBoardUpdatePublisher(manager: BoardDocManager = docManager): () => Promise<void> {
  const publisher = new Redis(config.redisUrl, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
  publisher.on('error', (error) => {
    console.warn('[board-updates] Redis publisher error:', error.message);
  });

  manager.setUpdateNotifier(async (boardId, updateId) => {
    const notice: BoardUpdateNotice = { boardId, updateId };
    await publisher.publish(BOARD_UPDATE_CHANNEL, JSON.stringify(notice));
  });

  return async () => {
    manager.setUpdateNotifier(null);
    if (publisher.status === 'ready') {
      await publisher.quit();
    } else {
      publisher.disconnect();
    }
  };
}

export function startBoardUpdateSubscriber(
  manager: BoardDocManager = docManager,
  activeBoardIds: () => Iterable<string> = () => []
): () => Promise<void> {
  const subscriber = new Redis(config.redisUrl, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
  subscriber.on('error', (error) => {
    console.warn('[board-updates] Redis subscriber error:', error.message);
  });

  let activeReconciliation: Promise<void> | null = null;
  const reconcileBoard = async (boardId: string) => {
    try {
      await manager.reconcileFromDatabase(boardId);
    } catch (error) {
      console.error(`[board-updates] Unable to reconcile board ${boardId}:`, error);
    }
  };
  const reconcileActiveBoards = () => {
    if (activeReconciliation) return activeReconciliation;
    const current = Promise.all(
      [...new Set(activeBoardIds())].map((boardId) => reconcileBoard(boardId))
    ).then(() => undefined);
    activeReconciliation = current;
    void current.finally(() => {
      if (activeReconciliation === current) activeReconciliation = null;
    });
    return current;
  };
  const activeBoardIdSet = () => new Set(activeBoardIds());

  const subscribe = () => {
    void subscriber
      .subscribe(BOARD_UPDATE_CHANNEL)
      .then(() => {
        console.log('[board-updates] Redis subscriber ready');
        return reconcileActiveBoards();
      })
      .catch((error: unknown) => {
        console.error('[board-updates] Redis subscription failed:', error);
      });
  };
  subscriber.on('ready', subscribe);
  subscriber.on('message', (channel, message) => {
    if (channel !== BOARD_UPDATE_CHANNEL) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch (error) {
      console.warn('[board-updates] Ignoring malformed Redis notice:', error);
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) {
      console.warn('[board-updates] Ignoring invalid Redis notice');
      return;
    }
    const notice = parsed as Partial<BoardUpdateNotice>;
    if (
      typeof notice.boardId !== 'string' ||
      notice.boardId.length === 0 ||
      !Number.isSafeInteger(notice.updateId)
    ) {
      console.warn('[board-updates] Ignoring invalid Redis notice');
      return;
    }
    if (activeBoardIdSet().has(notice.boardId)) {
      void reconcileBoard(notice.boardId);
    }
  });

  const reconciliationTimer = setInterval(() => {
    void reconcileActiveBoards();
  }, RECONCILE_INTERVAL_MS);
  reconciliationTimer.unref();
  if (subscriber.status === 'ready') subscribe();

  return async () => {
    clearInterval(reconciliationTimer);
    if (subscriber.status === 'ready') {
      await subscriber.quit();
    } else {
      subscriber.disconnect();
    }
  };
}
