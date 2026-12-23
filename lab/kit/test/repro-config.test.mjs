// The Vitest config a reviewer's repro test runs with (PROTOCOL.md section 9, "Lifecycle").

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { coverageFlags, coversLines, failedTests, MEASURE_CONFIG_PATH, measureConfig, measuredCommand, REPRO_CONFIG, REPRO_CONFIG_PATH, runRepro, testFileOf } from '../files/.lab/lib/checks.mjs';
import { reproOf } from '../files/.lab/lib/findings.mjs';
import { makeRepo } from './helpers.mjs';

const BODY = "import { total } from '../src/cart';\nit('multiplies', () => expect(total(3)).toBe(6));\n";
const FINDING = { id: 'R1-1-1', repro: { kind: 'test', test_body: BODY } };
// A stand-in npx: it logs its arguments and writes a Vitest report of one failed
// assertion to the file the lab asks for.
const FAKE_NPX = `
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_NPX_LOG, args.join(' ') + '\\n');
const out = args.find((arg) => arg.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);
writeFileSync(out, JSON.stringify({ numTotalTests: 1, numPassedTests: 0, numFailedTests: 1, numPendingTests: 0, testResults: [{ assertionResults: [{ status: 'failed', failureMessages: ['AssertionError: expected 0 to be 6'] }] }] }));
process.exit(1);
`;

test('the config runs only lab-repro tests, with globals, and is where the repro command says', () => {
  assert.equal(REPRO_CONFIG_PATH, 'lab-repro/vitest.config.ts');
  // The command of a reviewer's test repro names that very file.
  assert.equal(reproOf(FINDING).command, `npx vitest run --config ${REPRO_CONFIG_PATH} lab-repro/R1-1-1.test.ts`);
  assert.match(REPRO_CONFIG, /^import \{ defineConfig \} from 'vitest\/config';$/m);
  assert.match(REPRO_CONFIG, /include: \['lab-repro\/\*\*\/\*\.test\.ts'\]/);
  // A reviewer writes a bare body, with `it` and `expect` and no import of them.
  assert.match(REPRO_CONFIG, /globals: true/);
  assert.doesNotMatch(BODY, /from 'vitest'/);
});

test('a body with no test in it is put into one, below its imports', () => {
  assert.equal(testFileOf(BODY), BODY, 'a whole test file stays as it is');
  assert.equal(testFileOf("test.each([1])('n', (n) => expect(n).toBe(2));"), "test.each([1])('n', (n) => expect(n).toBe(2));");
  assert.equal(
    testFileOf("import { total } from '../src/cart';\nimport type {\n  Line,\n} from '../src/line';\nconst line: Line = { quantity: 0 };\nexpect(total([line])).toBe(0);"),
    "import { total } from '../src/cart';\nimport type {\n  Line,\n} from '../src/line';\n\nit('fails because of the defect', async () => {\nconst line: Line = { quantity: 0 };\nexpect(total([line])).toBe(0);\n});\n",
  );
  // An import() inside the body stays there, and a pattern's .test( is no test.
  const inner = "const { total } = await import('../src/cart');\nexpect(/0/.test(String(total([])))).toBe(true);";
  assert.equal(testFileOf(inner), `it('fails because of the defect', async () => {\n${inner}\n});\n`);
});

test('a test file that did not load is named with its reason', (t) => {
  const repo = makeRepo(t);
  const report = path.join(repo.root, 'report.json');
  writeFileSync(report, JSON.stringify({ testResults: [{ name: 'C:\\app\\lab-repro\\R1-1-1.test.ts', status: 'failed', message: "Cannot find module './line'\nmore", assertionResults: [] }] }));
  assert.deepEqual(failedTests(report), ["R1-1-1.test.ts: Cannot find module './line'"]);
});

test('running a reviewer\'s repro writes the test and the config it needs', (t) => {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\nlab-repro/\nfake-bin/calls.log\n');
  const bin = path.join(repo.root, 'fake-bin');
  mkdirSync(bin);
  const script = path.join(bin, 'fake-npx.mjs');
  writeFileSync(script, FAKE_NPX);
  writeFileSync(path.join(bin, 'npx'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(path.join(bin, 'npx'), 0o755);
  writeFileSync(path.join(bin, 'npx.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  repo.commit('base');
  const saved = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path');
  process.env[pathKey] = `${bin}${path.delimiter}${process.env[pathKey]}`;
  process.env.FAKE_NPX_LOG = path.join(bin, 'calls.log');

  assert.equal(existsSync(path.join(repo.root, 'lab-repro')), false);
  const result = runRepro(repo.root, reproOf(FINDING), FINDING);
  assert.deepEqual(result, { exit: 1, assertion: true });
  assert.equal(readFileSync(path.join(repo.root, 'lab-repro', 'R1-1-1.test.ts'), 'utf8'), BODY);
  assert.equal(readFileSync(path.join(repo.root, REPRO_CONFIG_PATH), 'utf8'), REPRO_CONFIG);
  const call = readFileSync(process.env.FAKE_NPX_LOG, 'utf8').trim();
  assert.match(call, /^vitest run --config lab-repro\/vitest\.config\.ts lab-repro\/R1-1-1\.test\.ts /);
  // A repro run is not told to leave lab-repro/ out, as every other test run is.
  assert.doesNotMatch(call, /--exclude/);
  // A config someone edited is put back on the next run.
  writeFileSync(path.join(repo.root, REPRO_CONFIG_PATH), 'export default {};\n');
  runRepro(repo.root, reproOf(FINDING), FINDING);
  assert.equal(readFileSync(path.join(repo.root, REPRO_CONFIG_PATH), 'utf8'), REPRO_CONFIG);
  // lab-repro/ is gitignored, so none of this dirties the tree.
  assert.equal(repo.git('status', '--porcelain'), '');
  // A reviewer's own repro is not measured for coverage: only a builder's is.
  assert.doesNotMatch(call, /--coverage/);
  // A repro that is a plain command writes nothing.
  const other = makeRepo(t);
  other.write('.gitignore', '.lab/tmp/\n');
  other.commit('base');
  runRepro(other.root, { command: 'npx vitest run src/cart.test.ts' }, null);
  assert.equal(existsSync(path.join(other.root, 'lab-repro')), false);

  // A builder's own Vitest repro is run with the coverage flags of section 9, for the
  // cited file. The stand-in writes no coverage report, so nothing is shown covered.
  const cited = { id: 'R1-1-2', file: 'src/cart.ts', line_start: 3, line_end: 4 };
  const measured = runRepro(other.root, { command: 'npx vitest run src/cart.test.ts -t total', own: false }, cited);
  assert.deepEqual(measured, { exit: 1, assertion: true, covers: null });
  const last = readFileSync(process.env.FAKE_NPX_LOG, 'utf8').trim().split('\n').at(-1);
  for (const flag of ['--coverage.enabled', '--coverage.provider=istanbul', '--coverage.reporter=json', '--coverage.include=src/cart.ts', '--coverage.reportsDirectory=.lab/tmp/coverage', '--coverage.reportOnFailure']) assert.ok(last.includes(flag), `${flag} in: ${last}`);
  assert.equal(coverageFlags('a b.ts').includes('--coverage.include="a b.ts"'), true);
});

test('coversLines: a statement on a cited line must have run', () => {
  // Shaped as Istanbul's coverage-final.json, read from Vitest 5.1.2 on Windows.
  const report = (s) => JSON.stringify({
    'C:\\repo\\packages\\core\\src\\index.ts': {
      path: 'C:\\repo\\packages\\core\\src\\index.ts',
      statementMap: { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 80 } }, 1: { start: { line: 4, column: 2 }, end: { line: 6, column: 3 } } },
      s,
    },
  });
  const file = 'packages/core/src/index.ts';
  // The drive letter in another case than the report's: Windows paths do not care.
  const ROOT = 'c:\\repo';
  assert.equal(coversLines(report({ 0: 1, 1: 0 }), file, 1, 1, ROOT), true);
  assert.equal(coversLines(report({ 0: 1, 1: 0 }), file, 4, 4, ROOT), false, 'the statement on line 4 never ran');
  assert.equal(coversLines(report({ 0: 0, 1: 3 }), file, 5, 5, ROOT), true, 'line 5 is inside a statement that ran');
  assert.equal(coversLines(report({ 0: 0, 1: 3 }), file, 2, 3, ROOT), false, 'no statement is on lines 2 to 3');
  assert.equal(coversLines(report({ 0: 0, 1: 3 }), file, 2, 4, ROOT), true, 'a range that reaches a statement that ran');
  assert.equal(coversLines(report({ 0: 1, 1: 1 }), 'src/index.ts', 1, 1, ROOT), false, 'another file with the same ending');
  assert.equal(coversLines(report({ 0: 1, 1: 1 }), 'packages\\core\\src\\index.ts', 1, 1, ROOT), true, 'a Windows-style cited path');
  assert.equal(coversLines(report({ 0: 1, 1: 1 }), file, 1, 1, 'C:/repo/'), true, 'the root with forward slashes and a trailing one');
  assert.equal(coversLines(report({ 0: 1, 1: 1 }), file, 1, 1, 'C:\\other'), false, 'a file outside the repository');
  assert.equal(coversLines(report({ 0: 1, 1: 1 }), 'core/src/index.ts', 1, 1, 'C:\\repo\\packages'), true, 'the path is taken from the root given');
  assert.equal(coversLines('{}', file, 1, 1, ROOT), false);
  assert.throws(() => coversLines('not json', file, 1, 1, ROOT), SyntaxError);
});

// A stand-in npx for a measured run: every test passes, and it exits 1 all the same, as
// Vitest does when a project's own coverage thresholds are not met.
const PASSING_NPX = `
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_NPX_LOG, args.join(' ') + '\\n');
const out = args.find((arg) => arg.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);
writeFileSync(out, JSON.stringify({ numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, numPendingTests: 0, testResults: [] }));
console.error('ERROR: Coverage for lines (3.51%) does not meet threshold (90%)');
process.exit(1);
`;

test('with a Vitest config at the root, a measured repro is given its coverage settings through a config', (t) => {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\nlab-repro/\nfake-bin/calls.log\n');
  repo.write('vitest.config.ts', "export default { test: { projects: ['packages/core', 'worker'] } };\n");
  const bin = path.join(repo.root, 'fake-bin');
  mkdirSync(bin);
  const script = path.join(bin, 'fake-npx.mjs');
  writeFileSync(script, PASSING_NPX);
  writeFileSync(path.join(bin, 'npx'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(path.join(bin, 'npx'), 0o755);
  writeFileSync(path.join(bin, 'npx.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  repo.commit('base');
  const saved = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path');
  process.env[pathKey] = `${bin}${path.delimiter}${process.env[pathKey]}`;
  process.env.FAKE_NPX_LOG = path.join(bin, 'calls.log');

  const cited = { id: 'R1-1-3', file: 'worker/src/body.ts', line_start: 3, line_end: 4 };
  const result = runRepro(repo.root, { command: 'npx vitest run worker/test/body.test.ts', own: false }, cited);
  // No coverage flag is on the command line: a project's config may read it and change
  // what it runs. The settings are in the config the lab wrote, beside the project's own.
  const call = readFileSync(process.env.FAKE_NPX_LOG, 'utf8').trim();
  assert.match(call, /^vitest run worker\/test\/body\.test\.ts --config lab-repro\/vitest\.measure\.config\.ts /);
  assert.doesNotMatch(call, /--coverage/);
  const written = readFileSync(path.join(repo.root, MEASURE_CONFIG_PATH), 'utf8');
  assert.equal(written, measureConfig('vitest.config.ts', 'worker/src/body.ts'));
  assert.match(written, /^import base from '\.\.\/vitest\.config';$/m);
  assert.match(written, /provider: 'istanbul', reporter: \['json'\], include: \["worker\/src\/body\.ts"\], reportsDirectory: '\.lab\/tmp\/coverage', reportOnFailure: true/);
  // Every test passed, so the run passed, whatever the thresholds made the exit code.
  assert.deepEqual(result, { exit: 0, assertion: false, covers: null });
  assert.equal(repo.git('status', '--porcelain'), '');

  // A command that names its own config keeps it, and gets the flags.
  assert.match(measuredCommand(repo.root, 'npx vitest run a.test.ts --config my.config.ts', 'src/a.ts'), /--config my\.config\.ts --coverage\.enabled /);
  // A test in lab-repro/ runs with the lab's config: the project's own leaves that folder out.
  const own = measuredCommand(repo.root, 'npx vitest run lab-repro/R1-1-1-lead.test.ts -t "no pieces"', 'src/a.ts');
  assert.equal(own, `npx vitest run lab-repro/R1-1-1-lead.test.ts -t "no pieces" --config ${REPRO_CONFIG_PATH}${coverageFlags('src/a.ts')}`);
  assert.equal(readFileSync(path.join(repo.root, REPRO_CONFIG_PATH), 'utf8'), REPRO_CONFIG);
  // So does a project with no Vitest config at its root.
  const bare = makeRepo(t);
  assert.match(measuredCommand(bare.root, 'npx vitest run a.test.ts', 'src/a.ts'), /^npx vitest run a\.test\.ts --coverage\.enabled /);
  assert.equal(existsSync(path.join(bare.root, 'lab-repro')), false);
});
