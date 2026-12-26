import { isCorsOriginAllowed, requireProductionSecret } from '@mirro/shared';

const DEVELOPMENT_JWT_SECRET = 'dev-only-ephemeral-jwt-secret-set-JWT_SECRET-in-env';
const DEVELOPMENT_INTERNAL_TOKEN = 'dev-only-internal-worker-token-set-in-env';

export function normalizeOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`Invalid CORS origin: ${value}`);
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(`CORS entries must be HTTP(S) origins without paths: ${value}`);
  }
  return url.origin;
}

export function parseCorsOrigins(value: string | undefined, defaultOrigin: string): string[] {
  const origins = (value?.trim() || defaultOrigin)
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map(normalizeOrigin);
  if (origins.length === 0) throw new Error('CORS_ORIGINS must contain at least one origin');
  return [...new Set(origins)];
}

export { isCorsOriginAllowed };

export function loadConfig(env: Record<string, string | undefined> = process.env) {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const webUrl = env.WEB_URL ?? 'http://localhost:5173';
  const corsOrigins = parseCorsOrigins(env.CORS_ORIGINS, webUrl);
  const jwtSecret =
    nodeEnv === 'production'
      ? requireProductionSecret('JWT_SECRET', env.JWT_SECRET, [DEVELOPMENT_JWT_SECRET])
      : (env.JWT_SECRET ?? DEVELOPMENT_JWT_SECRET);
  const internalServiceToken =
    nodeEnv === 'production'
      ? requireProductionSecret('INTERNAL_SERVICE_TOKEN', env.INTERNAL_SERVICE_TOKEN, [
          DEVELOPMENT_INTERNAL_TOKEN,
        ])
      : (env.INTERNAL_SERVICE_TOKEN ?? DEVELOPMENT_INTERNAL_TOKEN);

  return {
    apiPort: Number(env.PORT ?? env.API_PORT ?? 4000),
      hocuspocusPort: Number(
    env.MIRRO_SERVICE_ROLE === 'sync'
    ? (env.PORT ?? env.HOCUSPOCUS_PORT ?? 4001)
    : (env.HOCUSPOCUS_PORT ?? 4001)
),
    webUrl,
    corsOrigins,
    nodeEnv,
    databaseUrl:
      env.DATABASE_URL ?? 'postgresql://mirro:mirro_local_only@localhost:5432/mirro',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    jwtSecret,
    internalServiceToken,
    enableEvalApi: String(env.ENABLE_EVAL_API ?? 'false').toLowerCase() === 'true',
    aiProvider: (env.AI_PROVIDER ?? 'mock').toLowerCase() === 'gemini' ? 'gemini' : 'mock',
    geminiApiKey: env.GEMINI_API_KEY ?? '',
    geminiModel: env.GEMINI_MODEL ?? 'gemini-2.0-flash',
  } as const;
}

export const config = loadConfig();

