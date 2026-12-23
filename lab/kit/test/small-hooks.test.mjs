// The session-start, stop and config-change hooks, end to end.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { cliVersion, needsInstall } from '../files/.lab/lib/hook-util.mjs';
import { savePendingTask } from '../files/.lab/lib/start.mjs';
import { readCanaries, updateState, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const SHA256 = 'b'.repeat(64);
function labRepo(t) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\nnode_modules/\nfake-bin/\n');
  repo.commit('add the kit');
  const base = repo.git('rev-parse', 'HEAD');
  repo.git('switch', '-q', '-c', 'lab/x');
  const state = {
    base,
    phase: 'build',
    lane: { predicted: 'quick', computed: null, labeled: null, raised: null, effective: 'quick', reasons: [] },
    task: { text: 'add a dark mode switch', promptSha256: SHA256 },
    approvals: [],
    decisions: [],
    checks: [],
    acceptance: [],
    reviews: [],
    meter: { reliable: false, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: 3, prSpendUsd: 0, raisesUsd: [] },
    canaries: {},
    outsideText: [],
  };
  return { repo, state };
}

function hook(repo, name, input = {}, env = {}) {
  const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'hooks', `${name}.mjs`)], {
    cwd: repo.root,
    env: { ...repo.env, ...env },
    input: typeof input === 'string' ? input : JSON.stringify({ session_id: 'session-1', permission_mode: 'auto', cwd: repo.root, ...input }),
    encoding: 'utf8',
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}
const check = (tree, exit, flaky = false) => ({
  name: 'unit', cmd: 'npx vitest run', failKind: exit === 0 ? 'none' : 'assertion', exit, testsRun: 3, skipped: 0, tree, flaky,
});

test('config-change: always blocks the reload, and says what to tell Connor', (t) => {
  const { repo } = labRepo(t);
  for (const input of [{ source: 'project_settings' }, { source: 'local_settings' }, { source: 'skills' }, 'not json']) {
    const result = hook(repo, 'config-change', input);
    assert.equal(result.code, 2);
    assert.match(result.err, /^lab: a settings file or skill changed during this session\. The change is not loaded here\./);
  }
  assert.deepEqual(readCanaries(repo.root).map((c) => c.event), ['ConfigChange']);
});

test('stop: no nudge without a change in progress, or before anything changed', (t) => {
  const { repo, state } = labRepo(t);
  assert.deepEqual(hook(repo, 'stop'), { code: 0, out: '', err: '' });
  writeState(repo.root, 'lab/x', state);
  assert.equal(hook(repo, 'stop').code, 0, 'the branch still equals its base');
  assert.deepEqual(readCanaries(repo.root).map((c) => c.event), ['Stop']);
});

test('stop: nudges once when checks have not passed on the current tree', (t) => {
  const { repo, state } = labRepo(t);
  writeState(repo.root, 'lab/x', state);
  repo.write('src/a.ts', 'export const a = 1;\n');
  const dirty = hook(repo, 'stop');
  assert.equal(dirty.code, 2);
  assert.match(dirty.err, /^lab: before you stop, there are uncommitted changes/);
  assert.match(dirty.err, /Run `npm run lab -- next`/);

  repo.commit('add a');
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  assert.match(hook(repo, 'stop').err, /no check has run on the current tree/);
  // Once Claude Code has passed the nudge on, the next stop goes through.
  assert.equal(hook(repo, 'stop', { stop_hook_active: true }).code, 0);

  updateState(repo.root, 'lab/x', (s) => { s.checks.push(check('f'.repeat(40), 0)); });
  assert.match(hook(repo, 'stop').err, /no check has run on the current tree/, 'a pass on an older tree does not count');
  updateState(repo.root, 'lab/x', (s) => { s.checks.push(check(tree, 1)); });
  assert.match(hook(repo, 'stop').err, /a check failed on the current tree/);
  updateState(repo.root, 'lab/x', (s) => { s.checks = [check(tree, 0), check(tree, 1, true)]; });
  assert.deepEqual(hook(repo, 'stop'), { code: 0, out: '', err: '' }, 'passed, with one flaky rerun');
});

test('stop: no nudge while a card waits for Connor, and it fails open', (t) => {
  const { repo, state } = labRepo(t);
  writeState(repo.root, 'lab/x', { ...state, pendingCard: { id: 'c', replies: ['go', 'stop'] } });
  repo.write('src/a.ts', 'x\n');
  assert.equal(hook(repo, 'stop').code, 0);
  assert.equal(hook(repo, 'stop', 'not json').code, 0);
  writeFileSync(path.join(repo.root, '.lab', 'work', 'lab', 'x', 'state.json'), '{"broken": true}');
  assert.equal(hook(repo, 'stop').code, 0, 'an unreadable state is not a reason to keep going');
});

test('stop: no nudge after the merge, nor while Connor has yet to say which of two changes goes first', (t) => {
  const { repo, state } = labRepo(t);
  repo.write('src/a.ts', 'x\n');
  writeState(repo.root, 'lab/x', { ...state, phase: 'shipped' });
  assert.equal(hook(repo, 'stop').code, 0);
  // A nudge to run `next` would only print the same card again.
  writeState(repo.root, 'lab/x', state);
  const task = { text: 'add a map', promptSha256: SHA256, sessionId: 's', at: '2026-12-23T03:00:00Z' };
  savePendingTask(repo.root, task);
  assert.equal(hook(repo, 'stop').code, 0);
  // `/lab-resume` said it: this change goes on.
  savePendingTask(repo.root, { ...task, waitsFor: 'lab/x' });
  assert.equal(hook(repo, 'stop').code, 2);
});

test('session-start: leaves a canary and does nothing else on the laptop', (t) => {
  const { repo } = labRepo(t);
  repo.write('package-lock.json', '{"lockfileVersion": 3}\n');
  const result = hook(repo, 'session-start', { session_id: 'session-5', source: 'startup' });
  assert.deepEqual(result, { code: 0, out: '', err: '' });
  assert.deepEqual(readCanaries(repo.root).map((c) => [c.event, c.sessionId]), [['SessionStart', 'session-5']]);
  assert.equal(existsSync(path.join(repo.root, '.lab', 'tmp', 'lockfile.sha256')), false);
  assert.equal(hook(repo, 'session-start', 'not json').code, 0);
});

test('needsInstall: missing packages or a changed lockfile', (t) => {
  const { repo } = labRepo(t);
  const record = path.join(repo.root, '.lab', 'tmp', 'lockfile.sha256');
  assert.deepEqual(needsInstall(repo.root, record), { needed: false }, 'no lockfile, nothing to install');
  repo.write('package-lock.json', '{"lockfileVersion": 3}\n');
  const first = needsInstall(repo.root, record);
  assert.equal(first.needed, true, 'no node_modules');
  mkdirSync(path.join(repo.root, 'node_modules'));
  assert.equal(needsInstall(repo.root, record).needed, true, 'no record of the last install');
  repo.write('.lab/tmp/lockfile.sha256', `${first.digest}\n`);
  assert.equal(needsInstall(repo.root, record).needed, false);
  repo.write('package-lock.json', '{"lockfileVersion": 3, "packages": {}}\n');
  assert.equal(needsInstall(repo.root, record).needed, true, 'the lockfile changed');
});

test('session-start: in a cloud session it runs `npm ci` when needed, once', (t) => {
  const { repo } = labRepo(t);
  repo.write('package-lock.json', '{"lockfileVersion": 3}\n');
  // A stand-in npm, first on PATH, that records how it was called.
  const bin = path.join(repo.root, 'fake-bin');
  mkdirSync(bin);
  const log = path.join(repo.root, 'fake-bin', 'calls.log');
  const script = path.join(bin, 'fake-npm.mjs');
  writeFileSync(script, "import { appendFileSync, mkdirSync } from 'node:fs';\nappendFileSync(process.env.FAKE_NPM_LOG, process.argv.slice(2).join(' ') + '\\n');\nmkdirSync('node_modules', { recursive: true });\n");
  writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(path.join(bin, 'npm'), 0o755);
  writeFileSync(path.join(bin, 'npm.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  const env = {
    CLAUDE_CODE_REMOTE: 'true',
    FAKE_NPM_LOG: log,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    Path: `${bin}${path.delimiter}${process.env.PATH}`,
  };
  const first = hook(repo, 'session-start', {}, env);
  assert.equal(first.code, 0);
  assert.equal(first.out, 'lab: installed packages with `npm ci` for this cloud session.\n');
  assert.equal(readFileSync(log, 'utf8'), 'ci\n');
  assert.equal(existsSync(path.join(repo.root, '.lab', 'tmp', 'lockfile.sha256')), true);
  // The same lockfile again: nothing to do.
  assert.deepEqual(hook(repo, 'session-start', {}, env), { code: 0, out: '', err: '' });
  assert.equal(readFileSync(log, 'utf8'), 'ci\n');
  // A changed lockfile: install again.
  repo.write('package-lock.json', '{"lockfileVersion": 3, "packages": {}}\n');
  hook(repo, 'session-start', {}, env);
  assert.equal(readFileSync(log, 'utf8'), 'ci\nci\n');
});

test('cliVersion: the newest line that names a version, also behind a very long line', (t) => {
  const { root, write } = makeRepo(t);
  const file = path.join(root, 's.jsonl');
  const line = (value) => `${JSON.stringify(value)}\n`;
  assert.equal(cliVersion(undefined), 'unknown');
  assert.equal(cliVersion(file), 'unknown', 'no transcript yet');
  write('s.jsonl', line({ type: 'mode', sessionId: 's1' }));
  assert.equal(cliVersion(file), 'unknown', 'the first lines of a new session name none');
  // A session that went on after an update, and a line still being written.
  write('s.jsonl', `${line({ type: 'user', version: '2.1.300' })}${line({ type: 'assistant', version: '2.1.356' })}${line({ type: 'custom', version: 3 })}{"type":"user","vers`);
  assert.equal(cliVersion(file), '2.1.356');
  // What a tool printed is not Claude Code's own version, and a long line hides nothing.
  write('s.jsonl', `${line({ type: 'user', version: '2.1.356' })}${line({ type: 'result', text: `{"version":"9.9.9"}${'x'.repeat(600_000)}` })}`);
  assert.equal(cliVersion(file), '2.1.356');
});
