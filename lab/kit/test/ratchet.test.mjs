// The test ratchet (PROTOCOL.md section 5).

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { countPlaywrightList, countVitestList, ratchetProblems, runRatchet } from '../files/.lab/lib/ratchet.mjs';
import { RAISE_LIMIT } from '../files/.lab/lib/run.mjs';
import { makeRepo } from './helpers.mjs';

// The shapes below are cut from real output of Vitest 5.1.2 and Playwright 1.66.1.
const FILE = 'C:/repo/packages/core/src/total.test.ts';
const vitestList = (...names) => JSON.stringify(names.map((name, i) => ({ name, file: FILE, location: { line: 5 + i, column: 1 } })));
const pwTest = (expectedStatus) => ({ timeout: 30000, annotations: expectedStatus === 'skipped' ? [{ type: 'skip' }] : [], expectedStatus, projectId: 'chromium', projectName: 'chromium', results: [], status: 'skipped' });
const playwrightList = (specs, nested = []) =>
  JSON.stringify({
    config: {},
    errors: [],
    stats: { expected: 0, skipped: specs.length, unexpected: 0, flaky: 0 },
    suites: [{ title: 'home.spec.ts', file: 'home.spec.ts', specs: specs.map((s) => ({ title: s.title, ok: true, tests: s.tests })), suites: nested.length > 0 ? [{ title: 'group', specs: nested.map((s) => ({ title: s.title, ok: true, tests: s.tests })) }] : [] }],
  });

test('a Vitest list is one test per entry; anything else is refused', () => {
  assert.deepEqual(countVitestList(vitestList('doubles', 'group > each %i')), { tests: 2, skipped: 0, files: [FILE, FILE] });
  assert.deepEqual(countVitestList('[]'), { tests: 0, skipped: 0, files: [] });
  for (const bad of ['{"numTotalTests": 5}', '[{"title": "x"}]', '["doubles"]']) assert.throws(() => countVitestList(bad), /not a Vitest list/, bad);
  assert.throws(() => countVitestList('No test files found'), SyntaxError);
});

test("a helper on Vitest's list is no test: it gets no function after its name", () => {
  // Real entries of Vitest 4.1.11, whose columns start at 0, and of 5.1.2, at 1.
  const source = [
    "const { env } = testEnv({ DB: db });",
    "  test('adds', () => { const user = testUser('bob'); });",
    "test.each([1, 2])('each %i', (n) => {});",
    "testWithDb('reads', async ({ db }) => {});",
    "it('is long', { timeout: 5_000 }, async () => {",
    "});",
    "apiTest('answers', async function () {});",
    "const app = testClient(api, 'http://localhost'), more = [() => 1];",
    "dbTest(",
    "  'spans lines',",
    "  () => {},",
    ");",
    "testEnd();",
    "test('is named', isNamed);",
    "makeTest(db);",
    "rowTest<Row>('is typed', () => {});",
  ];
  const calls = [[1, 'testEnv'], [2, "test('adds"], [2, 'testUser'], [3, "('each"], [4, 'testWithDb'], [5, "it('is"], [7, 'apiTest'], [8, 'testClient'], [9, 'dbTest'], [13, 'testEnd'], [14, "test('is"], [15, 'makeTest'], [16, 'rowTest']];
  for (const first of [0, 1]) {
    const list = calls.map(([line, text]) => ({ name: text, file: FILE, location: { line, column: source[line - 1].indexOf(text) + first } }));
    const kept = list.filter((entry) => countVitestList(JSON.stringify([entry]), () => source).tests === 1).map(({ name }) => name);
    assert.deepEqual(kept, calls.map(([, text]) => text).filter((text) => !/^(test(Env|User|Client|End)|makeTest)/.test(text)), `columns from ${first}`);
    assert.equal(countVitestList(JSON.stringify(list), () => source).tests, 8);
    // Without the file, or a place in it, every entry counts.
    assert.equal(countVitestList(JSON.stringify(list), () => []).tests, list.length);
  }
  assert.equal(countVitestList(JSON.stringify([{ name: 'testEnv', file: FILE }]), () => source).tests, 1);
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

test('a Playwright list with a spec that did not load is no count, and one without tests is none', () => {
  // Playwright then lists no test of any spec: read as a count, that is a fall to 0, or on
  // the base nothing to fall below.
  const withErrors = (...messages) => JSON.stringify({ suites: [], errors: messages.map((message) => ({ message, stack: message })) });
  assert.throws(() => countPlaywrightList(withErrors('\u001b[31mSyntaxError: /repo/e2e/cart.spec.ts: Unexpected token (1:14)\u001b[39m\n\n> 1 | import')), /^Error: SyntaxError: \/repo\/e2e\/cart\.spec\.ts: Unexpected token \(1:14\)$/);
  assert.throws(() => countPlaywrightList(withErrors('Error: No tests found', "Error: Cannot find module './nope'")), /Cannot find module/);
  assert.throws(() => countPlaywrightList('{"suites": [], "errors": [{}]}'), /a spec did not load/);
  assert.deepEqual(countPlaywrightList(withErrors('Error: No tests found')), { tests: 0, skipped: 0 });
  assert.deepEqual(countPlaywrightList(withErrors('Error: No tests found.\nMake sure that arguments are regular expressions matching test files.')), { tests: 0, skipped: 0 });
});

test('the ratchet: fewer tests, more skips, or nothing to run', () => {
  const base = { unit: { tests: 10, skipped: 0 }, e2e: { tests: 4, skipped: 1 } };
  const texts = (...counts) => ratchetProblems(...counts).map((problem) => problem.text);
  assert.deepEqual(ratchetProblems(base, base), []);
  assert.deepEqual(texts(base, { unit: { tests: 12, skipped: 0 }, e2e: { tests: 4, skipped: 0 } }), [], 'more tests and fewer skips pass');
  // The decision that lets each one through is the diff-guard's own.
  assert.deepEqual(ratchetProblems(base, { unit: { tests: 9, skipped: 0 }, e2e: { tests: 4, skipped: 1 } }), [{ rule: 'deleted-test', text: 'unit: 9 tests, down from 10 on the base' }]);
  assert.deepEqual(ratchetProblems(base, { unit: { tests: 10, skipped: 0 }, e2e: { tests: 5, skipped: 2 } }), [{ rule: 'skip', text: 'e2e: 2 skipped tests, up from 1 on the base' }]);
  // Nothing Connor types makes up for tests that could not be counted, or for none at all.
  assert.deepEqual(ratchetProblems(base, { unit: { tests: 10, skipped: 0 } }), [{ rule: null, text: 'e2e: 4 tests on the base, and none listed on this change' }]);
  // A kind of test that is new on the change has nothing to fall below.
  assert.deepEqual(ratchetProblems({}, { unit: { tests: 1, skipped: 0 } }), []);
  assert.deepEqual(ratchetProblems({}, { unit: { tests: 0, skipped: 0 } }), [{ rule: null, text: 'no tests would run on this change' }]);
  assert.deepEqual(texts({}, { e2e: { tests: 2, skipped: 2 } }), ['no tests would run on this change'], 'all skipped is nothing to run');
  // Tests that a function makes are not on the list, but they ran, or their file was named.
  const none = { unit: { tests: 0, skipped: 0 } };
  assert.deepEqual(ratchetProblems(none, none, [], true), []);
  assert.deepEqual(ratchetProblems(none, { unit: { tests: 0, skipped: 0, left: ['src/store.test.ts'] } }), []);
  assert.deepEqual(ratchetProblems({ unit: { tests: 3, skipped: 0 } }, none, [], true).map(({ rule }) => rule), ['deleted-test'], 'a fall to none is still a fall');
  assert.deepEqual(ratchetProblems(none, { e2e: { tests: 1, skipped: 0 } }), [], 'there were none to lose');
});

test('the decision on a marker covers what the marker does to the count', () => {
  const unit = (...files) => ({ unit: { tests: files.length, skipped: 0, files: files.map((file) => `C:/repo/${file}`) } });
  const rules = (base, head, markers) => ratchetProblems(base, head, markers).map((problem) => problem.rule);
  const base = unit('src/cart.test.ts', 'src/cart.test.ts', 'src/cart.test.ts', 'src/total.test.ts');
  const skip = { rule: 'skip', file: 'src/cart.test.ts' };
  // Vitest's list no longer has the skipped test: one of them, or a whole block of them.
  assert.deepEqual(rules(base, unit('src/cart.test.ts', 'src/cart.test.ts', 'src/total.test.ts'), [skip]), ['skip']);
  assert.deepEqual(rules(base, unit('src/total.test.ts'), [skip]), ['skip']);
  assert.deepEqual(rules(base, unit('src/cart.test.ts', 'src/cart.test.ts', 'src/total.test.ts'), [{ ...skip, rule: 'todo' }]), ['todo']);
  // A test that went from a file without a marker was deleted.
  assert.deepEqual(rules(base, unit('src/cart.test.ts', 'src/cart.test.ts', 'src/cart.test.ts'), [skip]), ['deleted-test']);
  assert.deepEqual(rules(base, unit('src/cart.test.ts', 'src/cart.test.ts'), [skip]), ['deleted-test']);
  assert.deepEqual(rules(base, unit('src/cart.test.ts', 'src/cart.test.ts', 'src/total.test.ts'), [{ rule: 'skip', file: 'cart.test.ts2' }]), ['deleted-test']);
  // A marker on one test takes one off the list, and one on a block any number.
  const two = unit('src/cart.test.ts', 'src/total.test.ts');
  for (const text of ["it.skip('adds', () => {", "if (SLOW) it.skip('adds', () => {", "xit('adds', () => {", "test.todo('adds');", "it.skipIf(SLOW)('adds', () => {", "test('adds', { skip: true }, () => {"]) assert.deepEqual(rules(base, two, [{ ...skip, text }]), ['deleted-test'], text);
  for (const text of ["describe.skip('cart', () => {", "xdescribe('cart', () => {", "test.describe.skip('cart', () => {", '{ skip: true },']) assert.deepEqual(rules(base, two, [{ ...skip, text }]), ['skip'], text);
  const one = { ...skip, text: "it.skip('adds', () => {" };
  assert.deepEqual(rules(base, two, [one, one]), ['skip'], 'two tests, two markers');
  assert.deepEqual(rules(base, two, [{ rule: 'todo', file: 'src/new.test.ts', text: "it.todo('later');" }, one, one]), ['skip'], 'the marker that did it is named');
  // Playwright lists a fixme as a skipped test.
  const e2e = (skipped) => ({ e2e: { tests: 4, skipped } });
  assert.deepEqual(rules(e2e(0), e2e(1), [{ rule: 'fixme', file: 'e2e/home.spec.ts' }]), ['fixme']);
  for (const markers of [[], [{ rule: 'todo', file: 'src/a.test.ts' }], [{ rule: 'fixme', file: 'e2e/a.spec.ts' }, { rule: 'skip', file: 'e2e/b.spec.ts' }]]) assert.deepEqual(rules(e2e(0), e2e(1), markers), ['skip']);
});

// A stand-in for the runners: it "lists" the tests named in tests.txt of the folder it
// runs in, so the base worktree and the head give different lists.
function fakeRunner(calls) {
  return (command, { cwd, env, limitMs }) => {
    calls.push({ command, dir: path.basename(cwd), limitMs, leftOver: existsSync(path.join(cwd, '.lab', 'tmp', 'ratchet-base', 'left-over.txt')) });
    const names = existsSync(path.join(cwd, 'tests.txt')) ? readFileSync(path.join(cwd, 'tests.txt'), 'utf8').split('\n').filter(Boolean) : null;
    if (names === null) return { status: 1 };
    const vitest = /--json="([^"]+)"/.exec(command);
    if (vitest) writeFileSync(vitest[1], vitestList(...names));
    else writeFileSync(env.PLAYWRIGHT_JSON_OUTPUT_FILE, playwrightList(names.map((title) => ({ title, tests: [pwTest(title.startsWith('skip') ? 'skipped' : 'passed')] }))));
    return { status: 0 };
  };
}

//   vitest  the version of Vitest that is installed, if any
function change(t, baseTests, headTests, { vitest } = {}) {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\nnode_modules/\n');
  if (vitest !== undefined) repo.write('node_modules/vitest/package.json', JSON.stringify({ name: 'vitest', version: vitest }));
  if (baseTests !== null) repo.write('tests.txt', baseTests.join('\n'));
  const base = repo.commit('base');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('tests.txt', headTests.join('\n'));
  repo.write('src/x.ts', 'export const x = 1;\n');
  repo.commit('change');
  const calls = [];
  const run = (commands = { unit: 'npx vitest run' }, options = {}) => runRatchet({ root: repo.root, base, commands, exec: fakeRunner(calls), ...options });
  return { repo, run, calls };
}

test('runRatchet lists the head and the base, in a worktree it removes again', (t) => {
  const { repo, run, calls } = change(t, ['a', 'b'], ['a', 'b', 'c']);
  const result = run();
  assert.deepEqual([result.ok, result.lines], [true, ['- ratchet: pass (unit 3)']]);
  assert.deepEqual([result.head.unit.tests, result.head.unit.skipped], [3, 0]);
  assert.deepEqual(calls.map((c) => c.dir), [path.basename(repo.root), 'ratchet-base']);
  assert.match(calls[0].command, /^npx vitest list --json=".*list-head-unit\.json" --exclude "\*\*\/lab-repro\/\*\*" --exclude "\*\*\/\.lab\/\*\*" --exclude "\*\*\/\.claude\/worktrees\/\*\*"$/);
  assert.equal(existsSync(path.join(repo.root, '.lab', 'tmp', 'ratchet-base')), false);
  assert.equal(repo.git('worktree', 'list').split('\n').length, 1);
  assert.equal(repo.git('status', '--porcelain'), '');
});

test("a killed run's checkout of the base is gone before the head is listed", (t) => {
  const { repo, run, calls } = change(t, ['a'], ['a']);
  const left = path.join(repo.root, '.lab', 'tmp', 'ratchet-base');
  mkdirSync(left, { recursive: true });
  writeFileSync(path.join(left, 'left-over.txt'), 'x');
  assert.equal(run().ok, true);
  assert.deepEqual(calls.map((call) => call.leftOver), [false, false]);
});

test('a file whose tests a function makes is left out, on each side by itself, and named', (t) => {
  // Vitest gives no list at all then, and names the file.
  const folder = 'my app (1)';
  const made = (dir) => `${dir.replaceAll('\\', '/')}/${folder}/store $1.test.ts`;
  const { repo, run, calls } = change(t, ['a', 'b', 'c'], ['a', 'b']);
  const list = fakeRunner(calls);
  const real = (named) => (command, options) => {
    const files = named(path.basename(options.cwd) === 'ratchet-base').map((of) => of(options.cwd));
    const pattern = (file) => ` --exclude "${file.replace('(1)', '\\(1\\)').replace('$', '?')}"`;
    if (files.every((file) => command.includes(pattern(file)))) return list(command, options);
    calls.push({ command });
    return { exit: 0, stdout: '', stderr: files.map((file) => `\u001b[31m\u001b[1mError\u001b[22m: No test suite found in file ${file}\u001b[39m\n`).join('') };
  };
  const both = run(undefined, { exec: real(() => [made]) });
  assert.equal(calls.length, 4);
  assert.deepEqual([both.ok, both.lines.at(-1)], [false, `  Not counted, since a function makes their tests: ${folder}/store $1.test.ts`]);
  assert.match(both.lines[0], /unit: 2 tests, down from 3 on the base/);
  // Only the head has such a file: the base is listed whole.
  calls.length = 0;
  assert.equal(run(undefined, { exec: real((base) => (base ? [] : [made])), decided: ['deleted-test'] }).ok, true);
  assert.equal(calls.length, 3);
  // With many of them, the first few are named.
  const many = run(undefined, { exec: real((base) => (base ? [] : [1, 2, 3, 4, 5, 6, 7].map((n) => (dir) => made(dir).replace('$1', `$${n}`)))) });
  assert.match(many.lines.at(-1), /store \$5\.test\.ts and 2 more$/);
  assert.equal(repo.git('worktree', 'list').split('\n').length, 1);
});

test("the list is taken with the mapped command's own arguments", (t) => {
  const { run, calls } = change(t, ['a'], ['a']);
  const listed = (commands) => {
    calls.length = 0;
    assert.equal(run(commands).ok, true);
    return calls.map(({ command }) => command.replace(/ --json=.*/, ''));
  };
  assert.deepEqual(listed({ unit: 'npx vitest run --config vitest.unit.config.ts', e2e: 'npx playwright test --config=e2e/playwright.config.ts --reporter=line' }), [
    'npx vitest list --config vitest.unit.config.ts',
    'npx playwright test --config=e2e/playwright.config.ts --reporter=line --list --reporter=json',
    'npx vitest list --config vitest.unit.config.ts',
    'npx playwright test --config=e2e/playwright.config.ts --reporter=line --list --reporter=json',
  ]);
  // A second command would run, or take the lab's own arguments.
  assert.deepEqual(listed({ unit: 'npx vitest run --config a.ts && npx vitest run --config b.ts' }), ['npx vitest list', 'npx vitest list']);
});

test('Vitest 4.1 is told to read the test files, as Vitest 5 does by itself, and older ones cannot', (t) => {
  // Both sides are listed by the one Vitest that is installed, so they are counted alike.
  const listed = (vitest) => {
    const { run, calls } = change(t, ['a'], ['a'], { vitest });
    assert.equal(run().ok, true);
    return calls.map((call) => call.command.includes(' --static-parse'));
  };
  for (const version of ['4.1.0', '4.1.11', '4.12.3']) assert.deepEqual(listed(version), [true, true], version);
  for (const version of ['3.2.7', '4.0.18', '5.0.0', '5.1.2', '14.1.0', undefined]) assert.deepEqual(listed(version), [false, false], String(version));
});

test('runRatchet fails a change that deletes a test or skips one, until Connor allows it', (t) => {
  const fewer = change(t, ['a', 'b', 'c'], ['a', 'b']);
  const fall = fewer.run();
  assert.deepEqual([fall.ok, fall.open, fall.lines], [false, ['deleted-test'], ["- ratchet: FAIL (unit: 2 tests, down from 3 on the base; deleted-test needs Connor's decision)"]]);
  const allowed = fewer.run(undefined, { decided: ['deleted-test'] });
  assert.deepEqual([allowed.ok, allowed.open, allowed.lines], [true, [], ['- ratchet: pass (unit 2)', '  Connor allowed deleted-test: unit: 2 tests, down from 3 on the base']]);

  const e2e = { e2e: 'npx playwright test' };
  const skipped = change(t, ['a', 'b'], ['a', 'skip b']);
  const skip = skipped.run(e2e, { decided: ['deleted-test'] });
  assert.deepEqual([skip.ok, skip.open, skip.lines], [false, ['skip'], ["- ratchet: FAIL (e2e: 1 skipped tests, up from 0 on the base; skip needs Connor's decision)"]], 'another decision does not cover it');
  assert.equal(skipped.run(e2e, { decided: ['skip'] }).ok, true);

  const fine = change(t, ['a', 'skip b'], ['a', 'skip b', 'c']).run(e2e);
  assert.deepEqual([fine.ok, fine.open, fine.lines], [true, [], ['- ratchet: pass (e2e 3 (1 skipped))']]);
});

test('after a merge a fall is named and does not fail: it was decided on the PR', (t) => {
  const { repo, run } = change(t, ['a', 'b', 'c'], ['a', 'b']);
  const merged = run(undefined, { reportOnly: true });
  assert.deepEqual([merged.ok, merged.open, merged.lines], [true, [], ['- ratchet: pass (unit 2)', '  Not judged after a merge (decided on the PR): unit: 2 tests, down from 3 on the base']]);
  // Tests that cannot be listed fail there too: nobody decided that.
  repo.git('rm', '-q', 'tests.txt');
  repo.commit('no list');
  assert.equal(run(undefined, { reportOnly: true, decided: ['deleted-test'] }).ok, false);
});

test('runRatchet: an unlistable head fails; an unlistable base is said, not failed; unmapped is said', (t) => {
  const { repo, run } = change(t, ['a'], ['a']);
  repo.git('rm', '-q', 'tests.txt');
  repo.commit('no list');
  const head = run();
  assert.equal(head.ok, false);
  assert.match(head.lines[0], /^- ratchet: FAIL \(unit: the tests could not be listed \(the runner left no list\)/);

  // It says why in the runner's own words: these are from Vitest 4.1.11 and 5.1.2.
  const said = (output) => run(undefined, { exec: () => ({ exit: 1, stdout: '', stderr: output }) }).lines[0];
  assert.match(said('\u001b[31mError\u001b[39m: Unexpected "]"\n ❯ src/bad.test.ts:2:18\n\n'), /the runner left no list: Error: Unexpected "\]" src\/bad\.test\.ts:2:18\)/);
  assert.match(said("failed to load config\n\n⎯⎯⎯ Collect Error ⎯⎯⎯\nError: Build failed with 1 error:\n[UNRESOLVED_IMPORT] Could not resolve './nope' in vitest.config.ts\n   ╭─[ vitest.config.ts:1:344 ]\n   │\n"), /left no list: Error: Build failed with 1 error: \[UNRESOLVED_IMPORT\] Could not resolve '\.\/nope' in vitest\.config\.ts \[ vitest\.config\.ts:1:344 \]\)/);

  // A listing the lab stopped says so, and what to do: it is no fault of the project's.
  const stopped = "the lab's 45-minute time limit stopped it";
  const slow = run(undefined, { exec: () => ({ exit: 1, stopped }) });
  assert.deepEqual([slow.ok, slow.open, slow.lines[0].startsWith(`- ratchet: FAIL (unit: the tests could not be listed (${stopped}; ${RAISE_LIMIT})`)], [false, [], true], slow.lines[0]);

  const noBase = change(t, null, ['a']).run();
  assert.equal(noBase.ok, true);
  assert.deepEqual(noBase.lines, ['- ratchet: pass (unit 1)', "  The base's tests could not be listed, so the count was not compared: unit: the tests could not be listed (the runner left no list)"]);

  // Each listing may take as long as any other command of the project.
  const timed = change(t, ['a'], ['a']);
  timed.run(undefined, { limitMs: 45 * 60_000 });
  assert.deepEqual(timed.calls.map((call) => call.limitMs), [45 * 60_000, 45 * 60_000]);

  const other = change(t, ['a'], ['a']);
  const unmapped = other.run({ unit: 'npm test', e2e: 'npm run e2e' });
  assert.deepEqual([unmapped.ok, unmapped.lines, other.calls.length], [true, ['- ratchet: no test command the lab can count is mapped'], 0]);
});
