import { describe, expect, it, vi } from 'vitest';
import {
  reportTerminalFailure,
  runAiJob,
  type AiJobData,
  type AiJobStatusPayload,
} from '../apps/worker/src/aiJobRunner.js';

const job: AiJobData = {
  jobId: 'job-1',
  boardId: 'board-1',
  kind: 'diagram',
  input: {},
};

describe('AI worker status reporting', () => {
  it('records useful failed status when generation fails', async () => {
    const reported: AiJobStatusPayload[] = [];
    const report = async (_jobId: string, payload: AiJobStatusPayload) => {
      reported.push(payload);
    };

    await expect(
      runAiJob(job, report, async () => {
        throw new Error('Provider request timed out');
      })
    ).rejects.toThrow('Provider request timed out');

    expect(reported).toEqual([
      { status: 'processing', kind: 'diagram' },
      { status: 'failed', kind: 'diagram', error: 'Provider request timed out' },
    ]);
  });

  it('attempts to persist failed status when the processing update itself fails', async () => {
    const reported: AiJobStatusPayload[] = [];
    const report = async (_jobId: string, payload: AiJobStatusPayload) => {
      reported.push(payload);
      if (payload.status === 'processing') throw new Error('API unavailable');
    };

    await expect(runAiJob(job, report, async () => ({ result: true }))).rejects.toThrow('API unavailable');
    expect(reported.map((payload) => payload.status)).toEqual(['processing', 'failed']);
    expect(reported[1]).toMatchObject({ error: 'API unavailable' });
  });

  it('retries terminal failure status reporting and logs persistence errors', async () => {
    const report = vi.fn(async () => {
      throw new Error('API unavailable');
    });
    const logger = { error: vi.fn() };

    await reportTerminalFailure(job, new Error('Worker retries exhausted'), report, logger);

    expect(report).toHaveBeenCalledWith(job.jobId, {
      status: 'failed',
      kind: 'diagram',
      error: 'Worker retries exhausted',
    });
    expect(logger.error).toHaveBeenCalledOnce();
  });
});
