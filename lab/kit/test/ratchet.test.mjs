// The test ratchet (PROTOCOL.md section 5).

import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { countPlaywrightList, countVitestList, ratchetProblems, runRatchet } from '../files/.lab/lib/ratchet.mjs';
import { makeRepo } from './helpers.mjs';

// The shapes below are cut from real output of Vitest 5.1.2 and Playwright 1.66.1.
const vitestList = (...names) => JSON.stringify(names.map((name, i) => ({ name, file: 'C:/repo/packages/core/src/total.test.ts', location: { line: 5 + i, column: 1 } })));
const pwTest = (expectedStatus) => ({ timeout: 30000, annotations: expectedStatus === 'skipped' ? [{ type: 'skip' }] : [], expectedStatus, projectId: 'chromium', projectName: 'chromium', results: [], status: 'skipped' });
const playwrightList = (specs, nested = []) =>
  JSON.stringify({
    config: {},
    errors: [],
    stats: { expected: 0, skipped: specs.length, unexpected: 0, flaky: 0 },
    suites: [{ title: 'home.spec.ts', file: 'home.spec.ts', specs: specs.map((s) => ({ title: s.title, ok: true, tests: s.tests })), suites: nested.length > 0 ? [{ title: 'group', specs: nested.map((s) => ({ title: s.title, ok: true, tests: s.tests })) }] : [] }],
  });

test('a Vitest list is one test per entry; anything else is refused', () => {
  assert.deepEqual(countVitestList(vitestList('doubles', 'group > each %i')), { tests: 2, skipped: 0 });
  assert.deepEqual(countVitestList('[]'), { tests: 0, skipped: 0 });
  for (const bad of ['{"numTotalTests": 5}', '[{"title": "x"}]', '["doubles"]']) assert.throws(() => countVitestList(bad), /not a Vitest list/, bad);
  assert.throws(() => countVitestList('No test files found'), SyntaxError);
});

test('a Playwright list counts each test per project, nested suites too, and its skips', () => {
  const list = playwrightList(
    [{ title: 'home', tests: [pwTest('passed'), pwTest('passed')] }, { title: 'later', tests: [pwTest('skipped')] }],
    [{ title: 'inner', tests: [pwTest('passed')] }],
  );
  assert.deepEqual(countPlaywrightList(list), { tests: 4, skipped: 1 });
  assert.deepEqual(countPlaywrightList('{"suites": []}'), { tests: 0, skipped: 0 });
  assert.throws(() => countPlaywrightList('{"stats": {}}'), /not a Playwright list/);
});

test('the ratchet: fewer tests, more skips, or nothing to run', () => {
  const base = { unit: { tests: 10, skipped: 0 }, e2e: { tests: 4, skipped: 1 } };
  assert.deepEqual(ratchetProblems(base, base), []);
  assert.deepEqual(ratchetProblems(base, { unit: { tests: 12, skipped: 0 }, e2e: { tests: 4, skipped: 0 } }), [], 'more tests and fewer skips pass');
  assert.deepEqual(ratchetProblems(base, { unit: { tests: 9, skipped: 0 }, e2e: { tests: 4, skipped: 1 } }), ['unit: 9 tests, down from 10 on the base']);
  assert.deepEqual(ratchetProblems(base, { unit: { tests: 10, skipped: 0 }, e2e: { tests: 5, skipped: 2 } }), ['e2e: 2 skipped tests, up from 1 on the base']);
  assert.deepEqual(ratchetProblems(base, { unit: { tests: 10, skipped: 0 } }), ['e2e: 4 tests on the base, and none listed on this change']);
  // A kind of test that is new on the change has nothing to fall below.
  assert.deepEqual(ratchetProblems({}, { unit: { tests: 1, skipped: 0 } }), []);
  assert.deepEqual(ratchetProblems({}, { unit: { tests: 0, skipped: 0 } }), ['no tests would run on this change']);
  assert.deepEqual(ratchetProblems({}, { e2e: { tests: 2, skipped: 2 } }), ['no tests would run on this change'], 'all skipped is nothing to run');
});

// A stand-in for the runners: it "lists" the tests named in tests.txt of the folder it
// runs in, so the base worktree and the head give different lists.
function fakeRunner(calls) {
  return (command, { cwd, env }) => {
    calls.push({ command, dir: path.basename(cwd) });
    const names = existsSync(path.join(cwd, 'tests.txt')) ? readFileSync(path.join(cwd, 'tests.txt'), 'utf8').split('\n').filter(Boolean) : null;
    if (names === null) return { status: 1 };
    const vitest = /--json="([^"]+)"/.exec(command);
    if (vitest) writeFileSync(vitest[1], vitestList(...names));
    else writeFileSync(env.PLAYWRIGHT_JSON_OUTPUT_FILE, playwrightList(names.map((title) => ({ title, tests: [pwTest(title.startsWith('skip') ? 'skipped' : 'passed')] }))));
    return { status: 0 };
  };
}

function change(t, baseTests, headTests) {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\n');
  if (baseTests !== null) repo.write('tests.txt', baseTests.join('\n'));
  const base = repo.commit('base');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('tests.txt', headTests.join('\n'));
  repo.write('src/x.ts', 'export const x = 1;\n');
  repo.commit('change');
  const calls = [];
  const run = (commands = { unit: 'npx vitest run' }) => runRatchet({ root: repo.root, base, commands, exec: fakeRunner(calls) });
  return { repo, run, calls };
}

test('runRatchet lists the head and the base, in a worktree it removes again', (t) => {
  const { repo, run, calls } = change(t, ['a', 'b'], ['a', 'b', 'c']);
  const result = run();
  assert.deepEqual([result.ok, result.lines], [true, ['- ratchet: pass (unit 3)']]);
  assert.deepEqual(result.head, { unit: { tests: 3, skipped: 0 } });
  assert.deepEqual(calls.map((c) => c.dir), [path.basename(repo.root), 'ratchet-base']);
  assert.match(calls[0].command, /^npx vitest list --json=".*list-head-unit\.json" --exclude "\*\*\/lab-repro\/\*\*" --exclude "\*\*\/\.claude\/worktrees\/\*\*"$/);
  assert.equal(existsSync(path.join(repo.root, '.lab', 'tmp', 'ratchet-base')), false);
  assert.equal(repo.git('worktree', 'list').split('\n').length, 1);
  assert.equal(repo.git('status', '--porcelain'), '');
});

test('runRatchet fails a change that deletes a test or skips one', (t) => {
  const fewer = change(t, ['a', 'b', 'c'], ['a', 'b']).run();
  assert.deepEqual([fewer.ok, fewer.lines], [false, ['- ratchet: FAIL (unit: 2 tests, down from 3 on the base)']]);
  const skipped = change(t, ['a', 'b'], ['a', 'skip b']).run({ e2e: 'npx playwright test' });
  assert.deepEqual([skipped.ok, skipped.lines], [false, ['- ratchet: FAIL (e2e: 1 skipped tests, up from 0 on the base)']]);
  const fine = change(t, ['a', 'skip b'], ['a', 'skip b', 'c']).run({ e2e: 'npx playwright test' });
  assert.deepEqual([fine.ok, fine.lines], [true, ['- ratchet: pass (e2e 3 (1 skipped))']]);
});

test('runRatchet: an unlistable head fails; an unlistable base is said, not failed; unmapped is said', (t) => {
  const { repo, run } = change(t, ['a'], ['a']);
  repo.git('rm', '-q', 'tests.txt');
  repo.commit('no list');
  const head = run();
  assert.equal(head.ok, false);
  assert.match(head.lines[0], /^- ratchet: FAIL \(unit: the tests could not be listed \(the runner left no list\)/);

  // A listing the lab stopped says so: it is no fault of the project's.
  const stopped = "the lab's 10-minute time limit stopped it";
  const slow = runRatchet({ root: repo.root, base: 'main', commands: { unit: 'npx vitest run' }, exec: () => ({ exit: 1, stopped }) });
  assert.deepEqual([slow.ok, slow.lines[0].startsWith(`- ratchet: FAIL (unit: the tests could not be listed (${stopped})`)], [false, true], slow.lines[0]);

  const noBase = change(t, null, ['a']).run();
  assert.equal(noBase.ok, true);
  assert.deepEqual(noBase.lines, ['- ratchet: pass (unit 1)', "  The base's tests could not be listed, so the count was not compared: unit: the tests could not be listed (the runner left no list)"]);

  const other = change(t, ['a'], ['a']);
  const unmapped = other.run({ unit: 'npm test', e2e: 'npm run e2e' });
  assert.deepEqual([unmapped.ok, unmapped.lines, other.calls.length], [true, ['- ratchet: no test command the lab can count is mapped'], 0]);
});
