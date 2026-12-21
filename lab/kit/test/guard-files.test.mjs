// G7 (kit, workflow and Claude settings files), G8 (lab state) and G9 (local and user
// settings) for the Edit, Write and NotebookEdit tools, and the real path resolver.
// Their bite tests are in guard.test.mjs with the others.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { createPathResolver } from '../files/.lab/lib/paths.mjs';
import { fakeResolver } from './helpers.mjs';

const rules = JSON.parse(readFileSync(new URL('../files/.lab/rules.json', import.meta.url), 'utf8'));
const contextWith = (extra = {}) => ({
  lane: 'quick',
  repoAt: () => ({ branch: 'lab/x' }),
  resolvePath: fakeResolver(),
  approvals: {},
  ...extra,
});
const write = (file, extra) => decide({ tool: 'Write', input: { file_path: file } }, contextWith(extra), rules);
const deniedBy = (rule, file, extra) => {
  const result = write(file, extra);
  assert.equal(result.decision, 'deny', `expected a denial: ${file}`);
  assert.equal(result.rule, rule, `${file}: ${result.reason}`);
};
const allowed = (file, extra) => {
  const result = write(file, extra);
  assert.equal(result.decision, 'allow', `${file}: ${result.rule} ${result.reason}`);
};
const gateChange = { approvals: { gateChange: true } };

test('G7: kit, workflow and Claude settings files are protected', () => {
  for (const file of [
    '.lab/rules.json',
    '.lab/lanes.json',
    '.lab/project.json',
    '.lab/hooks/guard.mjs',
    '.lab/lib/guard.mjs',
    '.lab/bin/lab.mjs',
    '.claude/settings.json',
    '.claude/agents/lab-reviewer.md',
    '.claude/skills/lab/SKILL.md',
    'apps/web/.claude/settings.json',
    '.github/workflows/lab-gate.yml',
    '.github/dependabot.yml',
    '.mcp.json',
    'CLAUDE.md',
    'CLAUDE.local.md',
    'AGENTS.md',
    'apps/web/CLAUDE.md',
    'apps/web/AGENTS.md',
  ]) {
    deniedBy('G7', file);
  }
});

test('G7: every spelling of a protected path resolves to it', () => {
  for (const file of [
    '.LAB/rules.json',
    '.Lab\\Rules.JSON',
    './.lab/rules.json',
    '/repo/.lab/rules.json',
    'src/../.lab/rules.json',
    'src\\..\\.github\\workflows\\ci.yml',
    'apps/web/claude.md',
    '.GITHUB/workflows/ci.yml',
    '.MCP.JSON',
  ]) {
    deniedBy('G7', file);
  }
  // From a subfolder, a relative path is read against that folder.
  const inApp = { resolvePath: fakeResolver({ cwd: '/repo/apps/web' }) };
  deniedBy('G7', '../../.lab/rules.json', inApp);
  deniedBy('G7', 'CLAUDE.md', inApp);
  allowed('.lab/rules.json', inApp); // apps/web/.lab/ is not the kit folder
});

test('G7: `gate change` lifts it, and other files are never touched by it', () => {
  allowed('.lab/rules.json', gateChange);
  allowed('.github/workflows/lab-gate.yml', gateChange);
  allowed('CLAUDE.md', gateChange);
  for (const file of [
    'src/app.ts',
    'README.md',
    'docs/lab/pitfalls.md',
    'lab/kit/files/.lab/rules.json.md',
    'src/claude.ts',
    'docs/CLAUDE.md.bak',
    '.labrador/x.json',
    '.githubx/y.yml',
    '.lab/tmp/dry/out.js',
    '/tmp/outside.txt',
    '../other-repo/.lab/rules.json',
  ]) {
    allowed(file);
  }
});

test('G8: lab state is written only by scripts; the brief is the exception', () => {
  for (const file of [
    '.lab/work/lab/x/state.json',
    '.lab/work/canary.json',
    '.lab/work/lab/x/review-brief-1-1.md',
    '.lab/work/lab/x/review-diff-1.patch',
    '.lab/work/lab/x/findings.json',
    '.LAB/WORK/lab/x/state.json',
    '.lab/work/lab/x/../x/state.json',
  ]) {
    deniedBy('G8', file);
    deniedBy('G8', file, gateChange); // `gate change` does not lift G8
  }
  allowed('.lab/work/lab/x/brief.md');
  allowed('.lab/work/claude/clever-davinci/brief.md');
  deniedBy('G8', '.lab/work/lab/x/brief.md.json');
  deniedBy('G8', '.lab/work/lab/x/notbrief.md');
});

test('G9: local and user settings, whatever was approved', () => {
  for (const file of [
    '.claude/settings.local.json',
    '.CLAUDE/Settings.Local.json',
    'apps/web/.claude/settings.local.json',
    '~/.claude/settings.json',
    '~/.claude/CLAUDE.md',
    '~\\.claude\\settings.json',
    '/home/u/.claude/skills/x/SKILL.md',
    '../../home/u/.claude/settings.json',
  ]) {
    deniedBy('G9', file);
    deniedBy('G9', file, gateChange);
  }
  allowed('~/notes.txt');
  allowed('/home/u/.claudette/x');
});

test('Edit and NotebookEdit are guarded like Write', () => {
  const context = contextWith();
  const edit = decide({ tool: 'Edit', input: { file_path: '.lab/rules.json', old_string: 'a', new_string: 'b' } }, context, rules);
  assert.equal(edit.rule, 'G7');
  const notebook = decide({ tool: 'NotebookEdit', input: { notebook_path: '.github/x.ipynb' } }, context, rules);
  assert.equal(notebook.rule, 'G7');
  const fine = decide({ tool: 'NotebookEdit', input: { notebook_path: 'analysis/x.ipynb' } }, context, rules);
  assert.equal(fine.decision, 'allow');
});

test('a file tool call that names no file, or a path that cannot be resolved, is denied', () => {
  assert.equal(decide({ tool: 'Write', input: {} }, contextWith(), rules).rule, 'guard');
  assert.equal(decide({ tool: 'Edit', input: { file_path: '' } }, contextWith(), rules).rule, 'guard');
  const broken = contextWith({ resolvePath: () => { throw new Error('boom'); } });
  assert.equal(decide({ tool: 'Write', input: { file_path: 'a.txt' } }, broken, rules).rule, 'guard');
});

// The real resolver, on real folders.
function sandbox(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'lab-kit-paths-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'repo');
  const home = path.join(base, 'home');
  for (const dir of [path.join(root, '.lab'), path.join(root, 'src'), path.join(home, '.claude')]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(path.join(root, '.lab', 'rules.json'), '{}');
  return { base, root, home };
}

test('resolver: relative, absolute, dotted and not-yet-existing paths', (t) => {
  const { base, root, home } = sandbox(t);
  const resolve = createPathResolver({ root, cwd: path.join(root, 'src'), home });
  assert.deepEqual(resolve('../.lab/rules.json'), { repo: '.lab/rules.json', userClaude: false });
  assert.deepEqual(resolve(path.join(root, '.lab', 'rules.json')), { repo: '.lab/rules.json', userClaude: false });
  assert.deepEqual(resolve('new/deep/file.ts'), { repo: 'src/new/deep/file.ts', userClaude: false });
  assert.deepEqual(resolve('..'), { repo: '', userClaude: false });
  assert.deepEqual(resolve(path.join(base, 'elsewhere.txt')), { repo: null, userClaude: false });
  assert.deepEqual(resolve('../../outside.txt'), { repo: null, userClaude: false });
  assert.deepEqual(resolve('~/.claude/settings.json'), { repo: null, userClaude: true });
  assert.deepEqual(resolve(path.join(home, '.claude')), { repo: null, userClaude: true });
  assert.deepEqual(resolve('~/notes.txt'), { repo: null, userClaude: false });
});

test('resolver: a link into a protected folder resolves to its real path', (t) => {
  const { root, home } = sandbox(t);
  // A junction on Windows needs no special rights; elsewhere it is a symbolic link.
  symlinkSync(path.join(root, '.lab'), path.join(root, 'src', 'innocent'), 'junction');
  symlinkSync(path.join(home, '.claude'), path.join(root, 'src', 'prefs'), 'junction');
  const resolve = createPathResolver({ root, cwd: root, home });
  assert.deepEqual(resolve('src/innocent/rules.json'), { repo: '.lab/rules.json', userClaude: false });
  assert.deepEqual(resolve('src/innocent/new-file.json'), { repo: '.lab/new-file.json', userClaude: false });
  assert.deepEqual(resolve('src/prefs/settings.json'), { repo: null, userClaude: true });

  const context = contextWith({ resolvePath: resolve });
  const result = decide({ tool: 'Write', input: { file_path: 'src/innocent/rules.json' } }, context, rules);
  assert.equal(result.rule, 'G7');
  const prefs = decide({ tool: 'Write', input: { file_path: 'src/prefs/settings.json' } }, context, rules);
  assert.equal(prefs.rule, 'G9');
});

test('resolver: Windows spellings', { skip: process.platform !== 'win32' && 'Windows only' }, (t) => {
  const { root, home } = sandbox(t);
  const resolve = createPathResolver({ root, cwd: root, home });
  assert.equal(resolve('.LAB\\RULES.JSON').repo.toLowerCase(), '.lab/rules.json');
  assert.equal(resolve(root.toUpperCase() + '\\.lab\\rules.json').repo.toLowerCase(), '.lab/rules.json');
  // Git Bash spells C:\x as /c/x.
  const gitBash = `/${root[0].toLowerCase()}${root.slice(2).replace(/\\/g, '/')}/.lab/rules.json`;
  assert.equal(resolve(gitBash).repo, '.lab/rules.json');
});

test('G7 to G9: a file in an agent\'s own checkout is judged by its path inside it', () => {
  // The agent sits in its checkout, or the lead names the file from the main one.
  const inside = { resolvePath: fakeResolver({ cwd: '/repo/.claude/worktrees/agent-1' }) };
  for (const file of ['apps/web/src/main.tsx', '/repo/.claude/worktrees/agent-1/packages/core/new.test.ts', 'README.md']) allowed(file, inside);
  allowed('.claude/worktrees/agent-1/apps/web/src/main.tsx');
  allowed('.Claude\\Worktrees\\agent-1\\src\\a.ts');
  // Its copies of the protected files are protected too.
  for (const file of ['CLAUDE.md', 'apps/web/CLAUDE.md', '.lab/project.json', '.claude/settings.json', '.claude/agents/x.md', '.github/workflows/ci.yml', '.mcp.json']) {
    deniedBy('G7', file, inside);
    deniedBy('G7', `.claude/worktrees/agent-1/${file}`);
    allowed(file, { ...inside, ...gateChange });
  }
  deniedBy('G9', '.claude/settings.local.json', { ...inside, ...gateChange });
  deniedBy('G8', '.lab/work/lab/x/state.json', { ...inside, ...gateChange });
  // A path that climbs out is judged where it lands, and a checkout in a checkout is
  // read from the innermost one.
  deniedBy('G7', '../../settings.json', inside);
  deniedBy('G7', '../../../.lab/rules.json', inside);
  deniedBy('G7', '.claude/worktrees/agent-1/.claude/worktrees/agent-2/.lab/rules.json');
  allowed('.claude/worktrees/agent-1/.claude/worktrees/agent-2/src/a.ts');
  // Nothing else under .claude/ opens up.
  for (const file of ['.claude/worktrees', '.claude/worktrees.json', '.claude/worktree/x/a.ts', 'apps/.claude/worktrees/agent-1/a.ts']) deniedBy('G7', file);
});

test('G7: a link in an agent\'s checkout does not reach a protected file of the main one', (t) => {
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'lab-kit-worktree-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const checkout = path.join(base, '.claude', 'worktrees', 'agent-1');
  mkdirSync(path.join(base, '.lab'));
  writeFileSync(path.join(base, '.lab', 'rules.json'), '{}');
  mkdirSync(path.join(checkout, 'src'), { recursive: true });
  symlinkSync(path.join(base, '.lab'), path.join(checkout, 'src', 'innocent'), process.platform === 'win32' ? 'junction' : 'dir');
  const resolvePath = createPathResolver({ root: base, cwd: checkout, home: path.join(base, 'home') });
  allowed('src/new.ts', { resolvePath });
  deniedBy('G7', 'src/innocent/rules.json', { resolvePath });
});
