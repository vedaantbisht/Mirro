import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@mirro/board-model': path.resolve(__dirname, 'packages/board-model/dist/index.js'),
      '@mirro/shared': path.resolve(__dirname, 'packages/shared/dist/index.js'),
      yjs: path.resolve(__dirname, 'packages/board-model/node_modules/yjs'),
      zod: path.resolve(__dirname, 'packages/shared/node_modules/zod'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'apps/web/src/**/*.test.tsx'],
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
