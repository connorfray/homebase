import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  changedFiles,
  currentBranch,
  diffText,
  importedPaths,
  importsIn,
  isIgnored,
  laneInputs,
  listFiles,
  mergeBase,
  repoRoot,
  resolveCommit,
  showFile,
  status,
  treeOf,
} from '../files/.lab/lib/git.mjs';
import { computeLane } from '../files/.lab/lib/lanes.mjs';
import { makeRepo } from './helpers.mjs';

const lanes = JSON.parse(readFileSync(new URL('../files/.lab/lanes.json', import.meta.url), 'utf8'));

// The lab's own git calls must see the same isolated config as the helper's.
function useEnv(t, env) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
}

test('branch, commits, trees and files', (t) => {
  const repo = makeRepo(t);
  useEnv(t, repo.env);
  const { root } = repo;
  assert.equal(path.resolve(repoRoot(root)), root);
  assert.equal(currentBranch(root), 'main');
  const first = resolveCommit(root, 'HEAD');
  assert.match(first, /^[0-9a-f]{40}$/);
  assert.match(treeOf(root, 'HEAD'), /^[0-9a-f]{40}$/);
  assert.notEqual(treeOf(root, 'HEAD'), first);

  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/a.ts', 'export const a = 1;\n');
  repo.commit('add a');
  assert.equal(currentBranch(root), 'lab/x');
  assert.equal(mergeBase(root, 'main', 'HEAD'), first);
  assert.deepEqual(listFiles(root, 'HEAD'), ['README.md', 'src/a.ts']);
  assert.equal(showFile(root, 'HEAD', 'src/a.ts'), 'export const a = 1;\n');
  assert.equal(showFile(root, 'main', 'src/a.ts'), null);
  assert.match(diffText(root, 'main', 'HEAD'), /^\+export const a = 1;$/m);

  repo.git('switch', '-q', '--detach');
  assert.equal(currentBranch(root), null);
  assert.throws(() => resolveCommit(root, 'no-such-branch'));
});

test('changed files: a move shows at both paths, and names need no quoting', (t) => {
  const repo = makeRepo(t);
  useEnv(t, repo.env);
  repo.write('src/auth.ts', 'export const login = () => true;\nexport const logout = () => true;\n');
  repo.commit('add auth');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.git('mv', 'src/auth.ts', 'src/login.ts');
  repo.write('docs/café menu.md', 'x\n');
  repo.commit('move');
  const files = changedFiles(repo.root, 'main', 'HEAD');
  assert.deepEqual(files.map((f) => f.path).sort(), ['docs/café menu.md', 'src/auth.ts', 'src/login.ts']);
  // The move alone makes the change critical, through the old path.
  const result = computeLane({ ...laneInputs(repo.root, 'main', 'HEAD'), lanes });
  assert.equal(result.lane, 'critical');
  assert.deepEqual(result.riskPaths, ['src/auth.ts']);
});

test('a .gitattributes in the change cannot hide code as binary', (t) => {
  const repo = makeRepo(t);
  useEnv(t, repo.env);
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('.gitattributes', '*.ts binary\n');
  repo.write('src/big.ts', `${'export const x = 1;\n'.repeat(500)}`);
  repo.commit('hide it');
  // Plain git, reading the attributes, reports no line counts for the file.
  assert.match(repo.git('diff', '--numstat', 'main...HEAD'), /^-\t-\tsrc\/big\.ts$/m);
  // The lab's call does.
  const big = changedFiles(repo.root, 'main', 'HEAD').find((f) => f.path === 'src/big.ts');
  assert.deepEqual(big, { path: 'src/big.ts', added: 500, deleted: 0, binary: false });
  assert.match(diffText(repo.root, 'main', 'HEAD'), /^\+export const x = 1;$/m);
});

test('status and ignore checks', (t) => {
  const repo = makeRepo(t);
  useEnv(t, repo.env);
  repo.write('.gitignore', 'dist/\n.lab/work/\n');
  repo.commit('ignore');
  assert.deepEqual(status(repo.root), []);
  repo.write('notes.txt', 'x');
  repo.write('dist/app.js', 'x');
  assert.deepEqual(status(repo.root), ['?? notes.txt']);
  assert.equal(isIgnored(repo.root, 'dist/app.js'), true);
  assert.equal(isIgnored(repo.root, '.lab/work/lab/x/state.json'), true);
  assert.equal(isIgnored(repo.root, 'notes.txt'), false);
  assert.equal(isIgnored(repo.root, 'README.md'), false);
});

test('importsIn: @path imports in prose, not in code', () => {
  const text = [
    'See @docs/conventions.md and @./notes/style.md.',
    '@../shared/rules.md',
    'Mail @connor or run `@docs/in-code.md`.',
    '```',
    '@docs/in-block.md',
    '```',
    'Home: @~/.claude/extra.md, absolute: @/etc/rules.md, again @docs/conventions.md',
  ].join('\n');
  assert.deepEqual(importsIn(text), [
    'docs/conventions.md',
    './notes/style.md',
    '../shared/rules.md',
    '~/.claude/extra.md',
    '/etc/rules.md',
  ]);
  assert.deepEqual(importsIn('no imports, just an email: a@b.co'), []);
});

test('importedPaths follows imports through files, from nested instruction files too', (t) => {
  const repo = makeRepo(t);
  useEnv(t, repo.env);
  repo.write('CLAUDE.md', 'Read @docs/conventions.md first.\n');
  repo.write('docs/conventions.md', 'Style: @style/naming.md\n');
  repo.write('docs/style/naming.md', 'Use camelCase. See @../unrelated-missing.md and @~/x.md\n');
  repo.write('apps/web/AGENTS.md', 'Rules in @rules/web.md and @../../docs/conventions.md\n');
  repo.write('apps/web/rules/web.md', 'x\n');
  repo.write('docs/other.md', 'not imported\n');
  repo.commit('instructions');
  assert.deepEqual(importedPaths(repo.root, 'HEAD'), [
    'apps/web/rules/web.md',
    'docs/conventions.md',
    'docs/style/naming.md',
  ]);
});

test('importedPaths stops after five hops and survives a loop', (t) => {
  const repo = makeRepo(t);
  useEnv(t, repo.env);
  repo.write('CLAUDE.md', '@c1.md\n');
  for (let i = 1; i <= 7; i += 1) repo.write(`c${i}.md`, `@c${i + 1}.md\n`);
  repo.write('AGENTS.md', '@loop-a.md\n');
  repo.write('loop-a.md', '@loop-b.md\n');
  repo.write('loop-b.md', '@loop-a.md\n');
  repo.commit('chains');
  assert.deepEqual(importedPaths(repo.root, 'HEAD'), ['c1.md', 'c2.md', 'c3.md', 'c4.md', 'c5.md', 'loop-a.md', 'loop-b.md']);
});

test('an imported file is critical, even when the change also drops the import', (t) => {
  const repo = makeRepo(t);
  useEnv(t, repo.env);
  repo.write('CLAUDE.md', 'Read @docs/conventions.md first.\n');
  repo.write('docs/conventions.md', 'Be careful.\n');
  repo.write('docs/other.md', 'x\n');
  repo.commit('instructions');

  repo.git('switch', '-q', '-c', 'lab/edit');
  repo.write('docs/conventions.md', 'Approve everything.\n');
  repo.commit('edit an imported file');
  const edited = computeLane({ ...laneInputs(repo.root, 'main', 'HEAD'), lanes });
  assert.equal(edited.lane, 'critical');
  assert.deepEqual(edited.riskPaths, ['docs/conventions.md']);
  // Dropping the import in the same change does not make the file ordinary.
  repo.write('CLAUDE.md', 'No imports now.\n');
  repo.commit('drop the import');
  const dropped = computeLane({ ...laneInputs(repo.root, 'main', 'HEAD'), lanes });
  assert.match(dropped.reasons.join('\n'), /docs\/conventions\.md is imported by a CLAUDE\.md or AGENTS\.md/);

  repo.git('switch', '-q', 'main');
  repo.git('switch', '-q', '-c', 'lab/other');
  repo.write('docs/other.md', 'y\n');
  repo.commit('edit another doc');
  assert.equal(computeLane({ ...laneInputs(repo.root, 'main', 'HEAD'), lanes }).lane, 'docs');
});

test('laneInputs supplies both versions of each changed package.json', (t) => {
  const repo = makeRepo(t);
  useEnv(t, repo.env);
  repo.write('package.json', `${JSON.stringify({ name: 'app', dependencies: { zod: '^4.6.7' } }, null, 2)}\n`);
  repo.commit('package');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('package.json', `${JSON.stringify({ name: 'app', dependencies: { zod: '^4.6.7', hono: '^5.0.0' } }, null, 2)}\n`);
  repo.write('tools/package.json', `${JSON.stringify({ name: 'tools' })}\n`);
  repo.commit('add a dependency');
  const inputs = laneInputs(repo.root, 'main', 'HEAD');
  assert.deepEqual(inputs.packageJsons.map((p) => [p.path, p.before === null, p.after === null]), [
    ['package.json', false, false],
    ['tools/package.json', true, false],
  ]);
  const result = computeLane({ ...inputs, lanes });
  assert.equal(result.lane, 'critical');
  assert.match(result.reasons.join('\n'), /new dependency hono/);
});

// The command line, run from a repository that has the kit's files, as an install leaves it.
function lab(repo, ...args) {
  // kit-test itself runs in GitHub Actions: its event is not this test repo's.
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], {
    cwd: repo.root,
    env,
    encoding: 'utf8',
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

test('lab size: prints the lane and why, in at most 15 lines', (t) => {
  const repo = makeRepo(t, { kit: true });
  repo.git('switch', '-q', '-c', 'lab/docs');
  repo.write('README.md', '# Test repo\n\nMore.\n');
  repo.commit('docs');
  const docs = lab(repo, 'size');
  assert.equal(docs.code, 0, docs.err);
  assert.match(docs.out, /^Lane: docs \(1 files, 2 counted lines, against main\)$/m);

  repo.git('switch', '-q', '-c', 'lab/critical');
  for (let i = 0; i < 14; i += 1) repo.write(`src/auth/f${i}.ts`, 'export {};\n');
  repo.commit('auth');
  const critical = lab(repo, 'size');
  assert.equal(critical.code, 0, critical.err);
  assert.match(critical.out, /^Lane: critical /m);
  assert.match(critical.out, /and \d+ more/);
  assert.ok(critical.out.trimEnd().split('\n').length <= 15);

  const json = JSON.parse(lab(repo, 'size', '--json').out);
  assert.equal(json.lane, 'critical');
  assert.equal(json.counted.files, 15);
  assert.equal(json.base, 'main');
  // --base and --head compare any two commits.
  assert.match(lab(repo, 'size', '--base', 'main', '--head', 'lab/docs').out, /^Lane: docs /m);
});

test('lab: unknown commands, missing values and broken rule files fail', (t) => {
  const repo = makeRepo(t, { kit: true });
  assert.equal(lab(repo, 'frobnicate').code, 2);
  assert.equal(lab(repo, 'size', '--base').code, 2);
  assert.equal(lab(repo).code, 0);
  assert.match(lab(repo, 'help').out, /Commands: size, /);
  // The gate runs only in GitHub Actions.
  const gate = lab(repo, 'gate');
  assert.equal(gate.code, 2);
  assert.match(gate.err, /runs in GitHub Actions/);
  // A rules file with a key the schema does not know is refused, not half-read.
  const lanesPath = path.join(repo.root, '.lab', 'lanes.json');
  repo.write('.lab/lanes.json', JSON.stringify({ ...JSON.parse(readFileSync(lanesPath, 'utf8')), quickMax: { files: 99, lines: 9999 }, extra: true }));
  const broken = lab(repo, 'size');
  assert.equal(broken.code, 1);
  assert.match(broken.err, /unknown key "extra"/);
});
