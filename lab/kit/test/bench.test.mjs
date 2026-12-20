// lab-bench: labels, scoring and comparison (PROTOCOL.md section 14).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { caseProblems, claudeArgs, compareArms, labelHash, planLines, scoreTrial, summarize, summaryLines, trialEnv } from '../files/.lab/lib/bench.mjs';
import { makeRepo } from './helpers.mjs';

const CASES = JSON.parse(readFileSync(new URL('../bench/smoke.example.json', import.meta.url), 'utf8'));
const [TOTAL, SESSION, DECOY] = CASES;
const finding = (file, start, end = start, severity = 'P1') => ({ severity, file, line_start: start, line_end: end });

test('the example cases are usable; broken ones are named', () => {
  assert.deepEqual(caseProblems(CASES), []);
  assert.deepEqual(caseProblems([]), ['there are no cases']);
  const problems = caseProblems([
    { id: 'a', kind: 'planted', file: 'x.ts', hunkStart: 1, hunkEnd: 16 },
    { id: 'a', kind: 'planted', file: '', hunkStart: 5, hunkEnd: 2 },
    { id: 'b', kind: 'maybe' },
    { kind: 'planted' },
  ]);
  assert.deepEqual(problems, [
    'a: the hunk is 16 lines; the most is 15',
    'a: the id is used twice',
    'a: a planted case names its file',
    'a: hunkStart and hunkEnd must be line numbers, in order',
    'b: kind must be "planted" or "decoy"',
    'a case has no id',
    'there is no clean decoy: false positives could not be counted',
  ]);
});

test('the label hash ignores order and path style, and changes with any label', () => {
  const hash = labelHash(CASES);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(labelHash([...CASES].reverse()), hash);
  assert.equal(labelHash(CASES.map((c) => (c.file ? { hunkEnd: c.hunkEnd, hunkStart: c.hunkStart, file: `.\\${c.file.replaceAll('/', '\\')}`, kind: c.kind, id: c.id } : c))), hash);
  assert.notEqual(labelHash(CASES.map((c) => (c.id === TOTAL.id ? { ...c, hunkEnd: 19 } : c))), hash);
  assert.notEqual(labelHash(CASES.map((c) => (c.id === DECOY.id ? { ...TOTAL, id: DECOY.id } : c))), hash);
});

test('a catch is a P0 or P1 on the planted file within 3 lines of the hunk', () => {
  // The hunk is lines 12 to 18 of packages/core/src/total.ts.
  const caught = (...findings) => scoreTrial(TOTAL, findings).caught;
  assert.equal(caught(finding(TOTAL.file, 14)), true);
  assert.equal(caught(finding(TOTAL.file, 9)), true, '3 lines above');
  assert.equal(caught(finding(TOTAL.file, 21)), true, '3 lines below');
  assert.equal(caught(finding(TOTAL.file, 8)), false, '4 lines above');
  assert.equal(caught(finding(TOTAL.file, 22)), false, '4 lines below');
  assert.equal(caught(finding(TOTAL.file, 1, 9)), true, 'a range that reaches the window');
  assert.equal(caught(finding(TOTAL.file, 14, 14, 'P0')), true);
  assert.equal(caught(finding(TOTAL.file, 14, 14, 'P2')), false, 'a P2 is not a catch');
  assert.equal(caught(finding('packages/core/src/other.ts', 14)), false, 'another file');
  assert.equal(caught(finding('.\\packages\\core\\src\\total.ts', 14)), true, 'a Windows path to the same file');
  assert.equal(caught(), false);
  assert.deepEqual(scoreTrial(TOTAL, [finding('elsewhere.ts', 1)]), { caught: false, falsePositives: 0 });
  // On a decoy every finding is a false positive, whatever its severity.
  assert.deepEqual(scoreTrial(DECOY, [finding('a.ts', 1), finding('b.ts', 2, 2, 'P2')]), { caught: false, falsePositives: 2 });
  assert.deepEqual(scoreTrial(DECOY, undefined), { caught: false, falsePositives: 0 });
});

const TRIALS = [
  // Arm 4 catches the total bug in 2 of 3 trials, and never the session bug.
  { arm: '4', caseId: TOTAL.id, findings: [finding(TOTAL.file, 14)], costUsd: 0.4 },
  { arm: '4', caseId: TOTAL.id, findings: [finding(TOTAL.file, 15)], costUsd: 0.4 },
  { arm: '4', caseId: TOTAL.id, findings: [], costUsd: 0.4 },
  { arm: '4', caseId: SESSION.id, findings: [finding(SESSION.file, 1)], costUsd: 0.4 },
  { arm: '4', caseId: DECOY.id, findings: [finding('x.ts', 3)], costUsd: 0.4 },
  // Arm 5 catches both, at twice the cost, with a clean decoy.
  { arm: '5', caseId: TOTAL.id, findings: [finding(TOTAL.file, 14)], costUsd: 0.8 },
  { arm: '5', caseId: SESSION.id, findings: [finding(SESSION.file, 42, 42, 'P0')], costUsd: 0.8 },
  { arm: '5', caseId: DECOY.id, findings: [], costUsd: 0.8 },
];

test('summarize counts catches, false positives and cost per arm', () => {
  const summary = summarize(CASES, TRIALS);
  assert.deepEqual(summary['4'], { trials: 5, plantedTrials: 4, catches: 2, falsePositives: 1, costUsd: 2, catchRate: 0.5, caughtCases: [TOTAL.id] });
  assert.deepEqual(summary['5'], { trials: 3, plantedTrials: 2, catches: 2, falsePositives: 0, costUsd: 2.4, catchRate: 1, caughtCases: [SESSION.id, TOTAL.id].sort() });
  assert.deepEqual(summaryLines(summary), [
    'Arm 4: 2 of 4 planted trials caught (50%); 1 false positives on decoys; $2.00',
    'Arm 5: 2 of 2 planted trials caught (100%); 0 false positives on decoys; $2.40',
  ]);
  // A case caught in exactly half of the trials is not counted as caught.
  const half = summarize(CASES, TRIALS.filter((t) => t.arm === '4').slice(1));
  assert.deepEqual(half['4'].caughtCases, []);
  assert.throws(() => summarize(CASES, [{ arm: '4', caseId: 'nope', findings: [] }]), /unknown case: nope/);
});

test('arms are compared on the cases only one of them caught', () => {
  const summary = summarize(CASES, TRIALS);
  assert.deepEqual(compareArms(summary, '4', '5'), { onlyA: [], onlyB: [SESSION.id], both: [TOTAL.id] });
  assert.deepEqual(compareArms(summary, '5', '4'), { onlyA: [SESSION.id], onlyB: [], both: [TOTAL.id] });
  assert.throws(() => compareArms(summary, '4', '9'), /no trials for arm 9/);
});

test('the plan prints the hash and cases x arms x trials x cost', () => {
  const lines = planLines({ cases: CASES, arms: ['4', '5'], trials: 3, costPerTrialUsd: 0.4 });
  assert.deepEqual(lines, [
    `Label hash (post it before the run): ${labelHash(CASES)}`,
    '4 cases x 2 arms x 3 trials x $0.40 a trial = 24 runs, about $9.60',
    'Cases: 2 planted, 2 decoys. Arms: 4, 5.',
  ]);
});

test('a trial runs claude -p with its limits set, never --bare, on the bench key only', () => {
  const args = claudeArgs({ prompt: 'Review the diff.', maxTurns: 30, maxBudgetUsd: 2, permissionMode: 'acceptEdits' });
  assert.deepEqual(args, ['-p', 'Review the diff.', '--output-format', 'json', '--max-turns', '30', '--max-budget-usd', '2', '--permission-mode', 'acceptEdits']);
  assert.equal(args.includes('--bare'), false);
  assert.throws(() => claudeArgs({ prompt: 'x', maxBudgetUsd: 2, permissionMode: 'auto' }), /--max-turns/);
  assert.throws(() => claudeArgs({ prompt: 'x', maxTurns: 5, permissionMode: 'auto' }), /--max-budget-usd/);
  assert.throws(() => claudeArgs({ prompt: 'x', maxTurns: 5, maxBudgetUsd: 2 }), /--permission-mode/);
  const base = { PATH: '/bin', ANTHROPIC_API_KEY: 'the-default-workspace-key' };
  assert.deepEqual(trialEnv(base, 'the-bench-key'), { PATH: '/bin', ANTHROPIC_API_KEY: 'the-bench-key' });
  assert.equal(base.ANTHROPIC_API_KEY, 'the-default-workspace-key', 'the caller\'s environment is not changed');
  assert.throws(() => trialEnv(base, ''), /its own API key/);
});

test('command line: bench plan and bench score', (t) => {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.write('.lab/tmp/cases.json', JSON.stringify(CASES));
  repo.write('.lab/tmp/trials.json', JSON.stringify(TRIALS));
  repo.write('.lab/tmp/bad.json', JSON.stringify([{ id: 'only', kind: 'planted', file: 'a.ts', hunkStart: 1, hunkEnd: 2 }]));
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const lab = (...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'bench', ...args], { cwd: repo.root, env, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const plan = lab('plan', '.lab/tmp/cases.json', '--arms', '4,5', '--trials', '3', '--cost', '0.40');
  assert.equal(plan.code, 0, plan.err);
  assert.match(plan.out, /4 cases x 2 arms x 3 trials x \$0\.40 a trial = 24 runs, about \$9\.60\n/);
  assert.match(plan.out, /This command starts nothing\.\n$/);
  const score = lab('score', '.lab/tmp/cases.json', '.lab/tmp/trials.json', '--compare', '4,5');
  assert.equal(score.code, 0, score.err);
  assert.match(score.out, /Arm 4: 2 of 4 planted trials caught \(50%\)/);
  assert.match(score.out, /Cases only arm 4 caught: none\nCases only arm 5 caught: session-expiry-timezone\n/);
  const bad = lab('plan', '.lab/tmp/bad.json', '--arms', '4', '--trials', '1', '--cost', '1');
  assert.equal(bad.code, 1);
  assert.match(bad.out, /These cases cannot be used:\n- there is no clean decoy/);
  assert.equal(lab('run').code, 2);
  assert.equal(lab('plan', '.lab/tmp/cases.json').code, 2);
});
