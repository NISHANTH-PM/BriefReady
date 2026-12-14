import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // API resolution and error handling are pure logic; no DOM is required.
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
