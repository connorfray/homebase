// Unit tests for the lab's Unit check (lab/PROTOCOL.md section 5). A run with no tests
// fails on purpose: zero tests is never a pass.

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/**/*.test.{ts,tsx}', 'packages/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**'],
  },
});
