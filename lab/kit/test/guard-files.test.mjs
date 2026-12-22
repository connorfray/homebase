// G7 (kit, workflow and Claude settings files), G8 (lab state) and G9 (local and user
// settings) for the Edit, Write and NotebookEdit tools, and the real path resolver.
// Their bite tests are in guard.test.mjs with the others.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { createPathResolver, gitPlace } from '../files/.lab/lib/paths.mjs';
import { fakeResolver, makeRepo } from './helpers.mjs';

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

// What the resolver returns for a path in the repository, and for one outside it.
const at = (repo, other = null) => ({ repo, other, userClaude: false });
const OUTSIDE = at(null);
const USER_CLAUDE = { ...OUTSIDE, userClaude: true };

test('resolver: relative, absolute, dotted and not-yet-existing paths', (t) => {
  const { base, root, home } = sandbox(t);
  const resolve = createPathResolver({ root, cwd: path.join(root, 'src'), home });
  assert.deepEqual(resolve('../.lab/rules.json'), at('.lab/rules.json'));
  assert.deepEqual(resolve(path.join(root, '.lab', 'rules.json')), at('.lab/rules.json'));
  assert.deepEqual(resolve('new/deep/file.ts'), at('src/new/deep/file.ts'));
  assert.deepEqual(resolve('..'), at(''));
  assert.deepEqual(resolve(path.join(base, 'elsewhere.txt')), OUTSIDE);
  assert.deepEqual(resolve('../../outside.txt'), OUTSIDE);
  assert.deepEqual(resolve('~/.claude/settings.json'), USER_CLAUDE);
  assert.deepEqual(resolve(path.join(home, '.claude')), USER_CLAUDE);
  assert.deepEqual(resolve('~/notes.txt'), OUTSIDE);
});

test('resolver: a link into a protected folder resolves to its real path', (t) => {
  const { root, home } = sandbox(t);
  // A junction on Windows needs no special rights; elsewhere it is a symbolic link.
  symlinkSync(path.join(root, '.lab'), path.join(root, 'src', 'innocent'), 'junction');
  symlinkSync(path.join(home, '.claude'), path.join(root, 'src', 'prefs'), 'junction');
  const resolve = createPathResolver({ root, cwd: root, home });
  assert.deepEqual(resolve('src/innocent/rules.json'), at('.lab/rules.json'));
  assert.deepEqual(resolve('src/innocent/new-file.json'), at('.lab/new-file.json'));
  assert.deepEqual(resolve('src/prefs/settings.json'), USER_CLAUDE);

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

const windows = { cwd: 'C:\\Users\\u\\app', home: 'C:\\Users\\u', path: path.win32 };

test('Git Bash on Windows spells C:\\x as /c/x: the same path, for files and for git\'s folders', () => {
  const notOnThisDisk = () => {
    throw new Error('no such file');
  };
  for (const cwd of [windows.cwd, '/c/Users/u/app']) {
    const resolve = createPathResolver({ ...windows, cwd, root: windows.cwd, realpath: notOnThisDisk });
    for (const file of ['/c/Users/u/app/.lab/rules.json', '/C/Users/u/app/.lab/rules.json', '~/app/.lab/rules.json', '.lab\\rules.json']) assert.equal(resolve(file).repo, '.lab/rules.json', file);
    assert.equal(resolve('rules.json', ['/c/Users/u/app/.lab']).repo, '.lab/rules.json');
    // The case of a drive's letter, which stays as it was typed, does not matter to Windows.
    const place = (spec) => JSON.parse(JSON.stringify(gitPlace({ dirs: [], inGitBash: true, ...spec }, { ...windows, cwd })).replaceAll('c:', 'C:'));
    assert.deepEqual(place({}), { dir: 'C:\\Users\\u\\app', options: [] });
    for (const dirs of [['/c/Users/u/app-session'], ['C:/Users/u/app-session'], ['../app-session'], ['/c/Users/u', 'app-session']]) {
      assert.deepEqual(place({ dirs }), { dir: 'C:\\Users\\u\\app-session', options: [] }, dirs.join(' '));
    }
    assert.deepEqual(place({ dirs: ['/c/Users/u'], gitDir: '/c/repos/app.git', workTree: 'app' }), { dir: 'C:\\Users\\u', options: ['--git-dir=C:\\repos\\app.git', '--work-tree=C:\\Users\\u\\app'] });
    // Any other program reads /c as a folder on the drive it is on.
    assert.deepEqual(place({ dirs: ['/c/Users/u/app-session'], inGitBash: false }), { dir: 'C:\\c\\Users\\u\\app-session', options: [] });
  }
  // Elsewhere /c is a folder like any other.
  assert.equal(gitPlace({ dirs: ['/c/app'], inGitBash: true }, { cwd: '/repo', path: path.posix }).dir, '/c/app');
});

test('G3: only what Git Bash reads itself may spell a folder /c/x', () => {
  // The session is in the main folder, on main. Beside it is a folder on a branch of its own.
  const branches = { [windows.cwd.toLowerCase()]: 'main', 'c:\\users\\u\\app-session': 'claude/session' };
  const repoAt = (spec) => {
    const branch = branches[gitPlace(spec, windows).dir.toLowerCase()];
    if (!branch) throw new Error('not a git repository');
    return { branch };
  };
  const rule = (tool, command) => decide({ tool, input: { command } }, contextWith({ branch: 'main', repoAt }), rules).rule;
  for (const command of ['git -C /c/Users/u/app-session commit -m x', 'cd /c/Users/u/app-session && git commit -m x', 'cd /c/Users/u && git -C app-session commit -m x', '(cd /c/Users/u/app-session && git commit -m x)']) {
    assert.equal(rule('Bash', command), undefined, command);
  }
  // After a `cd` that fails, PowerShell and cmd go on where they are, and a line that a
  // script or npm starts is one for cmd.
  for (const [tool, command] of [
    ['Bash', 'git commit -m x'],
    ['Bash', 'cd /c/Users/u/app && git commit -m x'],
    ['PowerShell', 'cd /c/Users/u/app-session; git commit -m x'],
    ['PowerShell', 'Set-Location /c/Users/u/app-session; git commit -m x'],
    ['Monitor', 'cd /c/Users/u/app-session; git commit -m x'],
    ['Bash', 'npm exec -c "cd /c/Users/u/app-session & git commit -m x"'],
    ['Bash', 'node -e "require(\'child_process\').execSync(\'cd /c/Users/u/app-session & git commit -m x\')"'],
    ['Bash', 'python -c "import os, subprocess; os.chdir(\'/c/Users/u/app-session\'); subprocess.run([\'git\', \'commit\', \'-m\', \'x\'])"'],
    // The guard does not know where the line's own `~` leads.
    ['Bash', 'git -C ~/app-session commit -m x'],
    ['Bash', "git -C '~/app-session' commit -m x"],
    ['Bash', 'HOME=/c/other; cd ~/app-session; git commit -m x'],
  ]) {
    assert.equal(rule(tool, command), 'G3', command);
  }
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

test('resolver: a path in another checkout of the same repository is found there', (t) => {
  const repo = makeRepo(t);
  const base = path.dirname(repo.root);
  const home = path.join(base, 'home');
  const beside = path.join(base, 'repo-session');
  const within = path.join(repo.root, 'wt', 'inner');
  const agent = path.join(repo.root, '.claude', 'worktrees', 'agent-1');
  repo.git('worktree', 'add', '-q', beside, '-b', 'lab/beside');
  repo.git('worktree', 'add', '-q', within, '-b', 'lab/within');
  repo.git('worktree', 'add', '-q', agent, '-b', 'worktree-agent-1');
  // A second clone is a repository of its own, and so is a folder git knows nothing of.
  repo.git('clone', '-q', repo.root, path.join(base, 'clone'));
  mkdirSync(path.join(base, 'plain'));

  const from = (root) => createPathResolver({ root, cwd: root, home });
  const main = from(repo.root);
  assert.deepEqual(main('.github/x.yml'), at('.github/x.yml'));
  assert.deepEqual(main('../repo-session/.github/x.yml'), at(null, { top: beside, path: '.github/x.yml' }));
  assert.deepEqual(main('.github/x.yml', ['../repo-session']), at(null, { top: beside, path: '.github/x.yml' }));
  assert.deepEqual(main(beside), at(null, { top: beside, path: '' }));
  assert.deepEqual(main('wt/inner/src/a.ts'), at('wt/inner/src/a.ts', { top: within, path: 'src/a.ts' }));
  assert.deepEqual(main('.claude/worktrees/agent-1/src/a.ts'), at('.claude/worktrees/agent-1/src/a.ts', { top: agent, path: 'src/a.ts' }));
  for (const other of ['../clone/.github/x.yml', '../plain/.github/x.yml', '..']) assert.deepEqual(main(other), OUTSIDE, other);

  // The session may itself have started in one: then the main folder is the other one.
  assert.deepEqual(from(beside)('.github/x.yml'), at('.github/x.yml'));
  assert.deepEqual(from(beside)('../repo/.lab/rules.json'), at(null, { top: repo.root, path: '.lab/rules.json' }));

  // A link into it is followed, and a repository made inside it does not hide it.
  symlinkSync(path.join(beside), path.join(repo.root, 'innocent'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(main('innocent/.github/x.yml'), at(null, { top: beside, path: '.github/x.yml' }));
  mkdirSync(path.join(beside, '.github', '.git'), { recursive: true });
  assert.deepEqual(main('../repo-session/.github/x.yml'), at(null, { top: beside, path: '.github/x.yml' }));

  // Git can also write the link between the two as a relative path.
  const linked = readFileSync(path.join(beside, '.git'), 'utf8').trim().slice('gitdir: '.length);
  // On Windows git hides this file, and a hidden file cannot be written over.
  rmSync(path.join(beside, '.git'));
  writeFileSync(path.join(beside, '.git'), `gitdir: ${path.relative(beside, linked)}\n`);
  assert.deepEqual(main('../repo-session/.github/x.yml'), at(null, { top: beside, path: '.github/x.yml' }));
});

// Sessions in /repo, with one other checkout beside it and one inside it.
const others = { resolvePath: fakeResolver({ others: ['/repo-session', '/repo/wt/inner'] }) };

test('G7 to G9: the protected files of another checkout of the repository', () => {
  for (const top of ['../repo-session', '/repo-session', 'wt/inner']) {
    for (const file of ['.lab/rules.json', '.github/workflows/ci.yml', '.claude/settings.json', 'CLAUDE.md', 'apps/web/AGENTS.md', '.mcp.json']) {
      deniedBy('G7', `${top}/${file}`, others);
      // It is another branch, and so another PR: Connor's word for this one does not count.
      deniedBy('G7', `${top}/${file}`, { ...others, ...gateChange });
    }
    deniedBy('G8', `${top}/.lab/work/lab/y/state.json`, others);
    deniedBy('G9', `${top}/.claude/settings.local.json`, { ...others, ...gateChange });
    for (const file of ['apps/web/src/main.tsx', 'docs/DECISIONS/0021.md', '.lab/tmp/x', '.lab/work/lab/y/brief.md']) allowed(`${top}/${file}`, others);
  }
  // The session's own files are judged as before.
  deniedBy('G7', '.github/workflows/ci.yml', others);
  allowed('.github/workflows/ci.yml', { ...others, ...gateChange });
  allowed('../another-repo/.github/workflows/ci.yml', others);
  // The denial names the folder to start Claude in, and offers no reply.
  const { reason, reply } = write('../repo-session/.github/workflows/ci.yml', others);
  assert.match(reason, /in another checkout of this repository.*started from a terminal in \/repo-session, and stop$/);
  assert.equal(reply, undefined);
});

test('G7: the records that git and the guard know a checkout by', () => {
  for (const file of ['../repo-session/.git', 'wt/inner/.git', '.git', '.git/worktrees', '.git/worktrees/repo-session/commondir', '.claude/worktrees/agent-1/.git']) {
    deniedBy('G7', file, others);
    deniedBy('G7', file, { ...others, ...gateChange });
    assert.equal(write(file, { ...others, changeOpen: true }).reply, undefined, file);
  }
  for (const file of ['../another-repo/.git', 'vendor/lib/.git', '.gitignore', '.gitattributes']) allowed(file, others);
});

test('G7 offers `gate change` only where a change is in progress to record it', () => {
  const during = write('.lab/rules.json', { changeOpen: true });
  assert.equal(during.reply, 'gate change');
  assert.match(during.reason, /Show Connor the card that offers `gate change` and stop$/);
  const outside = write('.lab/rules.json', { changeOpen: false });
  assert.equal(outside.reply, undefined);
  assert.match(outside.reason, /No lab change is in progress here.*started with \/lab, or is his to make by hand, and stop$/);
  // G8 and G9 have no reply in any case.
  assert.equal(write('.lab/work/canary.json', { changeOpen: true }).reply, undefined);
  assert.equal(write('.claude/settings.local.json', { changeOpen: true }).reply, undefined);
});
