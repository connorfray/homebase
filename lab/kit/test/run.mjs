// Runs every *.test.mjs under lab/kit/test with Node's built-in test runner.
// Usage: node lab/kit/test/run.mjs
// Dependency-free, so it runs the same on Windows, Linux and in cloud sessions.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here, { recursive: true })
  .map((name) => join(here, String(name)))
  .filter((file) => file.endsWith('.test.mjs'))
  .sort();

if (files.length === 0) {
  // Zero tests run is a failure, never a pass (PROTOCOL.md section 5).
  console.error('kit-test: no test files found');
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
