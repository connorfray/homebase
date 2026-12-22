// `lab check --ci` and `lab doctor --ci`: what lab-checks runs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { renderRecord } from '../files/.lab/lib/receipt.mjs';
import { fakeVitest, makeRepo } from './helpers.mjs';

const SHA256 = 'b'.repeat(64);
const ISO = '2026-12-19T17:31:36Z';
const RUNNER = `
import { writeFileSync } from 'node:fs';
writeFileSync(process.env.LAB_REPORT_FILE, JSON.stringify({ numTotalTests: 3, numPassedTests: 3, numFailedTests: 0, numPendingTests: 0, testResults: [] }));
`;

// A project with the kit installed on main, and its commands mapped there.
function installed(t, { commands = { typecheck: 'node tools/ok.mjs', unit: 'node tools/runner.mjs' } } = {}) {
  const repo = makeRepo(t);
  repo.write('tools/ok.mjs', "console.log('ok');\n");
  repo.write('tools/runner.mjs', RUNNER);
  repo.commit('the app');
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  const file = path.join(repo.root, '.lab', 'project.json');
  repo.write('.lab/project.json', `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), commands }, null, 2)}\n`);
  const main = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, LAB_BASE_SHA: _b, LAB_LABELS: _l, LAB_PR_BODY: _p, ...env } = repo.env;
  const lab = (args, extra = {}) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], { cwd: repo.root, env: { ...env, ...extra }, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  return { repo, main, lab };
}

// The body of the lab's PR for the current commit, with one reply of Connor's in its receipt.
function bodyWith(repo, reply) {
  const receipt = {
    kind: 'change', kitVersion: '0.1.0', lane: 'quick', head: repo.git('rev-parse', 'HEAD'), tree: repo.git('rev-parse', 'HEAD^{tree}'), reviewMode: 'off', checks: [], flaky: [], acceptance: [],
    scope: { unpredicted: [], growth: 1 }, reviews: [],
    findings: { open: 0, confirmed: 0, fixed: 0, refuted: 0, inconclusive: 0, deferred: 0, accepted: 0, ids: [] },
    redTests: [], approvals: [{ kind: 'diff-guard ok', value: reply, promptSha256: SHA256, at: ISO }],
    decisions: [], hotfix: false, outsideReview: { status: 'none' },
    usage: { tokens: {}, byRole: {}, session: 0, pr: 0, outside: 0, reliable: true }, notVerified: [],
  };
  return `Brief\n\n${renderRecord('receipt', receipt)}`;
}

test('check --ci runs the base branch\'s commands for the computed lane and writes the evidence', (t) => {
  const { repo, main, lab } = installed(t);
  repo.write('src/cart.ts', 'export const total = () => 6;\n');
  repo.commit('Add the total');
  const evidence = path.join(repo.root, '..', 'evidence', 'evidence.json');
  const run = lab(['check', '--ci', '--evidence', evidence], { LAB_BASE_SHA: main });
  assert.equal(run.code, 0, run.out + run.err);
  assert.match(run.out, /^Checks for lane quick, /);
  assert.match(run.out, /- secrets: pass\n- diff-guard: pass\n- typecheck: pass\n- lint: UNMAPPED\n- depcruise: UNMAPPED\n- unit: pass \(3 tests, 0 skipped\)/);
  const written = JSON.parse(readFileSync(evidence, 'utf8'));
  assert.equal(written.lane, 'quick');
  assert.deepEqual(written.checks.filter((c) => c.name !== 'gitleaks').map((c) => [c.name, c.exit, c.testsRun]), [['secrets', 0, 0], ['diff-guard', 0, 0], ['typecheck', 0, 0], ['unit', 0, 3]]);
  assert.ok(written.checks.every((c) => Number.isInteger(c.durationSec) && Number.isInteger(c.skipped)));
  // No session state is made in CI.
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work')), false);
});

test('a PR cannot choose its own checks: the commands and lanes are the base branch\'s', (t) => {
  const { repo, main, lab } = installed(t);
  // The PR remaps the unit command to something that always passes, and loosens the lanes.
  const file = path.join(repo.root, '.lab', 'project.json');
  repo.write('.lab/project.json', JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), commands: { typecheck: 'node tools/ok.mjs', unit: 'node tools/ok.mjs', build: 'node tools/ok.mjs' } }));
  repo.write('.lab/lanes.json', JSON.stringify({ ...JSON.parse(readFileSync(path.join(repo.root, '.lab', 'lanes.json'), 'utf8')), riskGlobs: [] }));
  repo.commit('Help myself');
  const run = lab(['check', '--ci'], { LAB_BASE_SHA: main });
  // Main's rules: .lab/ is a risk path, so the lane is critical; main's unit command runs.
  assert.match(run.out, /^Checks for lane critical, /);
  assert.match(run.out, /- unit: pass \(3 tests, 0 skipped\)/);
  // Critical needs a build, which main has not mapped: never green.
  assert.match(run.out, /- build: UNMAPPED \(the critical lane needs it/);
  assert.equal(run.code, 1);
});

test('a lab: label raises the lane, and the receipt\'s `diff-guard ok` is read from the PR body', (t) => {
  const { repo, main, lab } = installed(t);
  repo.write('src/cart.test.ts', "it.skip('adds', () => { expect(1).toBe(1); });\n");
  repo.commit('Skip a test');
  const labeled = lab(['check', '--ci'], { LAB_BASE_SHA: main, LAB_LABELS: '["bug","lab:standard"]' });
  assert.match(labeled.out, /^Checks for lane standard, /);
  assert.match(labeled.out, /- diff-guard: FAIL \(skip needs Connor's decision\)/);
  assert.equal(labeled.code, 1);
  const decided = lab(['check', '--ci'], { LAB_BASE_SHA: main, LAB_PR_BODY: bodyWith(repo, 'diff-guard ok skip flaky on CI, tracked in #7') });
  assert.match(decided.out, /- diff-guard: pass/);
  assert.equal(decided.code, 0, decided.out);
  // Labels that are not valid JSON are ignored, not fatal.
  assert.match(lab(['check', '--ci'], { LAB_BASE_SHA: main, LAB_LABELS: 'null' }).out, /^Checks for lane quick, /);
});

test('fewer tests than the base need Connor\'s `deleted-test` on the PR, and main stays green after the merge', (t) => {
  const { repo, lab } = installed(t, { commands: { typecheck: 'node tools/ok.mjs', unit: 'npx vitest run', build: 'node tools/ok.mjs' } });
  fakeVitest(repo, '4.1.11');
  repo.write('tests.txt', 'adds\nremoves\nclears\n');
  const base = repo.commit('three tests');
  repo.write('tests.txt', 'adds\nremoves\n');
  repo.commit('Drop a test');
  const check = (env = {}) => lab(['check', '--ci'], { LAB_BASE_SHA: base, LAB_LABELS: '["lab:standard"]', ...env });
  const plain = check();
  assert.match(plain.out, /- diff-guard: pass\n/, 'the diff alone does not show it');
  assert.match(plain.out, /- ratchet: FAIL \(unit: 2 tests, down from 3 on the base; deleted-test needs Connor's decision\)/);
  assert.equal(plain.code, 1);
  const allowed = check({ LAB_PR_BODY: bodyWith(repo, 'diff-guard ok deleted-test the cart lost that button') });
  assert.match(allowed.out, /- ratchet: pass \(unit 2\)\n {2}Connor allowed deleted-test: unit: 2 tests, down from 3 on the base/);
  assert.equal(allowed.code, 0, allowed.out);
  // The run on main has no PR body to read his decision from.
  const merged = check({ GITHUB_EVENT_NAME: 'push' });
  assert.match(merged.out, /- ratchet: pass \(unit 2\)\n {2}Not judged after a merge \(decided on the PR\): unit: 2 tests, down from 3 on the base/);
  assert.equal(merged.code, 0, merged.out);
});

test('a test that is skipped needs one decision, though it also leaves the list', (t) => {
  const { repo, lab } = installed(t, { commands: { typecheck: 'node tools/ok.mjs', unit: 'npx vitest run', build: 'node tools/ok.mjs' } });
  fakeVitest(repo, '5.1.2');
  const tests = (last) => `it('adds', () => { expect(1).toBe(1); });\n${last}\n`;
  repo.write('tests.txt', 'adds\nclears\n');
  repo.write('src/a.test.ts', tests("it('clears', () => { expect(1).toBe(1); });"));
  const base = repo.commit('two tests');
  repo.write('tests.txt', 'adds\n');
  repo.write('src/a.test.ts', tests("it.skip('clears', () => { expect(1).toBe(1); });"));
  repo.commit('Skip one');
  const check = (env = {}) => lab(['check', '--ci'], { LAB_BASE_SHA: base, LAB_LABELS: '["lab:standard"]', ...env });
  const plain = check();
  assert.match(plain.out, /- diff-guard: FAIL \(skip needs Connor's decision\)/);
  assert.match(plain.out, /- ratchet: FAIL \(unit: 1 tests, down from 2 on the base; skip needs Connor's decision\)/);
  const allowed = check({ LAB_PR_BODY: bodyWith(repo, 'diff-guard ok skip flaky on CI, tracked in #7') });
  assert.match(allowed.out, /- ratchet: pass \(unit 1\)\n {2}Connor allowed skip: unit: 1 tests, down from 2 on the base/);
  assert.equal(allowed.code, 0, allowed.out);
});

test('on the PR that installs the kit, only the built-in checks run', (t) => {
  const repo = makeRepo(t);
  repo.write('tools/ok.mjs', "console.log('ok');\n");
  const main = repo.commit('the app');
  repo.git('switch', '-q', '-c', 'lab/install-kit-0.1.0');
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  const file = path.join(repo.root, '.lab', 'project.json');
  repo.write('.lab/project.json', JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), commands: { unit: 'node tools/ok.mjs' } }));
  repo.commit('Install lab kit 0.1.0');
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'check', '--ci'], { cwd: repo.root, env: { ...env, LAB_BASE_SHA: main }, encoding: 'utf8' });
  assert.match(result.stdout, /The base branch has no \.lab\/project\.json yet: only the built-in checks ran\./);
  assert.match(result.stdout, /- secrets: pass\n- diff-guard: /);
  assert.doesNotMatch(result.stdout, /- unit: pass/, "the PR's own unit command is not trusted");
});

// The commit lab-checks.yml names to compare with, worked out as GitHub does for an event.
// These expressions mean the same in JavaScript.
function baseFor(github) {
  const text = readFileSync(new URL('../files/.github/workflows/lab-checks.yml', import.meta.url), 'utf8');
  const named = [...text.matchAll(/LAB_BASE_SHA: \$\{\{ (.+?) \}\}/g)].map(([, expression]) => expression);
  assert.deepEqual([named.length, new Set(named).size], [2, 1], 'the checks and the doctor compare with the same commit');
  const format = (words, ...values) => words.replace(/\{(\d)\}/g, (_, at) => values[at]);
  return new Function('github', 'format', `return ${named[0]};`)(github, format);
}

test('what was merged into main since a PR was opened is not the PR\'s change', (t) => {
  const { repo, main: opened, lab } = installed(t);
  repo.write('src/cart.ts', 'export const total = () => 6;\n');
  repo.commit('Add the total');
  // Meanwhile another PR was merged, with a workflow edit that Connor allowed there.
  repo.git('switch', '-q', 'main');
  repo.write('.github/workflows/ci.yml', 'name: CI\n');
  repo.commit('Another PR');
  // GitHub runs the checks on its own merge of the PR into main as it is now, and the event
  // still names the main the PR was opened on.
  repo.git('switch', '-q', '--detach', 'main');
  repo.git('merge', '-q', '--no-ff', '-m', 'Merge lab/x into main', 'lab/x');
  const event = { event_name: 'pull_request', sha: repo.git('rev-parse', 'HEAD'), event: { pull_request: { base: { sha: opened } } } };
  const run = lab(['check', '--ci'], { LAB_BASE_SHA: baseFor(event) });
  assert.match(run.out, /^Checks for lane quick, /);
  assert.match(run.out, /- diff-guard: pass\n/);
  assert.equal(run.code, 0, run.out);
  assert.equal(lab(['doctor', '--ci'], { LAB_BASE_SHA: baseFor(event) }).code, 0);
  // A workflow edit of the PR's own still needs his decision.
  repo.git('switch', '-q', 'lab/x');
  repo.write('.github/workflows/mine.yml', 'name: Mine\n');
  repo.commit('Add a workflow');
  repo.git('switch', '-q', '--detach', 'main');
  repo.git('merge', '-q', '--no-ff', '-m', 'Merge lab/x into main', 'lab/x');
  const own = lab(['check', '--ci'], { LAB_BASE_SHA: baseFor({ ...event, sha: repo.git('rev-parse', 'HEAD') }) });
  assert.match(own.out, /- diff-guard: FAIL \(workflow-edit needs Connor's decision\)\n {4}workflow-edit: \.github\/workflows\/mine\.yml\n/);
  assert.equal(own.code, 1);
  // After a push to main it is the commit before the push.
  assert.equal(baseFor({ event_name: 'push', sha: event.sha, event: { before: opened } }), opened);
});

test('for a push to main it compares with the commit before', (t) => {
  const { repo, lab } = installed(t);
  repo.git('switch', '-q', 'main');
  repo.write('README.md', '# Test repo\n\nMerged.\n');
  repo.commit('A squash merge');
  const run = lab(['check', '--ci'], { LAB_BASE_SHA: '0'.repeat(40) });
  assert.match(run.out, /^Checks for lane docs, /);
  assert.equal(run.code, 0, run.out);
});

test('doctor --ci: kit files match the lock, actions are pinned, CLAUDE.md stays short', (t) => {
  const { repo, lab } = installed(t);
  const clean = lab(['doctor', '--ci']);
  assert.equal(clean.code, 0, clean.out);
  assert.equal(clean.out, 'lab doctor --ci:\n- kit files match the lock: ok\n- actions pinned to full SHAs: ok\n- CLAUDE.md under 200 lines: ok\n');

  repo.write('.lab/rules.json', '{"rules": [], "mcpReadOnly": []}');
  repo.write('.github/workflows/extra.yml', 'jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v7\n');
  repo.write('CLAUDE.md', 'line\n'.repeat(250));
  repo.commit('Drift');
  const drift = lab(['doctor', '--ci']);
  assert.equal(drift.code, 1);
  assert.match(drift.out, /- kit files match the lock: FAIL \(\.lab\/rules\.json changed\)/);
  assert.match(drift.out, /- actions pinned to full SHAs: FAIL \(\.github\/workflows\/extra\.yml: actions\/checkout@v7\)/);
  assert.match(drift.out, /- CLAUDE\.md under 200 lines: FAIL \(251 lines\)/);
  // Without --ci it is the full doctor, which finds the same drift.
  assert.equal(lab(['doctor']).code, 1);
});
