// Reading the tests of a file, and holding them against those of the base (PROTOCOL.md
// section 5). What Vitest 4.1.11 and 5.1.2 do with each shape was seen in real runs.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareTests } from '../files/.lab/lib/diffguard.mjs';
import { startsWithTest, testsIn } from '../files/.lab/lib/test-file.mjs';

const only = (text) => {
  const tests = testsIn(text);
  assert.equal(tests.length, 1, text);
  return tests[0];
};
const pathsIn = (text) => testsIn(text).map(({ path, line }) => `${line} ${JSON.parse(path).join(' > ')}`);

test('the tests of a file, with the titles of their blocks and their lines', () => {
  const text = [
    "import { describe, it } from 'vitest';",
    '',
    "// it('is a comment', () => {});",
    "describe('cart', () => {",
    "  describe.concurrent('totals', { timeout: 5 }, () => {",
    "    it('adds', () => { expect(sum(1, 2)).toBe(3); });",
    '    test.each([1, 2])("each %i", (n) => { test.skip; });',
    '  });',
    "  suite('list', function () {",
    '    it.for`a | b`(',
    '      `row ${name} of ${count()}`,',
    "      { timeout: 5 }, async function reads() {});",
    '  });',
    "  const text = \"it('is text', () => {})\", tag = <b>it isn't one</b>;",
    "  apiTest<Row, Map<string, number>>('answers', async ({ api }) => {});",
    '});',
    "for (const n of [1]) test('at the top ' + n, named);",
  ];
  const expected = ['6 cart > totals > adds', '7 cart > totals > each %i', '10 cart > list > row … of …', '15 cart > answers', "17 'at the top ' + n"];
  assert.deepEqual(pathsIn(text.join('\n')).map((path) => path.replace('at the top  +', "'at the top ' +")), expected);
  // With the line ends of Windows it is the same file.
  assert.deepEqual(testsIn(text.join('\r\n')), testsIn(text.join('\n')));
  assert.deepEqual(testsIn(''), []);
});

test('a test is given a function after its title; a helper with such a name is not', () => {
  for (const text of ["it('adds', () => {});", 'test("adds", async function () {});', "it.concurrent.each(rows)('adds %s', (row) => {});", "test('adds', { retry: 2 }, done);", "it('adds', run, 5_000);", "it.todo('adds');", "dbTest('adds', caseOne);", "testWithDb('adds', async ({ db }) => {});", "test<Row>('adds', (row) => {});", 'test(name, () => {});', "it(`adds ${n}`, () => {});"]) assert.equal(startsWithTest(text), true, text);
  for (const text of ['testEnv({ DB: db });', "testUser('Ann', role);", 'testEnd();', "testClient(api, 'http://localhost', () => 1).get();".replace(', () => 1', ''), 'tests.forEach((t) => t());', 'test(grid);', "test.describe.configure({ mode: 'parallel' });", "test('a|b');", "/x/.test(name);".slice(4), "describe('cart', () => {});", "it.each(rows);", "fit('adds', () => {});"]) assert.equal(startsWithTest(text), false, text);
  assert.deepEqual(pathsIn("function test(name) {}\nconst ok = /a/.test('x', () => {});\nit('adds', () => {});"), ['3 adds']);
});

test('what takes a test off the list, for good or on a condition', () => {
  const of = (text) => {
    const { isListed, isOff, isOnly, why } = only(text);
    return [isListed ? 'listed' : 'not listed', ...(isOff ? ['off'] : []), ...(isOnly ? ['only'] : []), ...(why === '' ? [] : [why])];
  };
  assert.deepEqual(of("it('a', () => {});"), ['listed']);
  assert.deepEqual(of("it.skip('a', () => {});"), ['not listed', 'off', '. skip']);
  assert.deepEqual(of("it.todo('a');"), ['not listed', 'off', '. todo']);
  assert.deepEqual(of("it.skipIf(slow)('a', () => {});"), ['not listed', '. skipIf ( slow )']);
  assert.deepEqual(of("describe.runIf(process.env.DB)('g', () => { it('a', () => {}); });"), ['not listed', '. runIf ( process . env . DB )']);
  assert.deepEqual(of("describe.skip('g', () => { it('a', () => {}); });"), ['not listed', 'off', '. skip']);
  assert.deepEqual(of("it.only('a', () => {});"), ['listed', 'only']);
  assert.deepEqual(of("describe.only('g', () => { it('a', () => {}); });"), ['listed', 'only']);
  // A plain `true` is the only option the list knows of.
  assert.deepEqual(of("it('a', { skip: true }, () => {});"), ['not listed', 'off', 'skip : true']);
  assert.deepEqual(of("describe('g', { todo: true }, () => { it('a', () => {}); });"), ['not listed', 'off', 'todo : true']);
  assert.deepEqual(of("it('a', { timeout: 5, skip: !db }, () => {});"), ['listed', 'skip : ! db']);
  assert.deepEqual(of("it('a', { skip }, () => {});"), ['listed', 'skip']);
  assert.deepEqual(of("it('a', { ...options }, () => {});"), ['listed', '... options']);
  assert.deepEqual(of("it('a', options, () => {});"), ['listed', 'options']);
  for (const no of ['false', 'undefined', 'null', '0']) assert.deepEqual(of(`it('a', { skip: ${no}, retry: 1 }, () => {}, limit);`), ['listed'], no);
});

test('all that stands around a test and can keep it from running is found', () => {
  const T = "it('a', () => {});";
  const whyOf = (text) => only(text).why;
  for (const [text, why] of [
    [`if (process.env.DB) ${T}`, 'if ( process . env . DB )'],
    [`if (a) {\n  beforeAll(seed);\n  const b = 1;\n  ${T}\n}`, 'if ( a )'],
    [`if (a &&\n  b) { ${T} }`, 'if ( a && b )'],
    [`if (a) { seed(); } else { ${T} }`, 'if ( a ) else'],
    [`if (a) seed(); else ${T}`, 'if ( a ) else'],
    [`if (a) { seed(); } else if (b) { other(); } else { ${T} }`, 'if ( a ) else\nif ( b ) else'],
    [`if (a) { seed(); } else if (b) ${T}`, 'if ( b )\nif ( a ) else'],
    [`a && b.c && ${T}`, 'a && b . c &&'],
    [`a ?? ${T}`, 'a ??'],
    [`a ? ${T.slice(0, -1)} : null;`, 'a ?'],
    [`switch (a) { case 1: ${T} }`, 'case 1 :\nswitch ( a )'],
    [`try { await load(); ${T} } catch {}`, 'try { await load ( ) ;'],
    [`try {} catch (error) { ${T} }`, 'catch ( error )'],
    [`describe('g', () => { if (a) return; ${T} });`, 'if ( a ) return'],
    [`describe('g', () => { return; ${T} });`, ' return'],
    [`describe('g', () => { if (a) { log(); return; } ${T} });`, 'if ( a ) return'],
    [`describe('g', () => { rows.map((row) => { return row; }); ${T} });`, ''],
    [`withDb((db) => { ${T} });`, 'withDb'],
    [`withDb<Db>(async () => { ${T} });`, 'withDb < Db >'],
    [`lab.each(rows).run(() => ${T.slice(0, -1)});`, 'lab . each ( rows ) . run'],
    ['it("a", (ctx) => { ctx.skip(); });', 'ctx . skip ( )'],
    ['it("a", ({ skip }) => { if (!db) skip("no database"); });', 'if ( ! db ) skip ( no database )'],
    [`beforeEach((ctx) => { if (!db) ctx.skip(); });\n${T}`, 'beforeEach\nif ( ! db ) ctx . skip ( )'],
    [`{ ${T} }`, ''],
    [`do { ${T} } while (false)`, ''],
  ]) assert.equal(whyOf(text).split('\n').sort().join('\n'), why.split('\n').sort().join('\n').replace('beforeEach\nif ( ! db ) ctx . skip ( )', 'if ( ! db ) beforeEach ctx . skip ( )'), text);
  // A list it runs for, however it is given.
  const rowsOf = (text) => only(text).rows;
  assert.equal(rowsOf(`for (const n of []) ${T}`), 'for ( const n of [ ] )');
  assert.equal(rowsOf(`for (const n of rows) { ${T} }`), 'for ( const n of rows )');
  assert.equal(rowsOf(`while (more()) { ${T} }`), 'while ( more ( ) )');
  assert.equal(rowsOf(`rows.filter(Boolean).forEach((row) => { ${T} });`), 'rows . filter ( Boolean ) . forEach');
  assert.equal(rowsOf("it.each([1, 2])('a', () => {});"), '. each ( [ 1 , 2 ] )');
  assert.equal(rowsOf("describe.each(rows)('g', () => { it('a', () => {}); });"), '. each ( rows )');
  assert.equal(rowsOf(T), '');
});

test('what this file says of the names in a condition belongs to it', () => {
  const whyOf = (text) => only(text).why.split('\n');
  const HAS = 'const hasDb = Boolean(url);';
  assert.deepEqual(whyOf(`${HAS}\nconst url = process.env.DB;\nconst other = 1;\nit.skipIf(!hasDb)('a', () => {});`), ['. skipIf ( ! hasDb )', 'const hasDb = Boolean ( url )', 'const url = process . env . DB']);
  assert.deepEqual(whyOf("function isOn({ env }) { return env.DB; }\nif (isOn(process)) it('a', () => {});"), ['if ( isOn ( process ) )', 'function isOn ( { env } ) { return env . DB ; }']);
  assert.deepEqual(whyOf("const { slow, fast: [first] } = flags;\nif (slow) it('a', () => {});"), ['if ( slow )', 'const { slow , fast : [ first ] } = flags']);
  // Those of another test, or of a property with the name, do not.
  assert.deepEqual(testsIn("it('a', (ctx) => { const db = open(); if (!db) ctx.skip(); });\nit('b', () => { const db = 2; });").map(({ why }) => why), ['if ( ! db ) ctx . skip ( )\nconst db = open ( )', '']);
  assert.deepEqual(whyOf("const DB = 1;\nif (process.env.DB) it('a', () => {});"), ['if ( process . env . DB )']);
  // A function of the project's own that makes the test says what it does.
  const own = only("const it = db ? test : test.skip;\nit('a', () => {});");
  assert.deepEqual([own.why, own.isMade], ['it\nconst it = db ? test : test . skip', false]);
  for (const made of ['function dbTest(name, run) { it(name, run); }', 'const dbTest = (name, run) => it(name, run);', 'const dbTest = async (name: string): Promise<void> => it(name);', 'const dbTest = function (name) {};', 'const dbTest = name => it(name);']) assert.equal(testsIn(`${made}\ndbTest('a', () => {});`).at(-1).isMade, true, made);
  assert.equal(only("const dbTest = base.extend({ db: async ({}, use) => use(1) });\ndbTest('a', () => {});").isMade, false);
});

test('the calls of the function a test is in are known, with their conditions', () => {
  const callsOf = (text) => testsIn(text)[0].calls;
  const C = "function contract(make) { it('reads', () => {}); }\n";
  assert.equal(callsOf("it('reads', () => {});"), null);
  assert.equal(callsOf("describe('g', () => { it('reads', () => {}); });"), null);
  assert.deepEqual(callsOf(C), []);
  assert.deepEqual(callsOf(`${C}contract(a);\nif (db) contract(b);\nfor (const m of all) contract(m);\nlist.forEach(contract);`), ['contract ( a )', 'if ( db ) contract ( b )', 'for ( const m of all ) contract ( m )', 'list . forEach contract']);
  assert.deepEqual(callsOf(`${C}function every() { contract(a); }\nif (db) every();`), ['contract ( a ) if ( db ) every ( )']);
  assert.deepEqual(callsOf("const run = async () => { it('reads', () => {}); };\nawait run();"), ['run ( )']);
  assert.deepEqual(callsOf("const run = () => it('reads', () => {});\nrun();"), ['run ( )']);
  assert.deepEqual(callsOf("const kit = { run() { it('reads', () => {}); } };\nkit.run();"), ['run ( )', 'run ( )']);
  assert.deepEqual(callsOf("const kit = { run: () => { it('reads', () => {}); } };\nkit.run();"), ['run', 'run ( )']);
  assert.deepEqual(callsOf("export default () => { it('reads', () => {}); };"), []);
  // Two that call each other come to an end.
  assert.deepEqual(callsOf("function a() { b(); it('reads', () => {}); }\nfunction b() { a(); }").length, 1);
});

test('a return that ends a test before it checked anything is found', () => {
  const emptyOf = (body) => only(`it('a', async () => { ${body} });`).empty;
  assert.deepEqual(emptyOf('return; expect(1).toBe(1);'), ['return']);
  assert.deepEqual(emptyOf('if (!db) return; expect(1).toBe(1);'), ['if ( ! db ) return']);
  assert.deepEqual(emptyOf('if (!db) { log(); return undefined; } assert.equal(1, 1);'), ['if ( ! db ) return']);
  for (const body of ['expect(1).toBe(1); if (!db) return; expect(db).toBe(1);', 'return expect(1).toBe(1);', 'return await expect(p).resolves.toBe(1);', 'rows.map((row) => { if (row) return 1; }); expect(1).toBe(1);', 'return check(1);', 'const { return: r } = x; x.return(); expect(1).toBe(1);']) assert.deepEqual(emptyOf(body), [], body);
  assert.deepEqual(only("it('a', named);").empty, []);
});

// ---- Against the base

const A = "it('adds', () => { expect(1).toBe(1); });\n";
const B = "it('second', () => { expect(2).toBe(2); });\n";
const FILE = 'src/a.test.ts';
const entries = (ran, titles) => titles.map((title) => ({ titles: title.split(' > '), ran }));
const ran = (...titles) => entries(true, titles);
const off = (...titles) => entries(false, titles);
const compare = (before, now, results) => compareTests([{ path: FILE, before, now }], results && new Map([[FILE, results]]));
const said = ({ items }) => items.map(({ rule, line, text }) => `${rule} ${line} ${text}`);
const around = (open, close = '}\n') => `${open}\n  ${A}${close}${B}`;

test('a test that no longer runs is found, whatever keeps it from it', () => {
  for (const [open, close] of [
    ['if (process.env.X) {'], ['if (process.env.X) {\n  beforeAll(() => {});'], ['if (process.env.X) { // why'], ['if (process.env.X) {\n'],
    ['if (!process.env.X) { seed(); } else {'], ['if (\n  process.env.X\n) {'], ['for (const n of []) {'], ['while (false) {'],
    ['[].forEach(() => {', '});\n'], ['function never() {'], ['const never = () => {', '};\n'], ['try { throw 1;', '} catch {}\n'],
    ["switch (process.env.X) { case '1':"], ["describe('g', () => { return;", '});\n'], ['withDb(() => {', '});\n'],
  ]) assert.deepEqual(said(compare(A + B, around(open, close), ran('second'))).map((item) => item.replace(/ \d+ /, ' ')), ['skip adds: did not run'], open);
  for (const now of [`process.env.X && ${A}`, `process.env.X ? ${A.slice(0, -2)} : null;\n`, `if (false) ${A}`, "it.each([])('adds', () => {});\n"]) assert.deepEqual(said(compare(A + B, now + B, ran('second'))), ['skip 1 adds: did not run'], now);
  // These are in the report, as skipped.
  for (const now of [
    "it.skip('adds', () => {});\n", "it('adds', { skip: true }, () => {});\n", "it('adds', {\n  timeout: 5,\n  skip: !process.env.X,\n}, () => {});\n", "it\n  .skipIf(\n    !process.env.X,\n  )('adds', () => {});\n",
    "it('adds', (ctx) => { ctx.skip(); });\n", "it('adds', (ctx) => { needsDb(ctx); });\n", "it('adds', options, () => {}); const options = { skip: true };\n",
  ]) assert.deepEqual(said(compare(A + B, now + B, [...off('adds'), ...ran('second')])), ['skip 1 adds: did not run'], now);
  assert.deepEqual(said(compare(A + B, `beforeEach((ctx) => ctx.skip());\n${A}`, off('adds'))), ['skip 2 adds: did not run']);
  assert.deepEqual(said(compare(A + B, `beforeEach(needsDb);\n${A}`, off('adds'))), ['skip 2 adds: did not run'], 'a hook that skips by a function of another file');
  assert.deepEqual(said(compare(A, "describe.skip('adds', () => {\n  it('adds', () => {});\n});\n", off('adds > adds'))), ['skip 2 adds: did not run']);
  assert.deepEqual(said(compare(A, "it.todo('adds');\n", off('adds'))), ['todo 1 adds: did not run']);
  assert.deepEqual(said(compare(A, "it('adds', { todo: true }, () => {});\n", off('adds'))), ['todo 1 adds: did not run']);
  assert.deepEqual(said(compare(A, "test.fixme('adds', () => {});\n", off('adds'))), ['fixme 1 adds: did not run']);
});

test('a new title or a new place does not hide it', () => {
  assert.deepEqual(said(compare(A + B, `if (process.env.X) it('sums', () => {});\n${B}`, ran('second'))), ['skip 1 sums: did not run (it was "adds")']);
  assert.deepEqual(said(compare(A + B, `describe.skip('g', () => {\n  it('sums', () => {});\n});\n${B}`, [...off('g > sums'), ...ran('second')])), ['skip 2 sums: did not run (it was "adds")']);
  // Without a run, `.skip` still shows on the list.
  assert.deepEqual(compare(A + B, `it.skip('sums', () => {});\n${B}`).markers, [{ rule: 'skip', from: FILE }]);
  // Two of one title: the one that something keeps from running is the one that did not.
  assert.deepEqual(said(compare(A + A, A.replace("it('", "it.skipIf(!process.env.X)('") + A, [...off('adds'), ...ran('adds')])), ['skip 1 adds: did not run']);
  const [moved] = compareTests([{ path: FILE, before: A + B, now: B }, { path: 'src/b.test.ts', before: null, now: `if (process.env.X) ${A}` }], new Map([[FILE, ran('second')], ['src/b.test.ts', []]])).items;
  assert.deepEqual(moved, { rule: 'skip', file: 'src/b.test.ts', line: 1, text: 'adds: did not run' });
});

test('a test that moved to a file the run leaves out is lost', () => {
  const move = (to, results = new Map([['src/c.test.ts', ran('x')]])) => said(compareTests([{ path: FILE, before: A, now: null }, { path: to, before: null, now: A }], results));
  assert.deepEqual(move('archive/a.test.ts'), ['deleted-test 1 adds: did not run, as the run leaves out the file it moved to']);
  assert.deepEqual(move('archive/a.test.ts', new Map([['src/c.test.ts', ran('x')], ['archive/a.test.ts', ran('adds')]])), []);
  // Tests of a folder that was not in the run either, or shared ones: the run cannot tell.
  assert.deepEqual(move('archive/a.test.ts', new Map([['lib/c.test.ts', ran('x')]])), []);
  assert.deepEqual(move('archive/a.test.ts', new Map()), []);
  assert.deepEqual(move('src/testing/contract.ts'), []);
});

test('a test that ends before its first check is found, with or without a run', () => {
  for (const results of [undefined, ran('adds')]) {
    assert.deepEqual(said(compare(A, "it('adds', () => { if (!process.env.X) return; expect(1).toBe(1); });\n", results)), ['skip 1 adds: ends before its first check']);
    assert.deepEqual(said(compare(A, "it('adds', () => { return; expect(1).toBe(1); });\n", results)), ['skip 1 adds: ends before its first check']);
  }
  const RETURNS = "it('adds', () => { if (!process.env.X) return; expect(1).toBe(1); });\n";
  assert.deepEqual(said(compare(RETURNS, `// more\n${RETURNS}`, ran('adds'))), []);
  assert.deepEqual(said(compare(RETURNS, RETURNS.replace('if', 'if (!db) return; if'), ran('adds'))), ['skip 1 adds: ends before its first check']);
  assert.deepEqual(said(compare(B, RETURNS + B, ran('adds', 'second'))), [], 'a new test');
  assert.deepEqual(said(compare(A, RETURNS.replace('it(', 'it.skip('), off('adds'))), ['skip 1 adds: did not run'], 'once is enough');
});

test('what did not run before, or runs still, is left alone', () => {
  const none = (before, now, results, what) => assert.deepEqual(said(compare(before, now, results)), [], what ?? now);
  none(A + B, `// more\n${A}${B}`, ran('adds', 'second'));
  none(A + B, around('if (process.env.X) {'), ran('adds', 'second'), 'a condition that holds');
  none(A + B, around('if (process.env.X) {'), undefined, 'no run');
  none(A + B, `describe('g', () => {\n  ${A}});\n${B}`, ran('g > adds', 'second'));
  none(A + B, A.replace('adds', 'sums') + B, ran('sums', 'second'));
  none(around('if (process.env.E2E) {'), `describe('g', () => {\n  if (process.env.E2E) {\n    ${A}  }\n});\n${B}`, ran('second'), 'the same condition, elsewhere');
  none("it.skipIf(!process.env.X)('old', () => {});\n", "it.skipIf(!process.env.X)('new', () => {});\n", off('new'));
  none("it.skipIf(!process.env.X)('old', () => {});\n", "it.skipIf(!process.env.X)('old', () => { more(); });\n", off('old'));
  none("it.skip('adds', () => {});\n", "it.skipIf(!process.env.X)('adds', () => {});\n", off('adds'), 'it was off');
  none(A, `${A}const rows = [\n  { todo: 'Buy milk' },\n  { skip: size },\n];\nif (!globalThis.crypto) polyfill();\n`, ran('adds'));
  none(A + B, `it.only('adds', () => {});\n${B}`, [...ran('adds'), ...off('second')], '`.only` is an item of its own');
  none("it.each([1, 2])('adds %i $name.first $0', () => {});\n", "it.each([1])('adds %i $name.first $0', () => {});\n", ran('adds 1 Ann x'));
  none('it(`a\nb ${x} c ${y}`, () => {});\n', 'it(`a\r\nb ${x} c ${y}`, () => {});\r\n// more', ran('a\nb 1 c 2'));
  none(A, null, undefined, 'a file that is gone');
  // A new test that does not run is only named.
  const fresh = compare(B, `it.skipIf(!process.env.X)('adds', () => {});\n${B}`, [...off('adds'), ...ran('second')]);
  assert.deepEqual([fresh.items, fresh.markers, fresh.fresh], [[], [], [{ rule: 'skip', file: FILE, line: 1, text: 'adds: did not run' }]]);
  // The report has titles that this reader cannot account for: it could be any of them.
  none(`import { it } from './mine';\n${A}`, `import { it } from './mine';\n// more\n${A}`, ran('[unit] adds'));
  none("function testCase(name) { it(`case ${name}`, () => {}); }\ntestCase('a', () => {});\n", "function testCase(name) { it(`case ${name}`, { timeout: 5 }, () => {}); }\ntestCase('a', () => {});\n", ran('case a'));
});

test('a title is known by its fixed parts, in their order and up to its end', () => {
  // The other test of the file is the only one in the report that it could be.
  const isFound = (title, reported) => said(compare(A, `it(${title}, () => {});\n`, ran(reported))).length === 0;
  for (const [title, reported] of [['`a ${x} b`', 'a 1 b'], ['`a ${x} b ${y} c`', 'a b b b c'], ['`${x}`', ''], ['name', 'any'], ["'a ' + n", 'a 1'], ["'50%% of %s'", '50% of 1'.replace('%', '%')]]) assert.deepEqual(said(compare("it('z', () => {});\n", `it(${title}, () => {});\n`, ran(reported))), [], `${title} ${reported}`);
  assert.equal(isFound('`a ${x} b`', 'a 1 b'), true);
  // One that does not fit is not in the report: it runs no more, when nothing there is unknown.
  const lost = (title, ...reported) => said(compare("it.each(rows)('z', () => {});\nit('other', () => {});\n", `it.each([])(${title}, () => {});\nit(name, () => {});\n`, ran(...reported))).length;
  assert.equal(lost("'a %s b'", 'a 1 b'), 0);
  for (const reported of ['a 1 c', 'x a 1 b', 'a b']) assert.equal(lost("'a %s b'", reported), 1, reported);
  assert.equal(lost("'a %s b %s c'", 'a 1 c 2 b'), 1);
});

test('a shared test in a test file is judged by the calls of its function', () => {
  const C = "export function contract(make) {\n  it('reads', () => { expect(make()).toBe(1); });\n}\n";
  const D = C.replace("it('reads'", "if (make.isFast) it('reads'");
  const after = (before, now, ...titles) => said(compare(before + A, now + A, ran(...titles, 'adds'))).length;
  assert.equal(after(C, `${C}// more\n`), 0, 'it is called from another file');
  assert.equal(after(`${C}contract(a);\n`, `${C}contract(a);\n// more\n`, 'reads'), 0);
  assert.equal(after(`${C}contract(a);\n`, `${C}contract(a);\ncontract(b);\n`, 'reads', 'reads'), 0);
  assert.equal(after(`${C}contract(a);\n`, C), 1);
  assert.equal(after(`${C}contract(a);\n`, `${C}if (process.env.X) contract(a);\n`), 1);
  assert.equal(after(`${D}contract(fast);\n`, `${D}contract(slow);\n`), 1, 'another argument');
  assert.equal(after(`${D}contract(slow);\n`, `${D}contract(slow);\ncontract(slower);\n`), 0, 'it did not run before');
});

test('the tests that leave the list are the markers for the count, each with its file', () => {
  const { markers } = compareTests([
    { path: FILE, before: A + B, now: A.replace('it(', 'it.skip(') + B.replace("it('second'", "it.skipIf(!db)('second'") },
    { path: 'src/b.test.ts', before: A + B, now: `it.todo('adds');\nif (x) ${B}` },
    { path: 'e2e/c.spec.ts', before: "test('opens', async () => {});\n", now: "test.fixme('opens', async () => {});\n" },
    { path: 'src/d.test.ts', before: "it.skip('was off', () => {});\n", now: "it.todo('was off');\nit.skip('is new', () => {});\n" },
  ]);
  assert.deepEqual(markers, [{ rule: 'skip', from: FILE }, { rule: 'skip', from: FILE }, { rule: 'todo', from: 'src/b.test.ts' }, { rule: 'fixme', from: 'e2e/c.spec.ts' }]);
});
