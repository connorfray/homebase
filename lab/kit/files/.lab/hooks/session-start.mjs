#!/usr/bin/env node
// The SessionStart hook (PROTOCOL.md section 12). It leaves the canary that shows hooks
// are live in this session, and in a cloud session it installs the project's packages
// when they are missing or the lockfile changed: a cloud session starts from a snapshot,
// and the environment's setup script does not run again for it.
//
// SessionStart cannot block, and what it prints goes into the lead's context, so it
// prints one line at most.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fireCanary, needsInstall } from '../lib/hook-util.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const RECORD = join(ROOT, '.lab', 'tmp', 'lockfile.sha256');

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  fireCanary(ROOT, 'SessionStart', input);
  if (process.env.CLAUDE_CODE_REMOTE !== 'true') return;
  const { needed, digest } = needsInstall(ROOT, RECORD);
  if (!needed) return;
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  try {
    execFileSync(npm, ['ci'], { cwd: ROOT, stdio: 'ignore', shell: process.platform === 'win32', timeout: 240_000 });
    mkdirSync(dirname(RECORD), { recursive: true });
    writeFileSync(RECORD, `${digest}\n`);
    console.log('lab: installed packages with `npm ci` for this cloud session.');
  } catch (error) {
    console.log(`lab: \`npm ci\` failed at session start (${error.message.split('\n')[0]}). Run it before the checks.`);
  }
}

try {
  main();
} catch {
  // SessionStart cannot block; `lab start` reports a missing canary
}
