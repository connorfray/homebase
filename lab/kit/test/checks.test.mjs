// `lab check`, through the command line, with stand-in project commands.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { KIT } from '../bin/installer.mjs';
import { failedTests, readReport, readResults, runChecks } from '../files/.lab/lib/checks.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { loadSchema, readState, updateState, writeState } from '../files/.lab/lib/state.mjs';
import { fakeVitest, makeRepo, STOP_AFTER_MS } from './helpers.mjs';

const SHA256 = 'b'.repeat(64);
const ISO = '2026-12-19T17:31:36Z';
// A stand-in test runner: writes a Vitest-shaped report to $LAB_REPORT_FILE. What it
// reports comes from tools/outcome.json, so a test can change it between runs.
const FAKE_RUNNER = `
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const o = JSON.parse(readFileSync('tools/outcome.json', 'utf8'));
const runs = existsSync('.lab/tmp/runs') ? Number(readFileSync('.lab/tmp/runs', 'utf8')) + 1 : 1;
writeFileSync('.lab/tmp/runs', String(runs));
const failed = o.failOnce && runs > 1 ? 0 : o.failed;
if (!o.noReport) {
  writeFileSync(process.env.LAB_REPORT_FILE, JSON.stringify({
    numTotalTests: o.passed + failed + o.skipped, numPassedTests: o.passed + (o.failed - failed), numFailedTests: failed, numPendingTests: o.skipped,
    testResults: [{ assertionResults: Array.from({ length: failed }, () => ({ status: 'failed', failureMessages: [o.crash ? 'TypeError: x is not a function' : 'AssertionError: expected 2 to be 6'] })) }],
  }));
}
console.log('fake runner: ' + failed + ' failed');
process.exit(failed > 0 || o.exit ? 1 : 0);
`;
const projectWith = (commands, overrides = {}) => ({
  commands, extraRiskGlobs: [], oneWayDoorGlobs: [], trustBoundaryGlobs: [], contractGlobs: [], ignoreForSize: [],
  regressionDir: 'test/regression', githubPlan: 'pro', gateMode: 'observe', reviews: 'off',
  outsideReview: { providers: [], tiers: [], mode: 'off', spotRate: 0 },
  budgets: {
    docs: { targetUsd: 0.4, ceilingUsd: 1.5 }, quick: { targetUsd: 0.85, ceilingUsd: 3 },
    standard: { targetUsd: 3.55, ceilingUsd: 10 }, critical: { targetUsd: 7.7, ceilingUsd: 22 },
  },
  deploy: { mode: 'none' },
  ...overrides,
});
const COMMANDS = { typecheck: 'node tools/ok.mjs typecheck', unit: 'node tools/runner.mjs', build: 'node tools/ok.mjs build' };
const OUTCOME = { passed: 5, failed: 0, skipped: 1 };

function change(t, { project = projectWith(COMMANDS), outcome = OUTCOME } = {}) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n');
  repo.write('.lab/project.json', `${JSON.stringify(project)}\n`);
  repo.write('tools/runner.mjs', FAKE_RUNNER);
  repo.write('tools/ok.mjs', "console.log('ok: ' + process.argv[2]);\n");
  repo.write('tools/outcome.json', JSON.stringify(outcome));
  const base = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  writeState(repo.root, 'lab/x', {
    base, phase: 'build',
    lane: { predicted: 'quick', computed: null, labeled: null, raised: null, effective: 'quick', reasons: [] },
    task: { text: 'add a cart total', promptSha256: SHA256 },
    approvals: [], decisions: [], checks: [], acceptance: [], reviews: [],
    meter: { reliable: false, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: 3, prSpendUsd: 0, raisesUsd: [] },
    canaries: {}, outsideText: [],
  });
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const lab = (...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], { cwd: repo.root, env, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const state = () => readState(repo.root, 'lab/x');
  const setOutcome = (o) => {
    repo.write('tools/outcome.json', JSON.stringify(o));
    repo.commit('change the outcome');
  };
  return { repo, lab, state, setOutcome };
}

test('a passing run records every check with the tree and moves the change on', (t) => {
  const { repo, lab, state } = change(t);
  repo.write('src/cart.ts', 'export const total = () => 6;\n');
  repo.commit('Add the total');
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  const run = lab('check');
  assert.equal(run.code, 0, run.out + run.err);
  assert.match(run.out, new RegExp(`^Checks for lane quick, on tree ${tree.slice(0, 12)}:\\n`));
  assert.match(run.out, /- secrets: pass\n- diff-guard: pass\n- typecheck: pass\n- lint: UNMAPPED\n- depcruise: UNMAPPED\n- unit: pass \(5 tests, 1 skipped\)\n/);
  const now = state();
  assert.deepEqual(validate(loadSchema('state'), now), []);
  // gitleaks adds a check of its own where it is installed (the laptop, not CI runners).
  now.checks = now.checks.filter((c) => c.name !== 'gitleaks');
  assert.deepEqual(now.checks.map((c) => [c.name, c.exit, c.tree === tree]), [
    ['secrets', 0, true], ['diff-guard', 0, true], ['typecheck', 0, true], ['unit', 0, true],
  ]);
  assert.deepEqual([now.checks[3].testsRun, now.checks[3].skipped, now.checks[3].cmd], [5, 1, 'node tools/runner.mjs']);
  assert.deepEqual([now.phase, now.lane.computed, now.lane.effective], ['receipt', 'quick', 'quick']);
});

test('the checks run on a committed tree, and only when something changed', (t) => {
  const { repo, lab, state } = change(t);
  assert.match(lab('check').out, /^Nothing has changed on this branch yet\./);
  repo.write('src/cart.ts', 'x\n');
  const dirty = lab('check');
  assert.equal(dirty.code, 1);
  assert.match(dirty.out, /^Commit your work first/);
  assert.deepEqual(state().checks, []);
});

test('failedTests names each failed test with the first line of why', (t) => {
  const repo = makeRepo(t);
  const file = path.join(repo.root, 'report.json');
  const read = (value) => {
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return failedTests(file);
  };
  // Shaped as Vitest 5.1.2 and Playwright 1.66.1 write them.
  const vitest = {
    numTotalTests: 3,
    testResults: [{ assertionResults: [
      { fullName: 'cart > multiplies by quantity', status: 'failed', failureMessages: ['AssertionError: expected 5 to be 6 // Object.is equality\n    at file.ts:6:21'] },
      { fullName: 'cart > is a number', status: 'passed', failureMessages: [] },
      { fullName: 'cart > crashes', status: 'failed', failureMessages: ["\n\nTypeError: Cannot read properties of undefined (reading 'call')\n    at x"] },
    ] }],
  };
  assert.deepEqual(read(vitest), ['cart > multiplies by quantity: AssertionError: expected 5 to be 6 // Object.is equality', "cart > crashes: TypeError: Cannot read properties of undefined (reading 'call')"]);
  const playwright = { stats: { expected: 1, unexpected: 1 }, suites: [{ specs: [{ title: 'passes', tests: [{ status: 'expected', results: [{ status: 'passed' }] }] }], suites: [{ specs: [{ title: 'checkout shows the total', tests: [{ status: 'unexpected', results: [{ status: 'failed', error: { message: '\u001b[2mError: expect(\u001b[22mreceived\u001b[2m).toBe(expected)\n\nExpected: 3' } }] }] }] }] }] };
  assert.deepEqual(read(playwright), ['checkout shows the total: Error: expect(received).toBe(expected)']);
  assert.deepEqual(read({ numTotalTests: 1, testResults: [{ assertionResults: [{ status: 'failed' }] }] }), ['a test: ']);
  assert.equal(read({ numTotalTests: 1, testResults: [{ assertionResults: [{ fullName: 'x'.repeat(300), status: 'failed', failureMessages: ['y'] }] }] })[0].length, 200);
  assert.deepEqual(read('not json'), []);
  assert.deepEqual(read({ tests: 5 }), []);
  assert.deepEqual(failedTests(path.join(repo.root, 'missing.json')), []);
});

test('a failing test fails the step, with the reason and the failed test', (t) => {
  const { repo, lab, state } = change(t, { outcome: { passed: 4, failed: 1, skipped: 0 } });
  repo.write('src/cart.ts', 'x\n');
  repo.commit('Add the total');
  const run = lab('check');
  assert.equal(run.code, 1);
  // The failed test and why, from the report, not the end of the runner's own output.
  assert.match(run.out, /- unit: FAIL \(a test failed\)\n {4}a test: AssertionError: expected 2 to be 6\n/);
  assert.doesNotMatch(run.out, /fake runner: 1 failed/);
  const now = state();
  assert.deepEqual([now.phase, now.checks.find((c) => c.name === 'unit').failKind], ['check', 'assertion']);
  assert.match(lab('next').out, /^Step 5, check \(lane quick\)\. A check failed/);
});

test('zero tests, or no report, is a failure whatever the exit code says', (t) => {
  const zero = change(t, { outcome: { passed: 0, failed: 0, skipped: 3 } });
  zero.repo.write('src/a.ts', 'x\n');
  zero.repo.commit('a');
  assert.match(zero.lab('check').out, /- unit: FAIL \(no test ran\)/);
  assert.equal(zero.state().checks.find((c) => c.name === 'unit').failKind, 'zero-tests');

  const silent = change(t, { outcome: { passed: 9, failed: 0, skipped: 0, noReport: true } });
  silent.repo.write('src/a.ts', 'x\n');
  silent.repo.commit('a');
  const run = silent.lab('check');
  assert.equal(run.code, 1);
  assert.match(run.out, /- unit: FAIL \(the run left no test report\)/);
});

test('a check the time limit stopped says so and how to raise it, and is not run again', (t) => {
  const { repo, state } = change(t);
  const slow = "import { appendFileSync } from 'node:fs';\nappendFileSync('../runs.txt', process.argv[2] + ' ');\nconsole.log('slow: ' + process.argv[2]);\nsetTimeout(() => {}, 60_000);\n";
  repo.write('tools/slow.mjs', slow);
  repo.write('tools/slow-lint.mjs', slow);
  repo.commit('slow tools');
  const lanes = JSON.parse(readFileSync(path.join(KIT, 'files', '.lab', 'lanes.json'), 'utf8'));
  const project = projectWith({ typecheck: 'node tools/ok.mjs typecheck', lint: 'node tools/slow-lint.mjs eslint', unit: 'node tools/slow.mjs unit' });
  const run = runChecks({ root: repo.root, state: state(), lanes, project, limitMs: STOP_AFTER_MS });
  assert.equal(readFileSync(path.join(repo.root, '..', 'runs.txt'), 'utf8'), 'eslint unit ', 'each slow command ran once');
  const why = `the lab's ${STOP_AFTER_MS / 60_000}-minute time limit stopped it; \`checkTimeoutMinutes\` in .lab/project.json raises it, up to 60`;
  assert.equal(run.ok, false);
  assert.ok(run.lines.includes(`- lint: FAIL (${why})`), run.lines.join('\n'));
  assert.ok(run.lines.includes(`- unit: FAIL (${why})`), run.lines.join('\n'));
  // What it had printed by then is still shown.
  assert.ok(run.lines.includes('    slow: unit'), run.lines.join('\n'));
  for (const name of ['lint', 'unit']) {
    const check = run.checks.find((c) => c.name === name);
    assert.deepEqual([check.failKind, check.exit, check.flaky], ['timeout', 1, false], name);
  }
  // The state takes the new reason.
  assert.deepEqual(validate(loadSchema('state'), { ...state(), checks: run.checks }), []);
});

test('a test that fails once and passes on a rerun is flaky, reported, and does not block', (t) => {
  const { repo, lab, state } = change(t, { outcome: { passed: 4, failed: 1, skipped: 0, failOnce: true } });
  repo.write('src/a.ts', 'x\n');
  repo.commit('a');
  const run = lab('check');
  assert.equal(run.code, 0, run.out);
  // It names the test: the report of the run that passed no longer can.
  assert.match(run.out, /- unit: pass, flaky: failed once and passed on a rerun \(5 tests, 0 skipped\)\n {4}a test: AssertionError: expected 2 to be 6\n(?! {4})/);
  const unit = state().checks.find((c) => c.name === 'unit');
  assert.deepEqual([unit.flaky, unit.exit], [true, 0]);
  // The first three by name, and how many more there were.
  const many = change(t, { outcome: { passed: 4, failed: 5, skipped: 0, failOnce: true } });
  many.repo.write('src/a.ts', 'x\n');
  many.repo.commit('a');
  assert.match(many.lab('check').out, /passed on a rerun \(9 tests, 0 skipped\)\n( {4}a test: AssertionError: expected 2 to be 6\n){3} {4}and 2 more\n(?! {4})/);
  // A crash is not a flaky assertion: it is not rerun.
  const crash = change(t, { outcome: { passed: 4, failed: 1, skipped: 0, failOnce: true, crash: true } });
  crash.repo.write('src/a.ts', 'x\n');
  crash.repo.commit('a');
  assert.equal(crash.lab('check').code, 1);
});

test('a check the lane needs that is not mapped is UNMAPPED and never green', (t) => {
  const { repo, lab, state } = change(t, { project: projectWith({ unit: 'node tools/runner.mjs' }) });
  repo.write('src/a.ts', 'x\n');
  repo.commit('a');
  const run = lab('check');
  assert.equal(run.code, 1);
  assert.match(run.out, /- typecheck: UNMAPPED \(the quick lane needs it: map it in \.lab\/project\.json\)/);
  assert.deepEqual(state().checks.find((c) => c.name === 'typecheck'), {
    name: 'typecheck', cmd: 'UNMAPPED', failKind: 'unmapped', exit: 1, testsRun: 0, skipped: 0, tree: repo.git('rev-parse', 'HEAD^{tree}'), flaky: false,
  });
});

test('the lane rises with what the diff shows, and with it the checks and the ceiling', (t) => {
  const { repo, lab, state } = change(t, { project: projectWith(COMMANDS, { reviews: 'on' }) });
  repo.write('src/auth/login.ts', 'export const login = () => true;\n');
  repo.commit('Add login');
  const run = lab('check');
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /^Checks for lane critical, /);
  assert.match(run.out, /- build: pass\n- migrations: UNMAPPED\n- e2e: UNMAPPED/);
  const now = state();
  assert.deepEqual([now.lane.computed, now.lane.effective, now.budget.ceilingUsd, now.phase], ['critical', 'critical', 22, 'review']);
  assert.match(now.lane.reasons.join('\n'), /src\/auth\/login\.ts matches risk path/);
  // A docs-only change runs just the built-in checks.
  const docs = change(t);
  docs.repo.write('README.md', '# Test repo\n\nMore.\n');
  docs.repo.commit('Docs');
  updateState(docs.repo.root, 'lab/x', (s) => {
    s.lane.effective = 'docs';
  });
  assert.equal(docs.lab('check').out.split('\n').filter((l) => l.startsWith('- ') && !l.startsWith('- gitleaks')).length, 2);
});

test('a secret in the diff fails the step', (t) => {
  const { repo, lab } = change(t);
  const token = ['ghp', '_', 'A1b2C3d4E5'.repeat(4)].join('');
  repo.write('src/config.ts', `export const token = "${token}";\n`);
  repo.commit('Add config');
  const run = lab('check');
  assert.equal(run.code, 1);
  assert.match(run.out, /- secrets: FAIL \(src\/config\.ts:1 a GitHub token\)/);
  assert.doesNotMatch(run.out, new RegExp(token));
});

test('diff-guard items become a card, and Connor\'s `diff-guard ok` clears them', (t) => {
  const { repo, lab, state } = change(t);
  repo.write('src/cart.test.ts', "it.skip('adds', () => { expect(1).toBe(1); });\n");
  repo.commit('Skip a test');
  const run = lab('check');
  assert.equal(run.code, 1);
  assert.match(run.out, /- diff-guard: FAIL \(skip needs Connor's decision\)/);
  assert.match(run.out, /NEEDS CONNOR: the change has diff-guard items only he can allow\./);
  assert.match(run.out, /`diff-guard ok <rule>\[,<rule>\] <reason>`, `stop`/);
  assert.deepEqual(state().pendingCard, { id: 'diff-guard', replies: ['diff-guard ok <rule>[,<rule>] <reason>', 'stop'] });
  assert.match(lab('next').out, /^NEEDS CONNOR/);
  // The prompt hook records his reply and closes the card.
  updateState(repo.root, 'lab/x', (s) => {
    s.approvals.push({ kind: 'diff-guard ok', value: 'diff-guard ok skip flaky on CI, tracked in #7', promptSha256: SHA256, at: ISO });
    delete s.pendingCard;
  });
  const again = lab('check');
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /- diff-guard: pass/);
  assert.equal(state().phase, 'receipt');
});

test('a fall in the test count becomes the same card, and the same reply clears it', (t) => {
  const { repo, lab, state } = change(t, { project: projectWith({ ...COMMANDS, unit: 'npx vitest run' }) });
  fakeVitest(repo, '5.1.2');
  repo.write('tests.txt', 'adds\nremoves\nclears\n');
  const base = repo.commit('three tests');
  updateState(repo.root, 'lab/x', (s) => {
    s.base = base;
    s.lane.effective = 'standard';
  });
  repo.write('tests.txt', 'adds\nremoves\n');
  repo.commit('Drop a test');
  const run = lab('check');
  assert.equal(run.code, 1, run.out);
  assert.match(run.out, /- ratchet: FAIL \(unit: 2 tests, down from 3 on the base; deleted-test needs Connor's decision\)/);
  assert.match(run.out, /NEEDS CONNOR: the change has diff-guard items only he can allow\./);
  assert.match(run.out, /listed under diff-guard or ratchet/);
  assert.deepEqual(state().pendingCard, { id: 'diff-guard', replies: ['diff-guard ok <rule>[,<rule>] <reason>', 'stop'] });
  updateState(repo.root, 'lab/x', (s) => {
    s.approvals.push({ kind: 'diff-guard ok', value: 'diff-guard ok deleted-test the button is gone', promptSha256: SHA256, at: ISO });
    delete s.pendingCard;
  });
  const again = lab('check');
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /- ratchet: pass \(unit 2\)/);
  assert.equal(state().phase, 'receipt');
});

// A change in the standard lane, whose tests are those of the stand-in Vitest.
function counted(t, before, after) {
  const made = change(t, { project: projectWith({ ...COMMANDS, unit: 'npx vitest run' }) });
  fakeVitest(made.repo, '4.1.11');
  made.repo.write('tests.txt', before);
  const base = made.repo.commit('tests');
  updateState(made.repo.root, 'lab/x', (s) => {
    s.base = base;
    s.lane.effective = 'standard';
  });
  made.repo.write('tests.txt', after);
  made.repo.write('src/a.ts', 'x\n');
  made.repo.commit('change');
  return made;
}

test('an app whose tests a function makes passes the count: they ran', (t) => {
  const { lab } = counted(t, 'made one\nmade two\n', 'made one\nmade two\n');
  const run = lab('check');
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /- unit: pass \(2 tests, 0 skipped\)/);
  assert.match(run.out, /- ratchet: pass \(unit 0\)\n {2}Not counted, since a function makes their tests: src\/a\.test\.ts/);
});

test("the project's own time limit holds for the count too", (t) => {
  const { repo, state } = counted(t, 'adds\n', 'adds\n');
  repo.write('slow.txt', 'x\n');
  repo.commit('listing takes long');
  const lanes = JSON.parse(readFileSync(path.join(KIT, 'files', '.lab', 'lanes.json'), 'utf8'));
  const run = runChecks({ root: repo.root, state: state(), lanes, project: projectWith({ ...COMMANDS, unit: 'npx vitest run' }), limitMs: STOP_AFTER_MS });
  const stopped = `- ratchet: FAIL (unit: the tests could not be listed (the lab's ${STOP_AFTER_MS / 60_000}-minute time limit stopped it; \`checkTimeoutMinutes\` in .lab/project.json raises it, up to 60)`;
  assert.ok(run.lines.some((line) => line.startsWith(stopped)), run.lines.join('\n'));
});

// A change to src/a.test.ts, whose tests are "adds" and "reads" on the base. `ran` names those
// that run on the change.
const TESTS = "it('adds', () => { expect(1).toBe(1); });\nit('reads', () => { expect(2).toBe(2); });\n";
function retested(t, after, ran, { unit = 'npx vitest run' } = {}) {
  const project = projectWith({ typecheck: COMMANDS.typecheck, unit });
  const made = change(t, { project });
  fakeVitest(made.repo, '5.1.2');
  made.repo.write('tests.txt', 'adds\nreads\n');
  made.repo.write('src/a.test.ts', TESTS);
  const base = made.repo.commit('two tests');
  updateState(made.repo.root, 'lab/x', (s) => {
    s.base = base;
  });
  made.repo.write('src/a.test.ts', after);
  made.repo.write('ran.txt', ran.join('\n'));
  made.repo.commit('change the tests');
  const lanes = JSON.parse(readFileSync(path.join(KIT, 'files', '.lab', 'lanes.json'), 'utf8'));
  const run = (options) => runChecks({ root: made.repo.root, state: made.state(), lanes, project, ...options });
  return { ...made, run };
}
const OFF = `if (process.env.DB) {\n  beforeAll(seed);\n  ${TESTS.replace('\n', '\n}\n')}`;

test('a test that a change keeps from running becomes the same card, by what the run says', (t) => {
  const { repo, lab, state } = retested(t, OFF, ['reads']);
  const run = lab('check');
  assert.equal(run.code, 1, run.out);
  assert.match(run.out, /- diff-guard: pass\n/, 'no line of the diff shows it');
  assert.match(run.out, /- unit: pass \(1 tests, 1 skipped\)\n- diff-guard, by what ran: FAIL \(skip needs Connor's decision\)\n {4}skip: src\/a\.test\.ts:3 adds: did not run\n/);
  assert.match(run.out, /NEEDS CONNOR: the change has diff-guard items only he can allow\./);
  assert.deepEqual(state().pendingCard, { id: 'diff-guard', replies: ['diff-guard ok <rule>[,<rule>] <reason>', 'stop'] });
  // One entry holds what both looked for, and it is not green.
  assert.deepEqual(state().checks.filter(({ name }) => name === 'diff-guard').map(({ exit, failKind }) => [exit, failKind]), [[1, 'found']]);
  updateState(repo.root, 'lab/x', (s) => {
    s.approvals.push({ kind: 'diff-guard ok', value: 'diff-guard ok skip needs the database', promptSha256: SHA256, at: ISO });
    delete s.pendingCard;
  });
  const again = lab('check');
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /- diff-guard, by what ran: pass \(Connor allowed skip\)\n {4}skip: src\/a\.test\.ts:3 adds: did not run\n/);
  assert.equal(state().phase, 'receipt');
});

test('what ran is held against the base only where the run can tell', (t) => {
  const { run } = retested(t, OFF, ['reads']);
  const said = (result) => result.lines.filter((line, i) => /by what ran|did not run/.test(line) || /by what ran/.test(result.lines[i - 1]));
  assert.deepEqual([run().ok, run().open], [false, ['skip']]);
  // After a merge it only reports, and files the kit's own PR may change are not judged.
  const merged = run({ guardReportsOnly: true });
  assert.deepEqual([merged.ok, merged.open, said(merged)], [true, [], ['- diff-guard, by what ran: not judged after a merge (decided on the PR: skip)', '    skip: src/a.test.ts:3 adds: did not run']]);
  assert.deepEqual([run({ exempt: ({ file }) => file === 'src/a.test.ts' }).ok, said(run({ exempt: () => true }))], [true, []]);
  assert.deepEqual(said(run({ builtinsOnly: true })), []);
  // A run of some tests by name says nothing of the others.
  for (const unit of ['npx vitest run -t reads', 'npx vitest run --testNamePattern=reads']) {
    const some = retested(t, OFF, ['reads'], { unit }).run();
    assert.deepEqual([some.ok, said(some)], [true, []], unit);
  }
  assert.deepEqual(said(retested(t, OFF, ['reads'], { unit: 'npx vitest run --testTimeout=9' }).run()).length, 2);
});

test('an item of the diff is not named twice, and a new test that did not run is only named', (t) => {
  const skipped = retested(t, TESTS.replace("it('adds'", "it.skip('adds'"), ['reads']).run();
  assert.deepEqual(skipped.lines.filter((line) => /guard|skip:/.test(line)), ["- diff-guard: FAIL (skip needs Connor's decision)", "    skip: src/a.test.ts:1 it.skip('adds', () => { expect(1).toBe(1); });"]);
  const fresh = retested(t, `${TESTS}it.skipIf(!process.env.DB)('writes', () => {});\n`, ['adds', 'reads']).run();
  assert.deepEqual([fresh.ok, fresh.lines.slice(-2)], [true, ['- new tests that did not run:', '    skip: src/a.test.ts:3 writes: did not run']]);
  // The first few of each rule are shown.
  const many = retested(t, `if (process.env.DB) {\n${TESTS}}\n${['a', 'b', 'c', 'd', 'e'].map((name) => `it.todo('${name}');`).join('\n')}\n`, ['none']).run();
  assert.deepEqual(many.lines.filter((line) => line.startsWith('    ')), ["    todo: src/a.test.ts:5 it.todo('a');", "    todo: src/a.test.ts:6 it.todo('b');", "    todo: src/a.test.ts:7 it.todo('c');", '    todo: and 2 more', '    skip: src/a.test.ts:2 adds: did not run', '    skip: src/a.test.ts:3 reads: did not run']);
});

test('readResults: what the tests of each file did, by the full titles', (t) => {
  const repo = makeRepo(t);
  const file = path.join(repo.root, 'report.json');
  const read = (testResults, root = repo.root) => {
    writeFileSync(file, typeof testResults === 'string' ? testResults : JSON.stringify({ numTotalTests: 1, testResults }));
    return Object.fromEntries(readResults(file, root));
  };
  const tests = [{ ancestorTitles: ['cart', 'totals'], title: 'adds', status: 'passed' }, { ancestorTitles: [], title: 'reads', status: 'failed' }, ...['skipped', 'pending', 'todo'].map((status) => ({ ancestorTitles: [], title: status, status }))];
  const ran = [{ titles: ['cart', 'totals', 'adds'], ran: true }, { titles: ['reads'], ran: true }, ...['skipped', 'pending', 'todo'].map((status) => ({ titles: [status], ran: false }))];
  assert.deepEqual(read([{ name: `${repo.root}/src/a.test.ts`, assertionResults: tests }]), { 'src/a.test.ts': ran });
  // Vitest writes slashes on Windows, and the drive letter in either case.
  assert.deepEqual(read([{ name: 'c:/Repo/src/A.test.ts', assertionResults: tests }], 'C:\\Repo\\'), { 'src/A.test.ts': ran });
  assert.deepEqual(read([{ name: '/elsewhere/a.test.ts', assertionResults: tests }, { name: `${repo.root}-two/a.test.ts`, assertionResults: tests }]), {});
  // Two projects of one config that each run the file, and a file without tests.
  assert.deepEqual(read([{ name: `${repo.root}/a.test.ts`, assertionResults: tests.slice(0, 1) }, { name: `${repo.root}/a.test.ts`, assertionResults: tests.slice(1, 2) }, { name: `${repo.root}/b.test.ts` }]), { 'a.test.ts': ran.slice(0, 2), 'b.test.ts': [] });
  for (const other of ['not json', '{"stats": {}}', 'null']) assert.deepEqual(read(other), {}, other);
  assert.equal(readResults(path.join(repo.root, 'missing.json'), repo.root).size, 0);
});

test('a re-run on a new tree replaces the older results of the same checks', (t) => {
  const { repo, lab, state, setOutcome } = change(t, { outcome: { passed: 4, failed: 1, skipped: 0 } });
  repo.write('src/a.ts', 'x\n');
  repo.commit('a');
  assert.equal(lab('check').code, 1);
  setOutcome({ passed: 5, failed: 0, skipped: 0 });
  assert.equal(lab('check').code, 0);
  const now = state();
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  assert.equal(now.checks.filter((c) => c.name !== 'gitleaks').length, 4);
  assert.ok(now.checks.every((c) => c.tree === tree && c.exit === 0));
  assert.equal(now.phase, 'receipt');
});

test('readReport: Vitest and Playwright reports, and anything else is unreadable', (t) => {
  const repo = makeRepo(t);
  const file = path.join(repo.root, 'report.json');
  const read = (value) => {
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return readReport(file);
  };
  assert.deepEqual(read({ numTotalTests: 6, numPassedTests: 5, numFailedTests: 0, numPendingTests: 1, numTodoTests: 0, testResults: [] }), { testsRun: 5, skipped: 1, failed: 0, assertion: false });
  assert.deepEqual(read({ stats: { expected: 7, unexpected: 1, flaky: 1, skipped: 2 } }), { testsRun: 9, skipped: 2, failed: 1, assertion: false });
  // Playwright failures, shaped as Playwright 1.66.1 writes them. Only a failed `expect`
  // is an assertion failure: a crash and a timeout are not.
  const pw = (...results) => ({
    stats: { expected: 0, unexpected: results.length, flaky: 0, skipped: 0 },
    suites: [{ specs: [], suites: [{ specs: results.map((result) => ({ title: 't', tests: [{ status: 'unexpected', results: [{ status: 'passed' }, result] }] })) }] }],
  });
  const expectFailed = { status: 'failed', error: { message: '\u001b[2mError: expect(\u001b[22mreceived\u001b[2m).toBe(expected)\n\nExpected: 3\nReceived: 2' } };
  const crashed = { status: 'failed', error: { message: "TypeError: Cannot read properties of undefined (reading 'call')" } };
  const timedOut = { status: 'timedOut', error: { message: 'Test timeout of 300ms exceeded.' } };
  assert.equal(read(pw(expectFailed)).assertion, true);
  assert.equal(read(pw(expectFailed, expectFailed)).assertion, true);
  assert.equal(read(pw(crashed)).assertion, false);
  assert.equal(read(pw(timedOut)).assertion, false);
  assert.equal(read(pw(expectFailed, crashed)).assertion, false, 'every failure must be an assertion');
  assert.equal(read(pw()).assertion, false);
  // A test that passed on a retry is not a failure, whatever its first result was.
  assert.equal(read({ stats: { expected: 1, unexpected: 0, flaky: 1, skipped: 0 }, suites: [{ specs: [{ tests: [{ status: 'flaky', results: [crashed, { status: 'passed' }] }] }] }] }).assertion, false);
  assert.equal(read('not json'), null);
  assert.equal(read({ tests: 5 }), null);
  assert.equal(readReport(path.join(repo.root, 'missing.json')), null);
});
