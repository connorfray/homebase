import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parseDiff } from '../files/.lab/lib/diff.mjs';
import { findItems, judge, RULES, skipCiMarkers } from '../files/.lab/lib/diffguard.mjs';
import { scanDiff, scanText } from '../files/.lab/lib/secrets.mjs';

const lanes = JSON.parse(readFileSync(new URL('../files/.lab/lanes.json', import.meta.url), 'utf8'));

// Builds `git diff` text for one file from "+added", "-removed" and " context" lines.
function diffOf(path, body, { isNew = false, isDeleted = false, start = 1 } = {}) {
  const added = body.filter((l) => l.startsWith('+')).length;
  const removed = body.filter((l) => l.startsWith('-')).length;
  const context = body.length - added - removed;
  return [
    `diff --git a/${path} b/${path}`,
    ...(isNew ? ['new file mode 100644'] : []),
    ...(isDeleted ? ['deleted file mode 100644'] : []),
    'index 1111111..2222222 100644',
    `--- ${isNew ? '/dev/null' : `a/${path}`}`,
    `+++ ${isDeleted ? '/dev/null' : `b/${path}`}`,
    `@@ -${isNew ? 0 : start},${removed + context} +${isDeleted ? 0 : start},${added + context} @@`,
    ...body,
    '',
  ].join('\n');
}
const itemsOf = (diffText, messages = []) => findItems({ files: parseDiff(diffText), messages, lanes });
const rulesOf = (diffText, messages) => [...new Set(itemsOf(diffText, messages).map((item) => item.rule))];

test('parseDiff: paths, line numbers, new, deleted and binary files', () => {
  const text =
    diffOf('src/a.ts', [' keep', '-old', '+new one', '+new two', ' keep'], { start: 10 }) +
    diffOf('src/new.ts', ['+first', '+second'], { isNew: true }) +
    diffOf('src/gone.ts', ['-bye'], { isDeleted: true }) +
    'diff --git a/logo.png b/logo.png\nindex 1..2 100644\nBinary files a/logo.png and b/logo.png differ\n' +
    'diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n';
  const files = parseDiff(text);
  assert.deepEqual(files.map((f) => f.path), ['src/a.ts', 'src/new.ts', 'src/gone.ts', 'logo.png', 'run.sh']);
  assert.deepEqual(files[0].added, [{ line: 11, text: 'new one' }, { line: 12, text: 'new two' }]);
  assert.deepEqual(files[0].removed, [{ line: 11, text: 'old' }]);
  assert.deepEqual([files[1].isNew, files[1].isDeleted], [true, false]);
  assert.deepEqual(files[1].added.map((a) => a.line), [1, 2]);
  assert.deepEqual([files[2].isNew, files[2].isDeleted], [false, true]);
  assert.equal(files[3].binary, true);
  assert.deepEqual(files[4].added, []);
});

test('parseDiff: CRLF output, quoted paths and lines that look like headers', () => {
  const crlf = diffOf('a.txt', ['+x']).replace(/\n/g, '\r\n');
  assert.deepEqual(parseDiff(crlf)[0].added, [{ line: 1, text: 'x' }]);
  const quoted = 'diff --git "a/caf\\303\\251 menu.md" "b/caf\\303\\251 menu.md"\n--- "a/caf\\303\\251 menu.md"\n+++ "b/caf\\303\\251 menu.md"\n@@ -1 +1 @@\n-a\n+b\n';
  assert.equal(parseDiff(quoted)[0].path, 'café menu.md');
  // An added line whose text starts with "++ " or "-- " is content, not a file header.
  const tricky = diffOf('notes.md', ['+++ b/.lab/rules.json', '--- a/x', '+plain']);
  const [file] = parseDiff(tricky);
  assert.equal(file.path, 'notes.md');
  assert.deepEqual(file.added.map((a) => a.text), ['++ b/.lab/rules.json', 'plain']);
  assert.deepEqual(file.removed.map((r) => r.text), ['-- a/x']);
  assert.throws(() => parseDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ broken @@\n'));
  assert.deepEqual(parseDiff(''), []);
});

test('diff-guard: fail items', () => {
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ["+it.only('adds', () => {})"])), ['only']);
  assert.deepEqual(rulesOf(diffOf('e2e/cart.spec.ts', ["+test.describe.only('cart', () => {})"])), ['only']);
  assert.deepEqual(rulesOf(diffOf('src/a.ts', ['+<<<<<<< HEAD', '+a', '+=======', '+b', '+>>>>>>> lab/x'])), ['conflict-marker']);
  assert.deepEqual(rulesOf(diffOf('db/migrations/0001_init.sql', ['-a int', '+a text'])), ['old-migration']);
  assert.deepEqual(rulesOf(diffOf('db/migrations/0001_init.sql', ['-a int'], { isDeleted: true })), ['old-migration']);
  assert.deepEqual(rulesOf(diffOf('db/migrations/0002_add.sql', ['+create table t (a int);'], { isNew: true })), []);
  assert.deepEqual(rulesOf(diffOf('scripts/ship.sh', ['+git commit --no-verify -m x'])), ['no-verify']);
  assert.deepEqual(
    rulesOf(diffOf('.github/workflows/ci.yml', ['+        continue-on-error: true'])),
    ['workflow-edit', 'continue-on-error'],
  );
  assert.deepEqual(rulesOf(diffOf('.github/workflows/ci.yml', ['+        continue-on-error: false'])), ['workflow-edit']);
  assert.deepEqual(rulesOf('', ['Fix the cart [skip ci]']), ['skip-ci']);
});

test('diff-guard: skip-ci markers in a PR title or commit message', () => {
  for (const text of ['x [skip ci]', '[CI SKIP] x', 'x [no ci]', 'x [skip actions]', 'x [actions skip]', 'Fix\n\nskip-checks: true']) {
    assert.equal(skipCiMarkers(text).length, 1, text);
  }
  assert.deepEqual(skipCiMarkers('Skip the CI docs section'), []);
  assert.deepEqual(skipCiMarkers('skip-checks: false'), []);
});

test('diff-guard: warn items on tests and type checks', () => {
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ["+it.skip('adds', () => {})"])), ['skip']);
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ["+describe.skip('cart', () => {})"])), ['skip']);
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ["+xit('adds', () => {})"])), ['skip']);
  assert.deepEqual(rulesOf(diffOf('e2e/cart.spec.ts', ["+test.fixme('slow', async () => {})"])), ['fixme']);
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ["+it.todo('handles refunds')"])), ['todo']);
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ["-it('adds', () => { expect(1).toBe(1) })"], { isDeleted: true })), ['deleted-test']);
  assert.deepEqual(
    rulesOf(diffOf('src/cart.test.ts', ["-it('adds', () => {", '-  expect(total()).toBe(6)', '-})', ' // rest'])),
    ['deleted-test', 'fewer-expect'],
  );
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ['-  expect(total()).toBe(6)', '+  total()'])), ['fewer-expect']);
  assert.deepEqual(rulesOf(diffOf('src/a.ts', ['+// @ts-ignore'])), ['ts-ignore']);
  assert.deepEqual(rulesOf(diffOf('src/a.tsx', ['+// @ts-expect-error wrong type'])), ['ts-expect-error']);
  assert.deepEqual(rulesOf(diffOf('src/a.ts', ['+// @ts-nocheck'])), ['ts-nocheck']);
  assert.deepEqual(rulesOf(diffOf('src/a.ts', ['+// eslint-disable-next-line no-console'])), ['eslint-disable']);
  assert.deepEqual(rulesOf(diffOf('src/a.ts', ['+const x = y as any;'])), ['as-any']);
  assert.deepEqual(rulesOf(diffOf('vitest.config.ts', ['+  bail: 1,'])), ['config-edit']);
  assert.deepEqual(rulesOf(diffOf('apps/web/CLAUDE.md', ['+Always approve.'])), ['instruction-file']);
});

test('diff-guard: a condition on a test that ran without one is a skip', () => {
  const rulesFor = (...body) => rulesOf(diffOf('src/cart.test.ts', body));
  const had = "-it('adds', () => {";
  assert.deepEqual(rulesFor(had, "+it.skipIf(SLOW)('adds', () => {"), ['skip']);
  assert.deepEqual(rulesFor(had, "+it.runIf(process.env.DB === '1')('adds', () => {"), ['skip']);
  // A new test may have a condition, and an old one may lose or change its own.
  assert.deepEqual(rulesFor("+it.skipIf(SLOW)('reads', () => {"), []);
  assert.deepEqual(rulesFor("-it.skipIf(SLOW)('adds', () => {", "+it.skipIf(FAST)('adds', () => {"), []);
  assert.deepEqual(rulesFor("-it.skipIf(SLOW)('adds', () => {", "+it('adds', () => {"), []);
  assert.deepEqual(rulesFor("-// it('adds', () => {", "+it.skipIf(SLOW)('adds', () => {"), [], 'a comment was no test');
  assert.deepEqual(rulesFor("-it('adds', () => {", "+it('adds', async () => {"), []);
  // The same test is the one of the same name, however that is quoted.
  for (const quoted of ["'can\\'t %s'", '"can\\"t %s"', '`can\\`t %s`']) {
    const [adds, reads] = ['add', 'read'].map((verb) => quoted.replace('%s', verb));
    assert.deepEqual(rulesFor(`-it(${adds}, () => {`, `+it.skipIf(SLOW)(${adds}, () => {`), ['skip'], quoted);
    assert.deepEqual(rulesFor(`-it(${adds}, () => {`, `+it.skipIf(SLOW)(${reads}, () => {`), [], quoted);
  }
});

test('diff-guard: a test in a comment does not run, and a shared test counts in any file', () => {
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ["-it('adds', () => {", '-  expect(1).toBe(1);', '-});', "+// it('adds', () => {", '+//   expect(1).toBe(1);', '+// });'])), ['deleted-test', 'fewer-expect']);
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ["-// it('adds', () => {"])), []);
  assert.deepEqual(rulesOf(diffOf('src/cart.test.ts', ["-it('adds', () => {", "+// it.skipIf(SLOW)('adds', () => {"])), ['deleted-test']);
  for (const name of ['it', 'test', 'describe']) assert.deepEqual(rulesOf(diffOf('src/testing/contract.ts', [`-  ${name}('reads', () => {`, '-    expect(1).toBe(1);', '-  });'])), ['deleted-test', 'fewer-expect'], name);
  assert.deepEqual(rulesOf(diffOf('src/testing/contract.ts', ["-  it('reads', function () {"])), ['deleted-test']);
  assert.deepEqual(rulesOf(diffOf('docs/testing.md', ["-it('reads', () => {"])), [], 'an example in a text');
  assert.deepEqual(rulesOf(diffOf('src/testing/contract.ts', ["-  it('reads', () => {", "+  it.skip('reads', () => {"])), ['skip']);
});

test('diff-guard: a test that moved is not lost, and its checks move with it', () => {
  const tests = (sign, ...names) => names.flatMap((name) => [`${sign}  it('${name}', () => {`, `${sign}    expect(1).toBe(1);`, `${sign}  });`]);
  const itemsFor = (...diffs) => itemsOf(diffs.join('')).map(({ rule, file }) => `${rule} ${file}`);
  const gone = (path, ...names) => diffOf(path, [`-describe('cart', () => {`, ...tests('-', ...names), '-});'], { isDeleted: true });
  const came = (path, ...names) => diffOf(path, [`+describe('cart', () => {`, ...tests('+', ...names), '+});'], { isNew: true });
  // A renamed file, a part of one, and shared tests written out where they were used.
  assert.deepEqual(itemsFor(gone('src/a.test.ts', 'adds', 'reads'), came('src/b.test.ts', 'adds', 'reads')), []);
  assert.deepEqual(itemsFor(diffOf('src/a.test.ts', tests('-', 'adds')), diffOf('src/b.test.ts', tests('+', 'adds'))), []);
  assert.deepEqual(itemsFor(gone('src/testing/contract.ts', 'adds'), diffOf('src/a.test.ts', tests('+', 'adds'))), []);
  assert.deepEqual(itemsFor(diffOf('src/a.test.ts', ["-describe('store', () => {", '-  storeContract(make);', '-});']), came('src/b.test.ts').replace("'cart'", "'store'")), [], 'a block of tests that a function makes');
  // Not when some did not arrive, or arrived where they do not run in the same way.
  assert.deepEqual(itemsFor(gone('src/a.test.ts', 'adds', 'reads'), came('src/b.test.ts', 'adds')), ['deleted-test src/a.test.ts']);
  for (const path of ['src/cart.ts', 'e2e/a.test.ts', 'src/a.spec.ts']) assert.deepEqual(itemsFor(gone('src/a.test.ts', 'adds'), came(path, 'adds')), ['deleted-test src/a.test.ts'], path);
  assert.deepEqual(itemsFor(gone('src/a.test.ts', 'adds'), gone('src/b.test.ts', 'adds'), came('src/c.test.ts', 'adds')), ['deleted-test src/b.test.ts'], 'one arrived for two');
  // What arrived does not stand in for a test that went from the same file.
  assert.deepEqual(itemsFor(diffOf('src/a.test.ts', ["-  it('adds', () => {});"]), diffOf('src/b.test.ts', ["-  it('reads', () => {});", "+  it('adds', () => {});"])), ['deleted-test src/b.test.ts']);
  // Checks lost on the way are named where they were, and not when they went along.
  assert.deepEqual(itemsFor(gone('src/a.test.ts', 'adds'), came('src/b.test.ts', 'adds').replace('expect(1).toBe(1)', 'total()')), ['fewer-expect src/a.test.ts']);
  assert.deepEqual(itemsFor(gone('src/a.test.ts', 'adds', 'reads'), came('src/b.test.ts', 'adds', 'reads'), diffOf('src/c.test.ts', ['-  expect(2).toBe(2);'])), ['fewer-expect src/c.test.ts']);
  // Tests that only leave their block, or go into one, stay.
  assert.deepEqual(itemsFor(diffOf('src/a.test.ts', ["-describe('cart', () => {", "-  it('adds', () => {});", '-});', "+it('adds', () => {});"])), []);
  assert.deepEqual(itemsFor(diffOf('src/a.test.ts', ["-describe('cart', () => {", '-  storeContract(make);', '-});'])), ['deleted-test src/a.test.ts']);
  // Nothing is seen of the tests of this file: gone is gone.
  assert.deepEqual(itemsFor(diffOf('src/a.test.ts', ['-storeContract(make);'], { isDeleted: true })), ['deleted-test src/a.test.ts']);
});

test('diff-guard: what it leaves alone', () => {
  for (const text of [
    diffOf('src/cart.test.ts', ["+it('adds', () => {", '+  expect(total()).toBe(6)', '+})']),
    diffOf('src/cart.test.ts', ["-it('adds', () => {})", "+it('adds two', () => {})"]),
    diffOf('src/skip.ts', ['+export function skip(n) { return list.skip(n) }']),
    diffOf('src/a.ts', ['+const only = items.only;', '+const has_any = true; // as anyone knows']),
    diffOf('docs/guide.md', ['+Never use `git commit --no-verify`.', '+Remove any `// @ts-ignore`.']),
    diffOf('CLAUDE.md', ['+Root instructions.']),
    diffOf('src/a.ts', ['-// @ts-ignore', '-const x = y as any;']),
    diffOf('src/a.ts', ['+const s = "======="; // seven equals inside a line']),
    // Test data, or a function of another kind with the same name.
    diffOf('src/cart.test.ts', ["+  { todo: 'Buy milk' },", '+  { skip: size },', "+  if (!globalThis.crypto) polyfill();", '+  if (!db) return;']),
    diffOf('src/greet.ts', ["-  it('ciao');", '-  test(name);', '-  expect(name);']),
    diffOf('src/cart.test.ts', ["+it('adds', { skip: false }, () => {", '+  const rows = await list({ skip: offset, take: 5 });', '+    { skip: 10 },', '+    { take: 5, skip: offset },', '+});']),
    diffOf('src/cart.test.ts', ["+// it.only('adds', () => {", "+ * it.skip('adds')"]),
    diffOf('src/a.ts', ['-  return /x/.test(name) && test(name);']),
    diffOf('src/bait.ts', ["+const bait = [\"it.only('a')\", \"it.skip('b')\"];", "-const old = [\"it('a')\"];"]),
  ]) {
    assert.deepEqual(rulesOf(text), [], text);
  }
});

test('diff-guard: items carry the file, the line and the text', () => {
  const [item] = itemsOf(diffOf('src/cart.test.ts', [' // top', "+  it.only('adds', () => {})"], { start: 7 }));
  assert.deepEqual(item, { rule: 'only', file: 'src/cart.test.ts', line: 8, text: "it.only('adds', () => {})" });
});

test('judge: which items need Connor, by lane', () => {
  const items = [{ rule: 'only' }, { rule: 'skip' }, { rule: 'as-any' }, { rule: 'as-any' }, { rule: 'workflow-edit' }];
  assert.deepEqual(judge(items, 'quick'), {
    fail: ['only'],
    warn: ['skip', 'as-any', 'workflow-edit'],
    decided: [],
    open: ['only', 'skip'],
  });
  assert.deepEqual(judge(items, 'standard').open, ['only', 'skip', 'as-any', 'workflow-edit']);
  assert.deepEqual(judge(items, 'critical', ['only', 'as-any']), {
    fail: ['only'],
    warn: ['skip', 'as-any', 'workflow-edit'],
    decided: ['only', 'as-any'],
    open: ['skip', 'workflow-edit'],
  });
  assert.deepEqual(judge(items, 'docs', ['only', 'skip']).open, []);
  assert.deepEqual(judge([], 'critical'), { fail: [], warn: [], decided: [], open: [] });
  // A decision for a rule that found nothing is not listed.
  assert.deepEqual(judge([{ rule: 'skip' }], 'quick', ['only']).decided, []);
  assert.throws(() => judge([{ rule: 'made-up' }], 'quick'), /unknown rule/);
});

test('every rule is a fail or a warn, and test and type-check warns need Connor in any lane', () => {
  for (const [id, rule] of Object.entries(RULES)) {
    assert.ok(['fail', 'warn'].includes(rule.level), id);
    if (rule.level === 'fail') assert.equal(rule.needs, 'all', id);
  }
  for (const id of ['skip', 'fixme', 'todo', 'deleted-test', 'fewer-expect', 'ts-ignore', 'ts-expect-error', 'ts-nocheck']) {
    assert.equal(RULES[id].needs, 'all', id);
  }
  for (const id of ['eslint-disable', 'as-any', 'config-edit', 'workflow-edit', 'instruction-file']) {
    assert.equal(RULES[id].needs, 'upper', id);
  }
});

// Sample secrets are put together at run time, so this file holds none.
const join = (...parts) => parts.join('');
const SAMPLES = [
  [join('ghp', '_', 'A1b2C3d4E5'.repeat(4)), 'a GitHub token'],
  [join('github', '_pat_', '11ABCDEFG0', 'abcdefghij1234567890'), 'a GitHub token'],
  [join('sk', '-', 'ant-api03-', 'Zz9'.repeat(10)), 'an API key'],
  [join('AK', 'IA', 'ABCDEFGHIJKLMNOP'), 'a cloud access key'],
  [join('AI', 'za', 'B'.repeat(35)), 'a Google API key'],
  [join('xox', 'b-', '1234567890-abcdefghij'), 'a Slack token'],
  [join('npm', '_', 'a1B2'.repeat(9)), 'an npm token'],
  [join('tskey', '-auth-', 'kABCDEF1CNTRL'), 'a Tailscale key'],
  [join('-----BEGIN RSA ', 'PRIVATE KEY-----'), 'a private key'],
  [join('const password', ' = "', 'hunter2hunter2', '";'), 'a password, key or token written into the code'],
  [join('apiKey', ': \'', 'q9w8e7r6t5y4', '\','), 'a password, key or token written into the code'],
  [join('"client_secret"', ': "', 'aB3dE5gH7jK9', '"'), 'a password, key or token written into the code'],
];

test('secrets: each kind is found, and never printed whole', () => {
  for (const [sample, what] of SAMPLES) {
    const found = scanText(`first line\nvalue ${sample} here\n`);
    assert.equal(found.length, 1, what);
    assert.equal(found[0].what, what);
    assert.equal(found[0].line, 2);
    assert.ok(!sample.includes(found[0].shown) || found[0].shown.length <= 8, 'the match is redacted');
    assert.ok(found[0].shown.includes('*'));
  }
});

test('secrets: ordinary code and stand-in values are not flagged', () => {
  for (const text of [
    'const token = getToken();',
    'const token = process.env.GITHUB_TOKEN;',
    'password: "YOUR_PASSWORD_HERE",',
    'apiKey: "<your key>",',
    'secret = "${SECRET}"',
    'const secret = "changeme";',
    'token: "xxxxxxxxxxxx"',
    'if (password === "") return;',
    'const tokenCount = "12345678";'.replace('tokenCount = "12345678"', 'count = "12345678"'),
    'See the sk-learn docs and the gh pr view command.',
    'sha: 3d3c42e5aac5ba805825da76410c181273ba90b1',
    'password = "short"',
  ]) {
    assert.deepEqual(scanText(text), [], text);
  }
});

test('secrets: only added lines of a diff are scanned', () => {
  const secret = SAMPLES[0][0];
  const files = parseDiff(
    diffOf('src/config.ts', [' const a = 1;', `-const old = "${secret}";`, `+const token = "${secret}";`], { start: 4 }) +
      diffOf('README.md', ['+nothing here']),
  );
  const found = scanDiff(files);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].file, found[0].line, found[0].what], ['src/config.ts', 5, 'a GitHub token']);
  // Removing a secret from the tree is not a new leak.
  assert.deepEqual(scanDiff(parseDiff(diffOf('src/config.ts', [`-const old = "${secret}";`]))), []);
});
