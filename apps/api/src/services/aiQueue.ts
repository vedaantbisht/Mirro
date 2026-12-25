import { Queue } from 'bullmq';
import { config } from '../config.js';

export const AI_QUEUE_NAME = 'mirro-ai';

export interface AiQueueJobPayload {
  jobId: string;
  boardId: string;
  kind: 'cluster' | 'diagram' | 'summary';
  input: unknown;
}

let aiQueue: Queue<AiQueueJobPayload> | null = null;

export function getAiQueue(): Queue<AiQueueJobPayload> {
  if (!aiQueue) {
    aiQueue = new Queue<AiQueueJobPayload>(AI_QUEUE_NAME, {
      connection: {
        url: config.redisUrl,
        maxRetriesPerRequest: null,
        enableOfflineQueue: false,
      },
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    });
  }
  return aiQueue;
}

export async function enqueueAiJob(payload: AiQueueJobPayload): Promise<boolean> {
  try {
    const queue = getAiQueue();
    await queue.add(payload.kind, payload, { jobId: payload.jobId });
    return true;
  } catch (err) {
    console.warn('[aiQueue] Redis unavailable; could not enqueue job:', (err as Error).message);
    return false;
  }
}
