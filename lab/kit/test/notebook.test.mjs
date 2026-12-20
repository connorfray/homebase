// `lab notebook lint`, and pitfall citations as a lane input (PROTOCOL.md sections 2
// and 11).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { laneInputs } from '../files/.lab/lib/git.mjs';
import { computeLane } from '../files/.lab/lib/lanes.mjs';
import { lintNotebook, pitfallCites, readPage, spanDigest } from '../files/.lab/lib/notebook.mjs';
import { makeRepo } from './helpers.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const lanes = JSON.parse(read('../files/.lab/lanes.json'));
const CODE = 'export function total(items) {\n  return items.reduce((sum, i) => sum + i.price * i.qty, 0);\n}\n';
const cite = (overrides = {}) => ({ id: 'E1', path: 'src/cart.ts', symbol: 'total', lines: '1-3', commit: 'a'.repeat(40), span_sha256: spanDigest(CODE, '1-3'), ...overrides });
const pageWith = (evidence) => `---\nx-lab-evidence: ${JSON.stringify(evidence)}\n---\n# Glossary\n\n- **total**: the cart total.\n`;
const lint = (overrides = {}) =>
  lintNotebook({ head: { 'docs/lab/glossary.md': pageWith([cite()]) }, readFile: (p) => (p === 'src/cart.ts' ? CODE : null), ...overrides });
const adr = (status, body = '# 0002 Use D1\n\nWe use D1.\n', extra = '') => `---\nstatus: ${status}\n${extra}---\n\n${body}`;

test('the seeded notebook lints clean', () => {
  const head = Object.fromEntries(
    ['index.md', 'glossary.md', 'pitfalls.md', 'standards.md', 'decisions/0001-adopt-lab.md'].map((name) => [`docs/lab/${name}`, read(`../seed/docs/lab/${name}`)]),
  );
  assert.deepEqual(lintNotebook({ head, readFile: () => null }), { errors: [], warnings: [] });
});

test('readPage and spanDigest: frontmatter, an evidence list over several lines, and line spans', () => {
  const page = readPage('---\nstatus: accepted\nx-lab-evidence: [\n  {"id": "E1", "path": "a.ts"},\n  {"id": "E2", "path": "b.ts"}\n]\nowner: connor\n---\n# Title\n');
  assert.deepEqual(page.fields, { status: 'accepted', owner: 'connor' });
  assert.deepEqual(page.evidence.map((e) => e.id), ['E1', 'E2']);
  assert.equal(page.body, '# Title\n');
  assert.deepEqual(readPage('# No frontmatter\n'), { fields: {}, evidence: [], body: '# No frontmatter\n' });
  assert.equal(spanDigest(CODE, '1-3'), spanDigest(CODE.replace(/\n/g, '\r\n'), '1-3'), 'CRLF checkouts hash the same');
  assert.notEqual(spanDigest(CODE, '2'), spanDigest(CODE, '1-3'));
  for (const bad of ['0-1', '3-2', '1-99', 'all', undefined]) assert.equal(spanDigest(CODE, bad), null, String(bad));
});

test('a citation that matches the code is clean; a stale one warns', () => {
  assert.deepEqual(lint(), { errors: [], warnings: [] });
  const moved = `// a new first line\n${CODE}`;
  const stale = lint({ readFile: () => moved });
  assert.deepEqual(stale.errors, []);
  assert.match(stale.warnings.join('\n'), /glossary\.md: citation E1 is stale: lines 1-3 of src\/cart\.ts changed$/);
  assert.match(lint({ readFile: () => CODE.replace('total', 'sum') }).warnings.join('\n'), /total is not in src\/cart\.ts/);
  assert.match(lint({ readFile: () => null }).warnings.join('\n'), /src\/cart\.ts does not exist/);
  assert.match(lint({ head: { 'docs/lab/glossary.md': pageWith([cite({ lines: '1-99' })]) } }).warnings.join('\n'), /lines 1-99 are not in/);
});

test('a stale citation fails when this change touched the cited file', () => {
  const moved = `// a new first line\n${CODE}`;
  const result = lint({ readFile: () => moved, changed: ['src/cart.ts'] });
  assert.deepEqual(result.warnings, []);
  assert.match(result.errors.join('\n'), /citation E1 is stale: lines 1-3 of src\/cart\.ts changed \(this change touched the file: update the page\)/);
  // Touching another file leaves it a warning.
  assert.deepEqual(lint({ readFile: () => moved, changed: ['src/other.ts'] }).errors, []);
});

test('a broken evidence list and a citation without an id or a path are errors', () => {
  const broken = lint({ head: { 'docs/lab/glossary.md': '---\nx-lab-evidence: [{id: E1}]\n---\n# x\n' } });
  assert.match(broken.errors.join('\n'), /the x-lab-evidence list is not a JSON array/);
  assert.match(lint({ head: { 'docs/lab/glossary.md': pageWith([{ path: 'src/cart.ts' }]) } }).errors.join('\n'), /needs an id and a path/);
});

test('page budgets, and notebook pages are never imported', () => {
  const over = lintNotebook({
    head: { 'docs/lab/index.md': 'line\n'.repeat(151), 'docs/lab/pitfalls.md': 'x\n'.repeat(251), 'docs/lab/glossary.md': 'ok\n' },
    readFile: () => null,
  });
  assert.match(over.errors.join('\n'), /index\.md: 151 lines, over its budget of 150/);
  assert.match(over.errors.join('\n'), /pitfalls\.md: 251 lines, over its budget of 250/);
  assert.match(lintNotebook({ head: { 'docs/lab/index.md': 'x'.repeat(9000) }, readFile: () => null }).errors.join('\n'), /over its budget of 8 KB/);
  assert.match(lint({ imported: ['docs/lab/standards.md', 'docs/other.md'] }).errors.join('\n'), /^docs\/lab\/standards\.md is imported by a CLAUDE\.md or AGENTS\.md: never @import notebook pages$/);
});

test('decision records: short, with a status, and immutable once accepted', () => {
  const p = 'docs/lab/decisions/0002-use-d1.md';
  const check = (head, base) => lintNotebook({ head: head === null ? {} : { [p]: head }, base: base === undefined ? {} : { [p]: base }, readFile: () => null }).errors.join('\n');
  assert.equal(check(adr('accepted')), '');
  assert.match(check(adr('final')), /status must be proposed, accepted or deprecated/);
  assert.match(check(adr('accepted', `${'line\n'.repeat(70)}`)), /lines, over 60/);
  // A proposed record may still change; an accepted one may not.
  assert.equal(check(adr('accepted', '# 0002\n\nNew text.\n'), adr('proposed')), '');
  assert.match(check(adr('accepted', '# 0002\n\nQuietly rewritten.\n'), adr('accepted')), /an accepted decision is immutable/);
  // Retiring it changes only the frontmatter.
  assert.equal(check(adr('deprecated', undefined, 'superseded_by: 0003-use-kv\n'), adr('accepted')), '');
  assert.match(check(adr('deprecated'), adr('accepted')), /names what superseded it/);
  assert.match(check(null, adr('accepted')), /an accepted decision was deleted\. Mark it deprecated instead/);
  assert.equal(check(null, adr('proposed')), '');
});

test('each pitfall names its rule and what enforces it', () => {
  const pitfalls = (entry) => ({ 'docs/lab/pitfalls.md': `# Pitfalls\n\n\`\`\`\n## P-001 <short name>\n- rule: <what must hold>\n\`\`\`\n\n${entry}` });
  const errors = (entry) => lintNotebook({ head: pitfalls(entry), readFile: () => null }).errors.join('\n');
  assert.equal(errors('## P-001 Totals ignore quantity\n- rule: a total multiplies by quantity\n- enforced_by: src/cart.test.ts\n- cites: src/cart.ts\n'), '');
  assert.match(errors('## P-002 No check\n- rule: never trust the client total\n- cites: src/cart.ts\n'), /P-002 has no enforced_by/);
  assert.match(errors('## P-003 Empty\n- rule:\n- enforced_by: <test file>\n'), /P-003 has no rule\n.*P-003 has no enforced_by/);
  assert.deepEqual(pitfallCites('## P-001 x\n- cites: src/cart.ts, src/checkout/total.ts\n\n## P-002 y\n- cites: src/cart.ts\n- cites: <path>, <path>\n'), ['src/cart.ts', 'src/checkout/total.ts']);
  assert.deepEqual(pitfallCites(null), []);
});

test('a file a pitfall cites is at least standard, by the pitfalls page as it stood before the change', (t) => {
  const repo = makeRepo(t);
  repo.write('docs/lab/pitfalls.md', '# Pitfalls\n\n## P-001 Totals ignore quantity\n- rule: multiply by quantity\n- enforced_by: src/cart.test.ts\n- cites: src/cart.ts\n');
  repo.write('src/cart.ts', CODE);
  repo.write('src/other.ts', 'export const x = 1;\n');
  repo.commit('a pitfall');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/cart.ts', CODE.replace('0);', '1);'));
  // The change also drops the pitfall: the lane still goes by the page as it was.
  repo.write('docs/lab/pitfalls.md', '# Pitfalls\n\nNone.\n');
  repo.commit('touch a cited file');
  const saved = { ...process.env };
  Object.assign(process.env, repo.env);
  t.after(() => Object.assign(process.env, saved));
  const inputs = laneInputs(repo.root, 'main', 'HEAD');
  assert.deepEqual(inputs.pitfallPaths, ['src/cart.ts']);
  assert.equal(computeLane({ ...inputs, lanes }).lane, 'standard');
});

test('command line: lint a real repository, and doctor --ci includes it when the base is known', (t) => {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.write('src/cart.ts', CODE);
  const main = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, LAB_BASE_SHA: _b, ...env } = repo.env;
  const lab = (args, extra = {}) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], { cwd: repo.root, env: { ...env, ...extra }, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  repo.write('docs/lab/glossary.md', pageWith([cite()]));
  repo.commit('cite the cart');
  assert.deepEqual(lab(['notebook', 'lint']), { code: 0, out: 'Notebook lint passed.\n', err: '' });
  // The code moves and the page is not updated: this change touched the file, so it fails.
  repo.write('src/cart.ts', `// moved\n${CODE}`);
  repo.commit('move the code');
  const failed = lab(['notebook', 'lint']);
  assert.equal(failed.code, 1);
  assert.match(failed.out, /^error: docs\/lab\/glossary\.md: citation E1 is stale: .*\nNotebook lint failed: 1 errors\.\n$/);
  const doctor = lab(['doctor', '--ci'], { LAB_BASE_SHA: main });
  assert.equal(doctor.code, 1);
  assert.match(doctor.out, /- notebook lint: FAIL \(docs\/lab\/glossary\.md: citation E1 is stale/);
  assert.equal(lab(['notebook']).code, 2);
});
