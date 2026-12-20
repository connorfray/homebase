// End-to-end tests for the lab's End to end check (lab/PROTOCOL.md section 5).

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // A test.only left in the code fails the run, on the laptop as well as in CI.
  forbidOnly: true,
  fullyParallel: true,
  retries: 0,
  reporter: 'list',
  use: { trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
