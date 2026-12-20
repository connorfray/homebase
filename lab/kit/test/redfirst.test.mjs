// Strict red-first in CI (PROTOCOL.md section 5).

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { redCommand, runRedFirst } from '../files/.lab/lib/redfirst.mjs';
import { makeRepo } from './helpers.mjs';

const TEST = 'src/cart.test.ts';

test('the command: Vitest for a test file, Playwright for a spec, and only plain names', () => {
  assert.equal(redCommand({ file: TEST, name: 'multiplies by quantity' }), 'npx vitest run src/cart.test.ts -t "multiplies by quantity"');
  assert.equal(redCommand({ file: TEST, name: '' }), 'npx vitest run src/cart.test.ts');
  assert.equal(redCommand({ file: 'e2e/cart.spec.ts', name: 'checkout' }), 'npx playwright test e2e/cart.spec.ts -g "checkout"');
  assert.equal(redCommand({ file: 'apps/web/src/@types/x.test.tsx', name: "it's fine (really): a > b" }), 'npx vitest run apps/web/src/@types/x.test.tsx -t "it\'s fine (really): a > b"');
  // The receipt is written by the agent and read from the PR body: nothing in it may
  // reach the shell as anything but a file name and a quoted test name.
  for (const file of ['../outside.test.ts', 'src/../../x.test.ts', '/etc/passwd', 'a.test.ts; rm -rf .', 'a.test.ts && curl x', 'a b.test.ts', '$(id).test.ts', '`id`.test.ts', 'C:\\x.test.ts', '']) {
    assert.throws(() => redCommand({ file, name: '' }), /a test file the lab will not run/, file);
  }
  for (const name of ['x" && id "', 'x`id`', 'x$(id)', 'x\\', 'two\nlines']) {
    assert.throws(() => redCommand({ file: TEST, name }), /cannot put on a command line/, JSON.stringify(name));
  }
});

// A change whose head holds the test, with a stand-in runner. The stand-in decides by
// what is on disk where it runs: the test "passes" where src/cart.ts holds the fix.
function change(t, { testBody = 'expect(total(2, 3)).toBe(6)', fixed = true } = {}) {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\n');
  repo.write('src/cart.ts', 'export const total = (price, qty) => price + qty;\n');
  const base = repo.commit('base, with the bug');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write(TEST, `${testBody}\n`);
  if (fixed) repo.write('src/cart.ts', 'export const total = (price, qty) => price * qty;\n');
  repo.commit('the test and the fix');
  const calls = [];
  const run = (dir, command) => {
    const code = readFileSync(path.join(dir, 'src', 'cart.ts'), 'utf8');
    const body = readFileSync(path.join(dir, TEST), 'utf8');
    calls.push({ where: path.basename(dir) === 'red-base' ? 'base' : 'head', command });
    if (body.includes('SYNTAX')) return { exit: 1, assertion: false };
    if (body.includes('toBe(true)')) return { exit: 0, assertion: false }; // a test that asserts nothing about the code
    return code.includes('*') ? { exit: 0, assertion: false } : { exit: 1, assertion: true };
  };
  const red = (tests = [{ file: TEST, name: 'multiplies' }]) => runRedFirst({ root: repo.root, base, tests, run });
  return { repo, red, calls };
}

test('a real fix: the head\'s test fails on the base and passes on the head', (t) => {
  const { repo, red, calls } = change(t);
  assert.deepEqual(red(), { ok: true, lines: ['- red-first: pass (1 tests fail on the base and pass on the head)'] });
  assert.deepEqual(calls, [
    { where: 'base', command: 'npx vitest run src/cart.test.ts -t "multiplies"' },
    { where: 'head', command: 'npx vitest run src/cart.test.ts -t "multiplies"' },
  ]);
  // The base worktree is gone, and nothing is left behind.
  assert.equal(existsSync(path.join(repo.root, '.lab', 'tmp', 'red-base')), false);
  assert.equal(repo.git('worktree', 'list').split('\n').length, 1);
  assert.equal(repo.git('status', '--porcelain'), '');
  assert.deepEqual(runRedFirst({ root: repo.root, base: 'main', tests: [], run: () => { throw new Error('not run'); } }), { ok: true, lines: [] });
});

test('a tautological test fails: it passes on the base too', (t) => {
  const { red, calls } = change(t, { testBody: 'expect(true).toBe(true)' });
  assert.deepEqual(red(), { ok: false, lines: ['- red-first: FAIL (src/cart.test.ts "multiplies" passes on the base, so it does not show the bug)'] });
  assert.equal(calls.length, 1, 'the head is not run once the base has passed');
});

test('a crash on the base is not evidence, and a test that still fails on the head is not a fix', (t) => {
  const crash = change(t, { testBody: 'SYNTAX' }).red();
  assert.deepEqual(crash, { ok: false, lines: ['- red-first: FAIL (src/cart.test.ts "multiplies" did not fail on an assertion on the base (a crash or a compile error is not evidence))'] });
  const unfixed = change(t, { fixed: false }).red();
  assert.deepEqual(unfixed, { ok: false, lines: ['- red-first: FAIL (src/cart.test.ts "multiplies" still fails on the head)'] });
});

test('a receipt that names a missing file or an unsafe one fails without running anything', (t) => {
  const { red, calls } = change(t);
  const result = red([{ file: 'src/gone.test.ts', name: '' }, { file: 'x.test.ts; id', name: '' }, { file: TEST, name: 'multiplies' }]);
  assert.equal(result.ok, false);
  assert.match(result.lines[0], /src\/gone\.test\.ts is named in the receipt and is not in this change; the receipt names a test file the lab will not run: x\.test\.ts; id/);
  assert.deepEqual(calls.map((c) => c.where), ['base', 'head'], 'only the real test ran');
});
