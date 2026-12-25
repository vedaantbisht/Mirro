import { requireProductionSecret } from '@mirro/shared';

const DEVELOPMENT_INTERNAL_TOKEN = 'dev-only-internal-worker-token-set-in-env';

export function loadWorkerConfig(env: Record<string, string | undefined> = process.env) {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const internalServiceToken =
    nodeEnv === 'production'
      ? requireProductionSecret('INTERNAL_SERVICE_TOKEN', env.INTERNAL_SERVICE_TOKEN, [
          DEVELOPMENT_INTERNAL_TOKEN,
        ])
      : (env.INTERNAL_SERVICE_TOKEN ?? DEVELOPMENT_INTERNAL_TOKEN);

  return {
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    apiUrl: env.API_URL ?? 'http://localhost:4000',
    internalServiceToken,
    aiProvider: (env.AI_PROVIDER ?? 'mock').toLowerCase(),
    geminiApiKey: env.GEMINI_API_KEY ?? '',
    geminiModel: env.GEMINI_MODEL ?? 'gemini-2.0-flash',
  } as const;
}

export const workerConfig = loadWorkerConfig();
