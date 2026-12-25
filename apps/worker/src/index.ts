import './loadEnv.js';
import { Worker, type Job } from 'bullmq';
import {
  geminiClusterNotes,
  geminiGenerateDiagram,
  geminiSummarizeBoard,
  mockClusterNotes,
  mockGenerateDiagram,
  mockSummarizeBoard,
  type NoteInput,
  type SummaryCommentInput,
  type SummaryObjectInput,
} from './aiProviders.js';
import { reportTerminalFailure, runAiJob, type AiJobData } from './aiJobRunner.js';
import { workerConfig } from './config.js';

async function reportJob(
  jobId: string,
  payload: { status: 'processing' | 'completed' | 'failed'; kind?: string; result?: unknown; error?: string }
) {
  const res = await fetch(`${workerConfig.apiUrl}/api/internal/ai/jobs/${encodeURIComponent(jobId)}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${workerConfig.internalServiceToken}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Failed to report job ${jobId}: HTTP ${res.status} ${body}`);
  }
}

async function processAiJob(job: Job<AiJobData>) {
  const { kind, input } = job.data;
  const useGemini =
    workerConfig.aiProvider === 'gemini' &&
    workerConfig.geminiApiKey.length > 0 &&
    !workerConfig.geminiApiKey.startsWith('REPLACE_');

  const result = await runAiJob(job.data, reportJob, async () => {
    if (kind === 'cluster') {
      const notes = (input.notes as NoteInput[]) ?? [];
      return useGemini
        ? await geminiClusterNotes(notes, workerConfig.geminiApiKey, workerConfig.geminiModel)
        : mockClusterNotes(notes);
    } else if (kind === 'diagram') {
      const prompt = String(input.prompt ?? '');
      return useGemini
        ? await geminiGenerateDiagram(prompt, workerConfig.geminiApiKey, workerConfig.geminiModel)
        : mockGenerateDiagram(prompt);
    } else if (kind === 'summary') {
      const objects = (input.objects as SummaryObjectInput[]) ?? [];
      const comments = (input.comments as SummaryCommentInput[]) ?? [];
      return useGemini
        ? await geminiSummarizeBoard(objects, comments, workerConfig.geminiApiKey, workerConfig.geminiModel)
        : mockSummarizeBoard(objects, comments);
    }
    throw new Error(`Unknown AI job kind: ${String(kind)}`);
  });
  return { ...result, provider: useGemini ? 'gemini' : 'mock' };
}

const worker = new Worker<AiJobData>('mirro-ai', processAiJob, {
  connection: { url: workerConfig.redisUrl, maxRetriesPerRequest: null },
  concurrency: 4,
});

worker.on('ready', () => {
  const activeProvider =
    workerConfig.aiProvider === 'gemini' &&
    workerConfig.geminiApiKey.length > 0 &&
    !workerConfig.geminiApiKey.startsWith('REPLACE_')
      ? 'gemini'
      : 'mock';
  console.log(`MIRRO AI Worker ready (queue=mirro-ai, provider=${activeProvider})`);
});

worker.on('failed', (job, err) => {
  console.error(`[worker] Job ${job?.id} failed:`, err.message);
  if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
  void reportTerminalFailure(job.data, err, reportJob);
});

const shutdown = async () => {
  await worker.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
