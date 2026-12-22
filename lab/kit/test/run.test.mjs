// The one runner of the project's own commands, and what it says about a run it stopped.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { runCommand, stoppedBy } from '../files/.lab/lib/run.mjs';
import { makeRepo, STOP_AFTER_MS } from './helpers.mjs';

test('a run gives its exit code and output, and nothing stopped it', (t) => {
  const repo = makeRepo(t);
  repo.write('say.mjs', "console.log('out ' + process.env.WORD); console.error('err'); process.exit(3);\n");
  const run = runCommand('node say.mjs', { cwd: repo.root, env: { WORD: 'hi' } });
  assert.deepEqual([run.exit, run.stdout.trim(), run.stderr.trim(), run.stopped], [3, 'out hi', 'err', null]);
});

test('a run past the limit is stopped, and says that the lab did it', (t) => {
  const repo = makeRepo(t);
  repo.write('slow.mjs', 'setTimeout(() => {}, 60_000);\n');
  const run = runCommand('node slow.mjs', { cwd: repo.root, limitMs: STOP_AFTER_MS });
  assert.equal(run.exit, 1);
  assert.equal(run.stopped, `the lab's ${STOP_AFTER_MS / 60_000}-minute time limit stopped it`);
  assert.equal(stoppedBy({ error: { code: 'ETIMEDOUT' } }, 20 * 60_000), "the lab's 20-minute time limit stopped it");
  assert.equal(stoppedBy({ status: 1 }, 20 * 60_000), null);
});

// True while a process does any work. One that has ended can stay in the process table as
// a zombie until its new parent collects it.
const running = (pid) => {
  if (process.platform !== 'win32') return /^[^Z]/.test(spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).stdout.trim());
  return spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' }).stdout.includes(` ${pid} `);
};

test('a stopped run takes everything it started with it', (t) => {
  const repo = makeRepo(t);
  // As a package script does: a shell starts one program, and that one starts another,
  // which does not end when it is asked to.
  repo.write('inner.mjs', "import { writeFileSync } from 'node:fs';\nprocess.on('SIGTERM', () => {});\nwriteFileSync('inner.pid', String(process.pid));\nsetTimeout(() => {}, 60_000);\n");
  repo.write('outer.mjs', "import { spawn } from 'node:child_process';\nimport { writeFileSync } from 'node:fs';\nwriteFileSync('outer.pid', String(process.pid));\nspawn(process.execPath, ['inner.mjs'], { stdio: 'ignore' });\nsetTimeout(() => {}, 60_000);\n");
  const run = runCommand('node outer.mjs', { cwd: repo.root, limitMs: STOP_AFTER_MS });
  assert.match(run.stopped, /time limit stopped it$/);
  for (const name of ['outer', 'inner']) assert.equal(running(readFileSync(path.join(repo.root, `${name}.pid`), 'utf8')), false, name);
});

test('a stopped run that exits 0 on the signal is still no pass', { skip: process.platform === 'win32' }, (t) => {
  const repo = makeRepo(t);
  repo.write('polite.mjs', "process.on('SIGTERM', () => process.exit(0)); setTimeout(() => {}, 5000);\n");
  const run = runCommand('exec node polite.mjs', { cwd: repo.root, limitMs: STOP_AFTER_MS });
  assert.equal(run.exit, 1);
  assert.match(run.stopped, /time limit stopped it$/);
});

test('a run that prints more than 1 MB is not cut off', (t) => {
  const repo = makeRepo(t);
  repo.write('loud.mjs', "process.stdout.write('x'.repeat(3_000_000));\n");
  const run = runCommand(`node "${path.join(repo.root, 'loud.mjs')}"`, { cwd: repo.root });
  assert.deepEqual([run.exit, run.stdout.length, run.stopped], [0, 3_000_000, null]);
});
