// The Vitest config a reviewer's repro test runs with (PROTOCOL.md section 9, "Lifecycle").

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { REPRO_CONFIG, REPRO_CONFIG_PATH, runRepro } from '../files/.lab/lib/checks.mjs';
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
  // A repro that is a plain command writes nothing.
  const other = makeRepo(t);
  other.write('.gitignore', '.lab/tmp/\n');
  other.commit('base');
  runRepro(other.root, { command: 'npx vitest run src/cart.test.ts' }, null);
  assert.equal(existsSync(path.join(other.root, 'lab-repro')), false);
});
