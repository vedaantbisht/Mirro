export interface AiJobData {
  jobId: string;
  boardId: string;
  kind: 'cluster' | 'diagram' | 'summary';
  input: Record<string, unknown>;
}

export interface AiJobStatusPayload {
  status: 'processing' | 'completed' | 'failed';
  kind: AiJobData['kind'];
  result?: unknown;
  error?: string;
}

export type AiJobReporter = (jobId: string, payload: AiJobStatusPayload) => Promise<void>;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export async function runAiJob(
  data: AiJobData,
  report: AiJobReporter,
  generate: () => Promise<unknown>,
  logger: Pick<Console, 'error'> = console
) {
  try {
    await report(data.jobId, { status: 'processing', kind: data.kind });
    const result = await generate();
    await report(data.jobId, { status: 'completed', kind: data.kind, result });
    return { ok: true };
  } catch (error) {
    const message = errorMessage(error).slice(0, 2000) || 'Unknown AI job failure';
    try {
      await report(data.jobId, { status: 'failed', kind: data.kind, error: message });
    } catch (reportError) {
      logger.error(`[worker] Unable to persist failed status for AI job ${data.jobId}:`, reportError);
    }
    throw error;
  }
}

export async function reportTerminalFailure(
  data: AiJobData,
  error: unknown,
  report: AiJobReporter,
  logger: Pick<Console, 'error'> = console
) {
  const message = errorMessage(error).slice(0, 2000) || 'Unknown AI job failure';
  try {
    await report(data.jobId, { status: 'failed', kind: data.kind, error: message });
  } catch (reportError) {
    logger.error(`[worker] Unable to persist terminal failure for AI job ${data.jobId}:`, reportError);
  }
}
