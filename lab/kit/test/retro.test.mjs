// `lab status --retro` (PROTOCOL.md section 11, "Lessons").

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { utimesSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { captureInputs, recordReview } from '../files/.lab/lib/capture.mjs';
import { addNote } from '../files/.lab/lib/flow.mjs';
import { listChanges, retroLines } from '../files/.lab/lib/retro.mjs';
import { checkCapture, sealBrief } from '../files/.lab/lib/review.mjs';
import { statePath, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const SHA256 = 'b'.repeat(64);
const TREE = 'c'.repeat(40);
const ISO = '2026-12-19T17:31:36Z';
const check = (name, overrides = {}) => ({ name, cmd: `run ${name}`, failKind: 'none', exit: 0, testsRun: 0, skipped: 0, tree: TREE, flaky: false, ...overrides });
const stateOf = (base, overrides = {}) => ({
  base, phase: 'build',
  lane: { predicted: 'quick', computed: 'quick', labeled: null, raised: null, effective: 'quick', reasons: [] },
  task: { text: 'add a cart total', promptSha256: SHA256 },
  approvals: [], decisions: [], checks: [], acceptance: [], reviews: [],
  meter: { reliable: false, contextPeak: 0, transcripts: {} },
  budget: { ceilingUsd: 3, prSpendUsd: 0, raisesUsd: [] },
  canaries: {}, outsideText: [],
  ...overrides,
});
// Sets when a change's state was last written, so the order is the test's to choose.
const touch = (repo, branch, minutesAgo) => {
  const at = new Date(Date.now() - minutesAgo * 60_000);
  utimesSync(statePath(repo.root, branch), at, at);
};

test('with no state there is nothing to list', (t) => {
  const repo = makeRepo(t, { kit: true });
  assert.deepEqual(listChanges(repo.root), []);
  assert.deepEqual(retroLines({ root: repo.root }), ['No lab changes are recorded on this machine yet.']);
});

test('each change is listed with what went wrong in it, newest first', (t) => {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n');
  const base = repo.commit('install the kit');

  // An older change that went smoothly.
  writeState(repo.root, 'lab/smooth', stateOf(base, { phase: 'shipped', task: { text: 'rename a label', promptSha256: SHA256 }, checks: [check('unit', { testsRun: 5 })], budget: { ceilingUsd: 3, prSpendUsd: 0.4, raisesUsd: [] } }));
  touch(repo, 'lab/smooth', 60);

  // A newer one with a failed check, a flaky one, a red run, a raised lane, replies, a
  // decision, a budget raise, a note and a review finding.
  repo.git('switch', '-q', '-c', 'lab/rough');
  repo.write('src/cart.ts', 'export const total = () => 0;\n');
  repo.commit('Add the cart');
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  writeState(repo.root, 'lab/rough', stateOf(base, {
    phase: 'findings',
    lane: { predicted: 'quick', computed: 'critical', labeled: null, raised: null, effective: 'critical', reasons: ['src/auth/login.ts matches risk path'] },
    task: { text: 'fix the cart\n   total for more than one item', promptSha256: SHA256 },
    checks: [
      check('typecheck'),
      check('unit', { exit: 1, failKind: 'assertion', testsRun: 9 }),
      check('e2e', { flaky: true, testsRun: 3 }),
      check('build', { exit: 1, failKind: 'unmapped', cmd: 'UNMAPPED' }),
      check('red:npx vitest run src/cart.test.ts', { exit: 1, failKind: 'assertion' }),
    ],
    approvals: [{ kind: 'go', value: 'go', promptSha256: SHA256, at: ISO }, { kind: 'budget +<N>', value: 'budget +5', promptSha256: SHA256, at: ISO }],
    decisions: [{ question: 'Round half up or half even?', choice: 'half up', class: 'product', by: 'Connor' }],
    budget: { ceilingUsd: 22, prSpendUsd: 23.456, raisesUsd: [5] },
  }));
  const brief = sealBrief(`# Review brief\nHead tree: ${tree}\n`);
  repo.write('.lab/work/lab/rough/review-brief-1-1.md', brief);
  const finding = { severity: 'P1', category: 'correctness', file: 'src/cart.ts', line_start: 1, line_end: 1, claim: 'Total ignores quantity.', evidence: 'line 1', repro: { kind: 'test', test_body: "import { total } from '../src/cart';\nit('multiplies', () => expect(total(3)).toBe(6));" }, confidence: 0.9 };
  const message = `${brief.split('\n')[0]}\n${JSON.stringify({ verdict: 'FINDINGS', findings: [finding] })}`;
  const capture = checkCapture({ message, ...captureInputs(repo.root, 'lab/rough') });
  assert.equal(capture.ok, true, capture.reason);
  recordReview(repo.root, 'lab/rough', capture, 'handback');
  addNote(repo.root, 'lab/rough', 'The first fix broke the empty cart; a test for it was missing.');
  touch(repo, 'lab/rough', 5);

  assert.deepEqual(listChanges(repo.root).map((c) => c.branch), ['lab/rough', 'lab/smooth']);
  const lines = retroLines({ root: repo.root });
  assert.equal(lines[0], 'Recent lab changes (2 of 2), newest first:');
  const rough = lines.slice(lines.indexOf('## lab/rough (lane critical, step findings)'), lines.indexOf('## lab/smooth (lane quick, step shipped)') - 1);
  assert.equal(rough[1], 'Task: fix the cart total for more than one item');
  // The red run is a failure on purpose, so it is not among the failed checks.
  assert.equal(rough[2], 'Failed checks: unit (a test failed), build (unmapped)');
  assert.equal(rough[3], 'Flaky: e2e');
  assert.equal(rough[4], 'Findings: 1');
  assert.match(rough[5], /^- \S+ P1 unverified: src\/cart\.ts:1 Total ignores quantity\.$/);
  assert.equal(rough[6], 'Lane: predicted quick, ended critical.');
  assert.equal(rough[7], "Connor's replies: go, budget +<N>");
  assert.equal(rough[8], 'Decision (Connor): Round half up or half even? -> half up');
  assert.equal(rough[9], 'Spend: $23.46 of $22.00, raised 1 times.');
  assert.match(rough[10], /^Note: \S+ .*The first fix broke the empty cart; a test for it was missing\.$/);
  assert.equal(rough.length, 11);
  // The smooth change has only its heading, task and spend.
  const smooth = lines.slice(lines.indexOf('## lab/smooth (lane quick, step shipped)'), -2);
  assert.deepEqual(smooth, ['## lab/smooth (lane quick, step shipped)', 'Task: rename a label', 'Spend: $0.40 of $3.00.']);
  assert.equal(lines.at(-1), 'This lists only changes whose state is still under .lab/work/ on this machine.');
  // --limit keeps the newest.
  const one = retroLines({ root: repo.root, limit: 1 });
  assert.equal(one[0], 'Recent lab changes (1 of 2), newest first:');
  assert.equal(one.some((line) => line.startsWith('## lab/smooth')), false);
});

test('a state file that cannot be read is listed, not skipped', (t) => {
  const repo = makeRepo(t, { kit: true });
  repo.write('.lab/work/lab/broken/state.json', '{ not json');
  assert.deepEqual(retroLines({ root: repo.root }).slice(2, 4), ['## lab/broken', 'The state file could not be read.']);
});

test('command line: status --retro', (t) => {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n');
  const base = repo.commit('install the kit');
  writeState(repo.root, 'lab/one', stateOf(base));
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const lab = (...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'status', ...args], { cwd: repo.root, env, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const retro = lab('--retro');
  assert.equal(retro.code, 0, retro.err);
  assert.match(retro.out, /^Recent lab changes \(1 of 1\), newest first:\n\n## lab\/one \(lane quick, step build\)\nTask: add a cart total\n/);
  assert.equal(lab('--retro', '--limit', 'many').code, 2);
  // Plain status is unchanged.
  assert.match(lab().out, /^No change is in progress on `main`\.\n$/);
});
