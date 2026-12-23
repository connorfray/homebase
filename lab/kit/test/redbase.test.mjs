// `lab red` and `lab baseline` (PROTOCOL.md section 5).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { ensureBrief } from '../files/.lab/lib/brief.mjs';
import { buildReceipt } from '../files/.lab/lib/receipt-step.mjs';
import { biomeEntries, isBiome, isCountable, isEslint, lintEntries, newProblems, ofTheProject, recordRed, redTests } from '../files/.lab/lib/redbase.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { loadSchema, readState, updateState, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const TREE = 'c'.repeat(40);
const SHA256 = 'b'.repeat(64);
const lanes = JSON.parse(readFileSync(new URL('../files/.lab/lanes.json', import.meta.url), 'utf8'));
const FAILS = () => ({ exit: 1, assertion: true, testsRun: 1 });

test('red: only a failed assertion is recorded', () => {
  const command = 'npx vitest run src/cart.test.ts -t "multiplies by quantity"';
  const good = recordRed({ command, tree: TREE, run: FAILS });
  assert.equal(good.ok, true);
  assert.deepEqual(good.check, { name: `red:${command}`, cmd: command, failKind: 'assertion', exit: 1, testsRun: 1, skipped: 0, tree: TREE, flaky: false });
  assert.deepEqual(validate(loadSchema('state').$defs.check ? { ...loadSchema('state').$defs.check, $defs: loadSchema('state').$defs } : {}, good.check), []);
  const passes = recordRed({ command, tree: TREE, run: () => ({ exit: 0, assertion: false }) });
  assert.equal(passes.ok, false);
  assert.match(passes.lines.join('\n'), /The test passes on the code as it is, so it does not show the bug\./);
  const crashes = recordRed({ command, tree: TREE, run: () => ({ exit: 1, assertion: false }) });
  assert.equal(crashes.ok, false);
  assert.match(crashes.lines.join('\n'), /did not fail on an assertion/);
  // The command is held to the test-runner forms: nothing else is run.
  let ran = false;
  for (const bad of ['npm test', 'npx tsc -b', 'npx vitest run a.test.ts && rm -rf .', '']) {
    assert.equal(recordRed({ command: bad, tree: TREE, run: () => { ran = true; return FAILS(); } }).ok, false, bad);
  }
  assert.equal(ran, false);
});

test('redTests reads the file and the test name back for the receipt', () => {
  const checks = [
    { name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0 },
    { name: 'red:a', cmd: 'npx vitest run src/cart.test.ts -t "multiplies by quantity"', failKind: 'assertion', exit: 1 },
    { name: 'red:b', cmd: 'npx playwright test e2e/cart.spec.ts -g checkout', failKind: 'assertion', exit: 1 },
    { name: 'red:c', cmd: 'npx vitest run src/other.test.ts', failKind: 'assertion', exit: 1 },
  ];
  assert.deepEqual(redTests(checks), [
    { file: 'src/cart.test.ts', name: 'multiplies by quantity' },
    { file: 'e2e/cart.spec.ts', name: 'checkout' },
    { file: 'src/other.test.ts', name: '' },
  ]);
});

test('Biome: which commands are counted, and its JSON is read per file and rule', () => {
  for (const yes of ['npx biome lint .', 'biome check', 'npx biome ci src', 'npx @biomejs/biome lint . --error-on-warnings']) assert.equal(isBiome(yes), true, yes);
  for (const no of ['npm run lint', 'npx biome format .', 'npx eslint .', 'biomes lint', undefined]) assert.equal(isBiome(no), false, String(no));
  for (const yes of ['npx biome lint .', 'npx eslint .']) assert.equal(isCountable(yes), true, yes);
  assert.equal(isCountable('npm run lint'), false);

  // Shaped as Biome 2.6.11 writes it on Windows: paths relative, with backslashes.
  const diagnostic = (severity, category, file) => ({ severity, message: 'x', category, location: { path: file, start: { line: 1, column: 1 }, end: { line: 1, column: 2 } }, advices: [] });
  const report = JSON.stringify({
    summary: { errors: 2, warnings: 2 },
    diagnostics: [
      diagnostic('warning', 'lint/suspicious/noExplicitAny', 'src\\a.ts'),
      diagnostic('warning', 'lint/suspicious/noExplicitAny', 'src\\a.ts'),
      diagnostic('error', 'lint/suspicious/noDebugger', 'src\\a.ts'),
      diagnostic('error', 'format', 'package.json'),
      diagnostic('information', 'lint/style/useConst', 'src\\b.ts'),
      { severity: 'error', message: 'no location', category: 'configuration' },
      diagnostic('error', undefined, 'C:\\repo\\src\\broken.ts'),
    ],
    command: 'lint',
  });
  const entries = biomeEntries(report, 'c:\\repo');
  assert.deepEqual(entries, [
    { check: 'lint', file: '(no file)', rule: 'configuration', count: 1 },
    { check: 'lint', file: 'package.json', rule: 'format', count: 1 },
    { check: 'lint', file: 'src/a.ts', rule: 'lint/suspicious/noDebugger', count: 1 },
    { check: 'lint', file: 'src/a.ts', rule: 'lint/suspicious/noExplicitAny', count: 2 },
    // A full path is cut back to the repository, whatever the drive letter's case.
    { check: 'lint', file: 'src/broken.ts', rule: 'parse-error', count: 1 },
  ]);
  assert.deepEqual(validate(loadSchema('baseline'), { mainSha: TREE, entries }), []);
  assert.deepEqual(biomeEntries('{"summary": {}, "diagnostics": [], "command": "lint"}', '/repo'), []);
  // Biome marks this reporter experimental: a shape that is not known is an error, so
  // the caller fails the check, and never reads it as "no problems".
  assert.throws(() => biomeEntries('{"summary": {"errors": 3}}', '/repo'), /not Biome JSON/);
  assert.throws(() => biomeEntries('lint ━━━ The json reporter is experimental', '/repo'), SyntaxError);
});

// A change with a filled brief and passing checks, for a task that reads as a bug fix.
function fixChange(t) {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.write('tools/eslint.mjs', "import { readFileSync } from 'node:fs';\nprocess.stdout.write(readFileSync('tools/lint.json', 'utf8').replaceAll('ROOT', process.cwd().replaceAll('\\\\', '/')));\n");
  repo.write('tools/lint.json', '[]');
  const base = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/cart.ts', 'export const total = (qty) => 2 * qty;\n');
  repo.commit('Fix the total');
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  const project = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'project.json'), 'utf8'));
  const state = {
    base, phase: 'receipt',
    lane: { predicted: 'quick', computed: 'quick', labeled: null, raised: null, effective: 'quick', reasons: [] },
    task: { text: 'fix the cart total', promptSha256: SHA256 },
    approvals: [], decisions: [],
    checks: [{ name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0, testsRun: 3, skipped: 0, tree, flaky: false }],
    acceptance: [], reviews: [],
    meter: { reliable: true, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: 3, prSpendUsd: 0, raisesUsd: [] },
    canaries: {}, outsideText: [],
  };
  writeState(repo.root, 'lab/x', state);
  const briefText = readFileSync(ensureBrief(repo.root, 'lab/x', state), 'utf8');
  const build = () => buildReceipt({ root: repo.root, branch: 'lab/x', state: readState(repo.root, 'lab/x'), lanes, project, lock: null, briefText });
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const lab = (...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], { cwd: repo.root, env, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  return { repo, tree, build, lab, project };
}

test('a bug fix gets no receipt until a test was recorded failing first, or Connor says `not a fix`', (t) => {
  const { repo, build } = fixChange(t);
  assert.match(build().problems.join('\n'), /this is a bug fix and no test was recorded failing first/);
  const red = recordRed({ command: 'npx vitest run src/cart.test.ts -t multiplies', tree: 'd'.repeat(40), run: FAILS });
  updateState(repo.root, 'lab/x', (s) => { s.checks.push(red.check); });
  const { receipt, problems } = build();
  assert.equal(problems, undefined);
  assert.deepEqual(receipt.redTests, [{ file: 'src/cart.test.ts', name: 'multiplies' }]);
  // The red run was on an earlier tree: it is not listed as a failed check of the head.
  assert.deepEqual(receipt.checks.map((c) => c.name), ['unit']);
  updateState(repo.root, 'lab/x', (s) => {
    s.checks = s.checks.filter((c) => !c.name.startsWith('red:'));
    s.approvals.push({ kind: 'not a fix', value: 'not a fix', promptSha256: SHA256, at: '2026-12-19T17:31:36Z' });
  });
  assert.equal(build().problems, undefined);
});

test('command line: `lab red` needs a committed tree and a test-runner command', (t) => {
  const { repo, lab } = fixChange(t);
  const bad = lab('red', 'npm', 'test');
  assert.equal(bad.code, 1);
  assert.match(bad.out, /^Name the test as `npx vitest run <file> \[-t <name>\]`/);
  repo.write('src/cart.test.ts', 'x');
  assert.match(lab('red', 'npx', 'vitest', 'run', 'src/cart.test.ts').err, /commit the test first \(without the fix\)/);
  assert.deepEqual(readState(repo.root, 'lab/x').checks.map((c) => c.name), ['unit']);
});

const eslintJson = (root, files) =>
  JSON.stringify(Object.entries(files).map(([file, rules]) => ({ filePath: path.join(root, file), messages: rules.map((ruleId) => ({ ruleId, severity: 2 })) })));

test('lintEntries counts problems per file and rule; newProblems is what is over the baseline', (t) => {
  const repo = makeRepo(t);
  const entries = lintEntries(eslintJson(repo.root, { 'src/a.ts': ['no-explicit-any', 'no-explicit-any', 'no-unused-vars'], 'src/b.ts': [null], 'src/clean.ts': [] }), repo.root);
  assert.deepEqual(entries, [
    { check: 'lint', file: 'src/a.ts', rule: 'no-explicit-any', count: 2 },
    { check: 'lint', file: 'src/a.ts', rule: 'no-unused-vars', count: 1 },
    { check: 'lint', file: 'src/b.ts', rule: 'parse-error', count: 1 },
  ]);
  assert.deepEqual(validate(loadSchema('baseline'), { mainSha: TREE, entries }), []);
  assert.deepEqual(newProblems(entries, { entries }), []);
  assert.deepEqual(newProblems(entries, null), entries, 'with no baseline, everything is new');
  const baseline = { entries: [{ check: 'lint', file: 'src/a.ts', rule: 'no-explicit-any', count: 1 }, { check: 'lint', file: 'src/gone.ts', rule: 'x', count: 9 }] };
  assert.deepEqual(newProblems(entries, baseline), [
    { check: 'lint', file: 'src/a.ts', rule: 'no-explicit-any', count: 1 },
    { check: 'lint', file: 'src/a.ts', rule: 'no-unused-vars', count: 1 },
    { check: 'lint', file: 'src/b.ts', rule: 'parse-error', count: 1 },
  ]);
  assert.throws(() => lintEntries('{"not": "an array"}', repo.root), /not ESLint JSON/);
  for (const yes of ['npx eslint .', 'eslint . --max-warnings 0', 'node tools/eslint.mjs eslint']) assert.equal(isEslint(yes), true, yes);
  for (const no of ['npm run lint', 'npx biome check', undefined]) assert.equal(isEslint(no), false, String(no));
});

test('command line: baseline records today\'s lint problems, and check fails only on new ones', (t) => {
  const { repo, lab, project } = fixChange(t);
  repo.git('switch', '-q', 'main');
  const withLint = { ...project, commands: { typecheck: 'node tools/eslint.mjs', unit: 'node tools/eslint.mjs', lint: 'node tools/eslint.mjs eslint' } };
  repo.write('.lab/project.json', `${JSON.stringify(withLint, null, 2)}\n`);
  repo.write('tools/lint.json', eslintJson('ROOT', { 'src/old.ts': ['no-explicit-any', 'no-explicit-any'] }));
  repo.commit('map lint; old problems exist');
  const made = lab('baseline');
  assert.equal(made.code, 0, made.out + made.err);
  assert.equal(made.out, 'Baseline written: 1 known lint problems in .lab/baseline.json. Commit it by PR.\n');
  const baseline = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'baseline.json'), 'utf8'));
  assert.deepEqual(baseline.entries, [{ check: 'lint', file: 'src/old.ts', rule: 'no-explicit-any', count: 2 }]);
  assert.equal(baseline.mainSha, repo.git('rev-parse', 'HEAD'));
  const base = repo.commit('baseline');

  // A change that adds nothing new passes lint, with the known problems named as known.
  repo.git('switch', '-q', '-c', 'lab/y');
  repo.write('src/new.ts', 'export const y = 1;\n');
  repo.commit('Add y');
  const state = readState(repo.root, 'lab/x');
  writeState(repo.root, 'lab/y', { ...state, base, phase: 'build', checks: [], task: { text: 'add y', promptSha256: SHA256 } });
  const clean = lab('check');
  assert.match(clean.out, /- lint: pass \(1 known problems are in the baseline\)/);
  // One more of a known rule, and a new rule in a new file: both are new.
  repo.write('tools/lint.json', eslintJson('ROOT', { 'src/old.ts': ['no-explicit-any', 'no-explicit-any', 'no-explicit-any'], 'src/new.ts': ['no-unused-vars'] }));
  repo.commit('More lint');
  const dirty = lab('check');
  assert.equal(dirty.code, 1);
  assert.match(dirty.out, /- lint: FAIL \(2 new: src\/new\.ts no-unused-vars \+1; src\/old\.ts no-explicit-any \+1\)/);
  // A linter that prints no JSON is a failed run, not a pass.
  repo.write('tools/lint.json', 'Oops: ESLint crashed');
  repo.commit('Break lint');
  assert.match(lab('check').out, /- lint: FAIL \(the linter left no JSON to read\)/);
});

test('lint problems in the kit\'s own files and agents\' checkouts are not the project\'s', () => {
  const entry = (file) => ({ check: 'lint', file, rule: 'no-console', count: 1 });
  const files = ['.lab/bin/lab.mjs', '.claude/worktrees/agent-1/src/a.ts', 'lab-repro/R1-1-1.test.ts', 'src/a.ts', 'apps/.lab/a.ts', 'src/lab-repro/a.ts', '.claude/hooks/own.mjs', '.labs/a.ts'];
  assert.deepEqual(ofTheProject(files.map(entry)).map((e) => e.file), ['src/a.ts', 'apps/.lab/a.ts', 'src/lab-repro/a.ts', '.claude/hooks/own.mjs', '.labs/a.ts']);
});
