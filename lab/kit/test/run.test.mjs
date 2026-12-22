// The one runner of the project's own commands, and what it says about a run it stopped.

import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { runCommand, stoppedBy } from '../files/.lab/lib/run.mjs';
import { makeRepo } from './helpers.mjs';

test('a run gives its exit code and output, and nothing stopped it', (t) => {
  const repo = makeRepo(t);
  repo.write('say.mjs', "console.log('out ' + process.env.WORD); console.error('err'); process.exit(3);\n");
  const run = runCommand('node say.mjs', { cwd: repo.root, env: { WORD: 'hi' } });
  assert.deepEqual([run.exit, run.stdout.trim(), run.stderr.trim(), run.stopped], [3, 'out hi', 'err', null]);
});

test('a run past the limit is stopped, and says that the lab did it', (t) => {
  const repo = makeRepo(t);
  repo.write('slow.mjs', 'setTimeout(() => {}, 5000);\n');
  const run = runCommand('node slow.mjs', { cwd: repo.root, limitMs: 300 });
  assert.equal(run.exit, 1);
  assert.match(run.stopped, /^the lab's 0\.005-minute time limit stopped it$/);
  assert.equal(stoppedBy({ error: { code: 'ETIMEDOUT' } }, 20 * 60_000), "the lab's 20-minute time limit stopped it");
  assert.equal(stoppedBy({ status: 1 }, 20 * 60_000), null);
});

test('a stopped run that exits 0 on the signal is still no pass', { skip: process.platform === 'win32' }, (t) => {
  const repo = makeRepo(t);
  repo.write('polite.mjs', "process.on('SIGTERM', () => process.exit(0)); setTimeout(() => {}, 5000);\n");
  const run = runCommand('exec node polite.mjs', { cwd: repo.root, limitMs: 1500 });
  assert.equal(run.exit, 1);
  assert.match(run.stopped, /time limit stopped it$/);
});

test('a run that prints more than 1 MB is not cut off', (t) => {
  const repo = makeRepo(t);
  repo.write('loud.mjs', "process.stdout.write('x'.repeat(3_000_000));\n");
  const run = runCommand(`node "${path.join(repo.root, 'loud.mjs')}"`, { cwd: repo.root });
  assert.deepEqual([run.exit, run.stdout.length, run.stopped], [0, 3_000_000, null]);
});
