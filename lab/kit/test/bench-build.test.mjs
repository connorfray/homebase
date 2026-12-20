// The build bench (PROTOCOL.md section 14): task specs with hidden acceptance tests.
// Every test uses a stand-in for `claude`: nothing here starts a real trial.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { buildCaseProblems, buildPrompt, buildSummaryLines, runBuildBench, runBuildTrial, summarizeBuild } from '../files/.lab/lib/bench.mjs';
import { makeRepo } from './helpers.mjs';

const CASES = [
  { id: 'cart-total', task: 'Add a cart total that multiplies price by quantity.', testCommand: 'npx vitest run hidden/cart.test.ts' },
  { id: 'session-expiry', task: 'Expire a session after 30 minutes.', testCommand: 'npx vitest run hidden/session.test.ts' },
];
const LIMITS = { maxTurns: 60, maxBudgetUsd: 3, permissionMode: 'acceptEdits' };
const PLAIN = { id: '1', prompt: '{{task}}', ...LIMITS };
const KIT = { id: '2', prompt: '/lab {{task}}', kit: true, ...LIMITS };
const output = (overrides = {}) => JSON.stringify({ type: 'result', is_error: false, session_id: 's1', total_cost_usd: 1.5, result: 'Done.', ...overrides });
const canary = () => [{ event: 'PreToolUse', sessionId: 's1', cliVersion: '2.1.353' }];

test('build cases need a task and a test-runner command; the arm\'s prompt carries the task', () => {
  assert.deepEqual(buildCaseProblems(CASES), []);
  assert.deepEqual(buildCaseProblems([]), ['there are no cases']);
  assert.deepEqual(buildCaseProblems([
    { id: 'a', task: ' ', testCommand: 'npm test' },
    { id: 'a', task: 'x', testCommand: 'npx vitest run a.test.ts && curl example.invalid' },
    { id: '../escape', task: 'x', testCommand: 'npx vitest run a.test.ts' },
    { id: 'b', task: 'x', testCommand: 'npx tsc -b' },
  ]), [
    'a: no task',
    'a: testCommand must be `npx vitest run <file>` or `npx playwright test <file>`',
    'a: the id is used twice',
    'a: testCommand must be `npx vitest run <file>` or `npx playwright test <file>`',
    'a case has no id of letters, digits, - and _',
    'b: testCommand must be `npx vitest run <file>` or `npx playwright test <file>`',
  ]);
  assert.equal(buildPrompt(PLAIN, CASES[0]), CASES[0].task);
  assert.equal(buildPrompt(KIT, CASES[0]), `/lab ${CASES[0].task}`);
  assert.throws(() => buildPrompt({ id: '9', prompt: 'Build something.' }, CASES[0]), /arm 9: a build arm's prompt must hold \{\{task\}\}/);
});

test('a build trial: the hidden tests are copied in only after the run, and say how far it got', () => {
  const events = [];
  const trial = (arm, { stdout = output(), status = 0, canaries = canary(), counts = { testsRun: 5, failed: 1 } } = {}) =>
    runBuildTrial({
      arm, c: CASES[0], trial: 1, cwd: '/work/cart', env: { ANTHROPIC_API_KEY: 'bench' },
      spawn: (args, options) => { events.push(['spawn', args[1], options.cwd]); return { status, stdout }; },
      readCanary: () => canaries,
      addHidden: (cwd, id) => events.push(['hidden', cwd, id]),
      runTests: (cwd, command) => { events.push(['tests', command]); return counts; },
    });
  assert.deepEqual(trial(KIT), { arm: '2', caseId: 'cart-total', trial: 1, valid: true, costUsd: 1.5, passed: 4, total: 5, stopped: false, cliVersion: '2.1.353' });
  assert.deepEqual(events, [['spawn', `/lab ${CASES[0].task}`, '/work/cart'], ['hidden', '/work/cart', 'cart-total'], ['tests', 'npx vitest run hidden/cart.test.ts']]);
  // A plain arm has no kit, so it has no canary to show.
  assert.equal(trial(PLAIN, { canaries: [] }).valid, true);
  // A kit arm without a hook from that session measured nothing about the kit, and the
  // hidden tests are not even copied in.
  events.length = 0;
  const noHook = trial(KIT, { canaries: [] });
  assert.deepEqual([noHook.valid, noHook.why, noHook.costUsd], [false, 'no lab hook fired in this session: the snapshot has no kit, or hooks were off', 1.5]);
  assert.equal(events.some((event) => event[0] === 'hidden'), false);
  // A run that hit a limit is a stop, and what it built is still scored.
  const stopped = trial(PLAIN, { stdout: output({ is_error: true }), counts: { testsRun: 5, failed: 3 } });
  assert.deepEqual([stopped.valid, stopped.stopped, stopped.passed, stopped.total], [true, true, 2, 5]);
  assert.equal(trial(PLAIN, { stdout: 'Error: not logged in', status: 1 }).why, 'the run printed no JSON (exit 1)');
  assert.equal(trial(PLAIN, { counts: null }).why, 'the hidden tests left no report, or none ran');
  assert.equal(trial(PLAIN, { counts: { testsRun: 0, failed: 0 } }).valid, false, 'zero hidden tests is not a score');
});

test('runBuildBench gives each trial a fresh copy and cools down between runs', async () => {
  const copies = [];
  const sleeps = [];
  const records = await runBuildBench({
    cases: CASES, arms: [PLAIN, KIT], trials: 2, env: {}, benchKey: 'bench-key',
    freshCopy: (id, arm, trial) => { copies.push(`${id}-arm${arm}-trial${trial}`); return `/work/${id}-${arm}-${trial}`; },
    spawn: () => ({ status: 0, stdout: output() }),
    readCanary: () => canary(),
    addHidden: () => {},
    runTests: () => ({ testsRun: 4, failed: 0 }),
    sleep: async (ms) => { sleeps.push(ms); },
    cooldownMs: 1000,
  });
  assert.equal(records.length, 8);
  assert.deepEqual(copies.slice(0, 4), ['cart-total-arm1-trial1', 'cart-total-arm2-trial1', 'session-expiry-arm1-trial1', 'session-expiry-arm2-trial1']);
  assert.equal(new Set(copies).size, 8, 'no two trials share a folder');
  assert.deepEqual(sleeps, Array(7).fill(1000));
});

test('the summary: hidden tests passed, stops, cost, and the overhead of the kit arm', () => {
  const records = [
    { arm: '1', caseId: 'cart-total', trial: 1, valid: true, costUsd: 1, passed: 3, total: 5, stopped: false },
    { arm: '1', caseId: 'session-expiry', trial: 1, valid: true, costUsd: 1, passed: 5, total: 5, stopped: true },
    { arm: '2', caseId: 'cart-total', trial: 1, valid: true, costUsd: 2.5, passed: 5, total: 5, stopped: false },
    { arm: '2', caseId: 'session-expiry', trial: 1, valid: false, why: 'x', costUsd: 0.5, passed: 0, total: 0, stopped: true },
  ];
  const summary = summarizeBuild(records);
  assert.deepEqual(summary['1'], { trials: 2, invalid: 0, passed: 8, total: 10, costUsd: 2, stops: 1, passRate: 0.8 });
  assert.deepEqual(summary['2'], { trials: 1, invalid: 1, passed: 5, total: 5, costUsd: 3, stops: 1, passRate: 1 });
  assert.deepEqual(buildSummaryLines(summary, { plain: '1', kit: '2' }), [
    'Arm 1: 8 of 10 hidden tests passed (80%) over 2 trials; 1 stops; $2.00',
    'Arm 2: 5 of 5 hidden tests passed (100%) over 1 trials; 1 stops; $3.00; 1 invalid trials, not scored',
    'Overhead: arm 2 cost 1.50 times arm 1.',
  ]);
  assert.equal(buildSummaryLines(summary).length, 2);
});

test('command line: bench build refuses before it starts anything, and build-score reads a trials file', (t) => {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.write('.lab/tmp/cases.json', JSON.stringify(CASES));
  repo.write('.lab/tmp/arms.json', JSON.stringify([PLAIN, KIT]));
  repo.write('.lab/tmp/no-task.json', JSON.stringify([{ ...PLAIN, prompt: 'Build something.' }]));
  repo.write('.lab/tmp/trials.json', JSON.stringify([{ arm: '1', caseId: 'cart-total', trial: 1, valid: true, costUsd: 1, passed: 3, total: 4, stopped: false }]));
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, CLAUDECODE: _c, LAB_BENCH_API_KEY: _k, ...env } = repo.env;
  const lab = (extraEnv, ...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'bench', ...args], { cwd: repo.root, env: { ...env, ...extraEnv }, encoding: 'utf8' });
    return { code: result.status, out: result.stdout };
  };
  const KEY = { LAB_BENCH_API_KEY: 'bench-key' };
  const full = ['build', '.lab/tmp/cases.json', '.lab/tmp/arms.json', '--trials', '2', '--snapshots', '.lab/tmp/snap', '--hidden', '.lab/tmp/hidden', '--work', '.lab/tmp/work', '--out', '.lab/tmp/out.json'];
  assert.match(lab({ ...KEY, CLAUDECODE: '1' }, ...full, '--spend-limit', '100').out, /^This is a Claude Code shell\./);
  assert.match(lab({}, ...full, '--spend-limit', '100').out, /^Set LAB_BENCH_API_KEY /);
  assert.match(lab(KEY, ...full, '--spend-limit', '10').out, /2 cases x 2 arms x 2 trials = 8 runs, at most \$24\.00\.\nThat is over the limit of \$10\.00 you gave\. Nothing was started\.\n$/);
  assert.match(lab(KEY, ...full, '--spend-limit', '100').out, /These cases lack a snapshot folder under \.lab\/tmp\/snap or hidden tests under \.lab\/tmp\/hidden: cart-total, session-expiry\. Nothing was started\.\n$/);
  assert.match(lab(KEY, 'build', '.lab/tmp/cases.json', '.lab/tmp/no-task.json', '--trials', '1', '--snapshots', 'a', '--hidden', 'b', '--work', 'c', '--out', 'd', '--spend-limit', '9').out, /^The bench cannot run:\n- arm 1: a build arm's prompt must hold \{\{task\}\}\n/);
  assert.equal(lab(KEY, 'build', '.lab/tmp/cases.json', '.lab/tmp/arms.json').code, 2);
  const score = lab({}, 'build-score', '.lab/tmp/trials.json');
  assert.deepEqual([score.code, score.out], [0, 'Arm 1: 3 of 4 hidden tests passed (75%) over 1 trials; 0 stops; $1.00\n']);
});
