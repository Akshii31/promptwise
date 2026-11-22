import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const extensionRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': extensionRoot,
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    include: ['**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
});
