// The bench runner (PROTOCOL.md section 14). Every test uses a stand-in for `claude`:
// nothing here starts a real trial or spends money.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { armProblems, claudeArgs, EFFORTS, parseFindings, PERMISSION_MODES, runBench, runTrial, summarize, summaryLines, worstCaseUsd } from '../files/.lab/lib/bench.mjs';
import { makeRepo } from './helpers.mjs';

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const CASES = read('../bench/smoke.example.json');
const ARMS = read('../bench/arms.example.json');
const ARM = ARMS[0];
const FINDING = { severity: 'P1', file: CASES[0].file, line_start: 14, line_end: 14 };
// What `claude -p --output-format json` prints, cut to the fields the harness reads.
const output = (overrides = {}) => JSON.stringify({ type: 'result', is_error: false, session_id: 's1', total_cost_usd: 0.42, result: `Here is my report.\n${JSON.stringify({ verdict: 'FINDINGS', findings: [FINDING] })}`, ...overrides });
const canary = (sessionId = 's1') => [{ event: 'PreToolUse', sessionId, cliVersion: '2.1.337' }];

test('the example arms are usable; an arm without its limits is refused', () => {
  assert.deepEqual(armProblems(ARMS), []);
  assert.deepEqual(armProblems([]), ['there are no arms']);
  assert.deepEqual(armProblems([{ id: '4', prompt: 'x', maxBudgetUsd: 2, permissionMode: 'auto' }, { id: '4', prompt: ' ', maxTurns: 5, maxBudgetUsd: 2 }, { prompt: 'x' }]), [
    'arm 4: a trial needs --max-turns',
    'arm 4: the id is used twice',
    'arm 4: no prompt',
    'arm 4: a trial needs an explicit --permission-mode',
    'an arm has no id',
  ]);
  // The most a run can cost: every trial at its arm's own budget.
  assert.equal(worstCaseUsd({ cases: CASES, arms: ARMS, trials: 3 }), 4 * 3 * (2 + 4));
});

test('an arm may name its model and effort; the modes and efforts are the real ones', () => {
  // Read from `claude --help` of Claude Code 2.1.353.
  assert.deepEqual(EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(PERMISSION_MODES, ['acceptEdits', 'auto', 'manual', 'dontAsk', 'plan']);
  const base = { prompt: 'Review.', maxTurns: 40, maxBudgetUsd: 2, permissionMode: 'acceptEdits' };
  // Arm 7 of section 14 is a Sonnet seat at high effort; arm 8 an Opus seat at medium.
  assert.deepEqual(claudeArgs({ ...base, model: 'claude-sonnet-5-5', effort: 'high' }).slice(-4), ['--model', 'claude-sonnet-5-5', '--effort', 'high']);
  assert.deepEqual(claudeArgs({ ...base, model: 'claude-opus-5-5', effort: 'medium' }).slice(-4), ['--model', 'claude-opus-5-5', '--effort', 'medium']);
  assert.deepEqual(claudeArgs({ ...base, model: 'opus[1m]' }).slice(-2), ['--model', 'opus[1m]']);
  assert.equal(claudeArgs(base).includes('--model') || claudeArgs(base).includes('--effort'), false, 'without them the defaults apply');
  assert.throws(() => claudeArgs({ ...base, effort: 'extreme' }), /the effort must be one of low, medium, high, xhigh, max/);
  assert.throws(() => claudeArgs({ ...base, model: 'opus --bare' }), /the model must be a model name/);
  assert.throws(() => claudeArgs({ ...base, model: '' }), /the model must be a model name/);
  // The lab never runs with permissions bypassed, in the bench either.
  assert.throws(() => claudeArgs({ ...base, permissionMode: 'bypassPermissions' }), /the permission mode must be one of/);
  assert.throws(() => claudeArgs({ ...base, permissionMode: 'default' }), /the permission mode must be one of/);
  assert.deepEqual(armProblems([{ ...base, id: '7', model: 'claude-sonnet-5-5', effort: 'high' }]), []);
  assert.deepEqual(armProblems([{ ...base, id: '7', effort: 'extreme' }]), ['arm 7: the effort must be one of low, medium, high, xhigh, max']);
});

test('findings are read from the last JSON object in the answer that has a findings list', () => {
  assert.deepEqual(parseFindings(`Report:\n${JSON.stringify({ verdict: 'FINDINGS', findings: [FINDING] })}\nDone.`), [FINDING]);
  assert.deepEqual(parseFindings('{"verdict": "NO_FINDINGS", "findings": []}'), []);
  assert.deepEqual(parseFindings(`{"findings": [{"severity": "P2"}]} and later ${JSON.stringify({ findings: [FINDING] })}`), [FINDING], 'the last one');
  assert.deepEqual(parseFindings(`\`\`\`json\n{"findings": [], "note": "a brace } in text"}\n\`\`\``), []);
  for (const none of ['No JSON here.', '{"verdict": "FINDINGS"}', '{"findings": "many"}', '', undefined]) assert.equal(parseFindings(none), null, String(none));
});

test('a trial is valid only when the run succeeded, a lab hook fired in it, and it reported findings', () => {
  const calls = [];
  const trial = (stdout, { status = 0, canaries = canary() } = {}) =>
    runTrial({ arm: ARM, caseId: 'c1', trial: 1, cwd: '/snap/c1', env: { ANTHROPIC_API_KEY: 'bench' }, spawn: (args, options) => { calls.push({ args, options }); return { status, stdout }; }, readCanary: () => canaries });
  assert.deepEqual(trial(output()), { arm: '4', caseId: 'c1', trial: 1, valid: true, findings: [FINDING], costUsd: 0.42, cliVersion: '2.1.337' });
  // The command line: print mode, JSON, the arm's limits, an explicit mode, never --bare.
  assert.deepEqual(calls[0].args, ['-p', ARM.prompt, '--output-format', 'json', '--max-turns', '40', '--max-budget-usd', '2', '--permission-mode', 'acceptEdits']);
  assert.deepEqual(calls[0].options, { cwd: '/snap/c1', env: { ANTHROPIC_API_KEY: 'bench' } });
  // Each way a trial is not valid. The cost is kept: it was paid.
  assert.deepEqual([trial(output(), { canaries: [] }).valid, trial(output(), { canaries: [] }).why], [false, 'no lab hook fired in this session: the snapshot has no kit, or hooks were off']);
  assert.equal(trial(output(), { canaries: canary('another-session') }).valid, false, 'a canary from another session vouches for nothing');
  assert.deepEqual([trial(output({ is_error: true })).why, trial(output({ is_error: true })).costUsd], ['the run ended in an error (exit 0)', 0.42]);
  assert.equal(trial(output(), { status: 1 }).why, 'the run ended in an error (exit 1)');
  assert.equal(trial('Error: not logged in', { status: 1 }).why, 'the run printed no JSON (exit 1)');
  assert.equal(trial(output({ result: 'Looks fine to me.' })).why, 'the answer holds no findings list');
});

test('runBench runs every case in every arm, one at a time, cooling down between runs', async () => {
  const order = [];
  const sleeps = [];
  const seen = [];
  const records = await runBench({
    cases: CASES.slice(0, 2), arms: ARMS, trials: 2,
    snapshotOf: (id) => `/snap/${id}`,
    env: { PATH: '/bin', ANTHROPIC_API_KEY: 'the-default-key' }, benchKey: 'the-bench-key',
    spawn: (args, { cwd, env }) => { order.push(`${cwd} ${args[args.indexOf('--max-turns') + 1]} ${env.ANTHROPIC_API_KEY}`); return { status: 0, stdout: output() }; },
    readCanary: () => canary(),
    sleep: async (ms) => { sleeps.push(ms); },
    cooldownMs: 5000,
    onTrial: (record) => seen.push(record),
  });
  assert.equal(records.length, 2 * 2 * 2);
  assert.deepEqual(seen, records);
  // Trial by trial, case by case, arm by arm: every run with the bench key.
  assert.deepEqual(order.slice(0, 4), [
    `/snap/${CASES[0].id} 40 the-bench-key`, `/snap/${CASES[0].id} 60 the-bench-key`,
    `/snap/${CASES[1].id} 40 the-bench-key`, `/snap/${CASES[1].id} 60 the-bench-key`,
  ]);
  assert.deepEqual(records.map((r) => r.trial), [1, 1, 1, 1, 2, 2, 2, 2]);
  // A pause before every run but the first.
  assert.deepEqual(sleeps, Array(7).fill(5000));
  await assert.rejects(runBench({ cases: CASES, arms: ARMS, trials: 1, snapshotOf: () => '/x', env: {}, benchKey: '', spawn: () => { throw new Error('not run'); }, readCanary: () => [], sleep: async () => {} }), /its own API key/);
});

test('an invalid trial is counted and paid for, and scores nothing', () => {
  const trials = [
    { arm: '4', caseId: CASES[0].id, trial: 1, valid: true, findings: [FINDING], costUsd: 0.4 },
    { arm: '4', caseId: CASES[0].id, trial: 2, valid: false, why: 'the run ended in an error (exit 1)', findings: [], costUsd: 0.1 },
    { arm: '4', caseId: CASES[2].id, trial: 1, valid: false, why: 'x', findings: [], costUsd: 0.2 },
  ];
  const summary = summarize(CASES, trials);
  assert.deepEqual(summary['4'], { trials: 1, plantedTrials: 1, catches: 1, falsePositives: 0, costUsd: 0.7, invalid: 2, catchRate: 1, caughtCases: [CASES[0].id] });
  assert.deepEqual(summaryLines(summary), ['Arm 4: 1 of 1 planted trials caught (100%); 0 false positives on decoys; $0.70; 2 invalid trials, not scored']);
});

test('command line: bench run refuses before it starts anything', (t) => {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.write('.lab/tmp/cases.json', JSON.stringify(CASES));
  repo.write('.lab/tmp/arms.json', JSON.stringify(ARMS));
  repo.write('.lab/tmp/bad-arms.json', JSON.stringify([{ id: '4', prompt: 'x' }]));
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, CLAUDECODE: _c, LAB_BENCH_API_KEY: _k, ...env } = repo.env;
  const lab = (extraEnv, ...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'bench', 'run', ...args], { cwd: repo.root, env: { ...env, ...extraEnv }, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const full = ['.lab/tmp/cases.json', '.lab/tmp/arms.json', '--trials', '3', '--snapshots', '.lab/tmp/snapshots', '--out', '.lab/tmp/trials.json'];
  const KEY = { LAB_BENCH_API_KEY: 'bench-key' };
  // Inside a session, without a key, over the limit, without snapshots: each stops it.
  assert.match(lab({ ...KEY, CLAUDECODE: '1' }, ...full, '--spend-limit', '100').out, /^This is a Claude Code shell\./);
  assert.match(lab({}, ...full, '--spend-limit', '100').out, /^Set LAB_BENCH_API_KEY /);
  const over = lab(KEY, ...full, '--spend-limit', '50');
  assert.equal(over.code, 1);
  assert.match(over.out, /4 cases x 2 arms x 3 trials = 24 runs, at most \$72\.00\.\nThat is over the limit of \$50\.00 you gave\. Nothing was started\.\n$/);
  const noSnapshots = lab(KEY, ...full, '--spend-limit', '100');
  assert.equal(noSnapshots.code, 1);
  assert.match(noSnapshots.out, /These cases have no snapshot folder with the kit in it under \.lab\/tmp\/snapshots: cart-total-off-by-one, .*Nothing was started\.\n$/);
  assert.match(lab(KEY, '.lab/tmp/cases.json', '.lab/tmp/bad-arms.json', '--trials', '1', '--snapshots', 'x', '--out', 'y', '--spend-limit', '5').out, /^The bench cannot run:\n- arm 4: a trial needs --max-turns\n/);
  assert.equal(lab(KEY, '.lab/tmp/cases.json', '.lab/tmp/arms.json').code, 2, 'the limits are not optional');
  assert.equal(existsSync(path.join(repo.root, '.lab', 'tmp', 'trials.json')), false);
});
