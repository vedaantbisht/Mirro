import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  config as apiConfig,
  isCorsOriginAllowed,
  loadConfig,
  parseCorsOrigins,
} from '../apps/api/src/config.js';
import { loadEnvFile as loadApiEnvFile } from '../apps/api/src/loadEnv.js';
import { buildApp } from '../apps/api/src/server.js';
import { loadWorkerConfig } from '../apps/worker/src/config.js';
import { loadEnvFile as loadWorkerEnvFile } from '../apps/worker/src/loadEnv.js';
import { resolveFrontendUrls } from '../apps/web/src/lib/runtimeConfig.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  delete process.env.MIRRO_ENV_LOADER_TEST_VALUE;
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('API production configuration', () => {
  it('disables the evaluation API by default and allows explicit opt-in', () => {
    expect(loadConfig({}).enableEvalApi).toBe(false);
    expect(loadConfig({ ENABLE_EVAL_API: 'true' }).enableEvalApi).toBe(true);
  });

  it('rejects missing and development JWT/internal secrets in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'a'.repeat(32),
      })
    ).toThrow(/INTERNAL_SERVICE_TOKEN/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'dev-only-' + 'a'.repeat(32),
        INTERNAL_SERVICE_TOKEN: 'b'.repeat(32),
      })
    ).toThrow(/JWT_SECRET/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'a'.repeat(32),
        INTERNAL_SERVICE_TOKEN: 'REPLACE_WITH_RANDOM_INTERNAL_TOKEN',
      })
    ).toThrow(/INTERNAL_SERVICE_TOKEN/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'a'.repeat(32),
        INTERNAL_SERVICE_TOKEN: 'dev-only-internal-worker-token-set-in-env',
      })
    ).toThrow(/INTERNAL_SERVICE_TOKEN/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'short',
        INTERNAL_SERVICE_TOKEN: 'i'.repeat(40),
      })
    ).toThrow(/JWT_SECRET/);
  });

  it('accepts strong production secrets and normalizes the CORS allowlist', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'j'.repeat(40),
      INTERNAL_SERVICE_TOKEN: 'i'.repeat(40),
      WEB_URL: 'https://mirro.example',
      CORS_ORIGINS: 'https://mirro.example, https://admin.example',
    });

    expect(config.jwtSecret).toBe('j'.repeat(40));
    expect(config.corsOrigins).toEqual(['https://mirro.example', 'https://admin.example']);
  });

  it('allows only exact configured CORS origins', () => {
    const origins = parseCorsOrigins('https://mirro.example', 'http://localhost:5173');
    expect(isCorsOriginAllowed('https://mirro.example', origins)).toBe(true);
    expect(isCorsOriginAllowed('https://evil.example', origins)).toBe(false);
    expect(isCorsOriginAllowed(undefined, origins)).toBe(false);
    expect(() => parseCorsOrigins('https://mirro.example/path', 'http://localhost:5173')).toThrow(
      /origins/
    );
  });

  it('applies the allowlist to Fastify preflight responses', async () => {
    const app = await buildApp();
    try {
      const allowed = await app.inject({
        method: 'OPTIONS',
        url: '/api/health',
        headers: {
          origin: apiConfig.corsOrigins[0],
          'access-control-request-method': 'GET',
        },
      });
      expect(allowed.headers['access-control-allow-origin']).toBe(apiConfig.corsOrigins[0]);

      const denied = await app.inject({
        method: 'OPTIONS',
        url: '/api/health',
        headers: {
          origin: 'https://not-allowed.example',
          'access-control-request-method': 'GET',
        },
      });
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});

describe('worker production configuration', () => {
  it('preserves local defaults and rejects missing or placeholder production secrets', () => {
    expect(loadWorkerConfig({}).internalServiceToken).toContain('dev-only');
    expect(() => loadWorkerConfig({ NODE_ENV: 'production' })).toThrow(/INTERNAL_SERVICE_TOKEN/);
    expect(() =>
      loadWorkerConfig({
        NODE_ENV: 'production',
        INTERNAL_SERVICE_TOKEN: 'REPLACE_WITH_RANDOM_INTERNAL_TOKEN',
      })
    ).toThrow(/INTERNAL_SERVICE_TOKEN/);
    expect(() =>
      loadWorkerConfig({
        NODE_ENV: 'production',
        INTERNAL_SERVICE_TOKEN: 'dev-only-internal-worker-token-set-in-env',
      })
    ).toThrow(/INTERNAL_SERVICE_TOKEN/);
  });

  it('accepts a strong production internal token', () => {
    expect(
      loadWorkerConfig({
        NODE_ENV: 'production',
        INTERNAL_SERVICE_TOKEN: 'i'.repeat(40),
      }).internalServiceToken
    ).toBe('i'.repeat(40));
  });
});

describe('development .env loading', () => {
  it('loads the root .env format through both app loaders', async () => {
    const key = 'MIRRO_ENV_LOADER_TEST_VALUE';
    const directory = await mkdtemp(join(tmpdir(), 'mirro-env-'));
    temporaryDirectories.push(directory);
    const envPath = join(directory, '.env');
    await writeFile(envPath, `${key}=loaded-from-env-file\n`, 'utf8');

    delete process.env[key];
    expect(loadApiEnvFile(envPath).error).toBeUndefined();
    expect(process.env[key]).toBe('loaded-from-env-file');

    delete process.env[key];
    expect(loadWorkerEnvFile(envPath).error).toBeUndefined();
    expect(process.env[key]).toBe('loaded-from-env-file');
    delete process.env[key];
  });
});

describe('frontend URL configuration', () => {
  it('preserves development defaults', () => {
    expect(resolveFrontendUrls(undefined, undefined, 'localhost', false)).toEqual({
      apiBase: '',
      wsBase: 'ws://localhost:4001',
    });
  });

  it('requires HTTPS/WSS non-localhost URLs in production', () => {
    expect(() =>
      resolveFrontendUrls('http://api.example', 'ws://realtime.example', 'localhost', true)
    ).toThrow(/VITE_API_URL/);
    expect(() =>
      resolveFrontendUrls('https://localhost', 'wss://realtime.example', 'localhost', true)
    ).toThrow(/localhost/);
    expect(() =>
      resolveFrontendUrls('https://api.example', undefined, 'localhost', true)
    ).toThrow(/VITE_WS_URL/);
    expect(
      resolveFrontendUrls(
        'https://api.example/',
        'wss://realtime.example/',
        'localhost',
        true
      )
    ).toEqual({
      apiBase: 'https://api.example',
      wsBase: 'wss://realtime.example',
    });
  });
});
