// `lab.mjs install-managed` and the managed copy of the guard (PROTOCOL.md Stage 5d).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { GUARD_NAME, installManaged, managedDir, mergeManaged } from '../bin/managed.mjs';
import { writeState } from '../files/.lab/lib/state.mjs';
import { ISO, isWidgetGroup, makeRepo, newState, SHA256 } from './helpers.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const template = JSON.parse(read('../optional/managed/managed-settings.json'));
const lab = JSON.parse(read('../merge/settings.lab.json'));

function managed(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'lab-kit-managed-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const install = (overrides = {}) => installManaged({ dir, env: {}, platform: 'win32', ...overrides });
  return { dir, install, settingsPath: path.join(dir, 'managed-settings.json'), guardPath: path.join(dir, 'lab', GUARD_NAME) };
}

// Runs the installed managed guard on one tool call, as Claude Code would.
function runGuard(guardPath, repo, call) {
  const { CLAUDECODE: _c, ...env } = repo.env;
  const result = spawnSync(process.execPath, [guardPath], { cwd: repo.root, env, encoding: 'utf8', input: JSON.stringify({ cwd: repo.root, ...call }) });
  return { code: result.status, err: result.stderr };
}
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });

test('the managed file denies only push, merge and deploy, and turns bypass mode off', () => {
  // A managed denial reaches every session on the laptop, lab or not: tools such as
  // Workflow or AskUserQuestion must not be in it.
  assert.equal(template.permissions.disableBypassPermissionsMode, 'disable');
  assert.equal(template.permissions.deny.length, 8);
  for (const rule of template.permissions.deny) {
    assert.match(rule, /^(Bash|PowerShell)\((git push (--force|-f)|gh pr merge|npx wrangler deploy) \*\)$/);
    assert.ok(lab.permissions.deny.includes(rule), `${rule} is also a project deny rule`);
  }
  // The same matchers as the project's guard hook, with a timeout and block on failure.
  assert.deepEqual(template.hooks.PreToolUse.map((g) => g.matcher), lab.hooks.PreToolUse.filter((g) => !isWidgetGroup(g)).map((g) => g.matcher));
  for (const group of template.hooks.PreToolUse) assert.deepEqual(group.hooks, [{ type: 'command', command: 'node', args: ['<GUARD>'], timeout: 20, onFailure: 'block' }]);
  assert.deepEqual(Object.keys(template.hooks), ['PreToolUse']);
  assert.equal(managedDir({ ProgramFiles: 'C:\\Program Files' }), path.join('C:\\Program Files', 'ClaudeCode'));
});

test('install-managed writes the settings and the guard with its own copy of the kit', (t) => {
  const { install, dir, settingsPath, guardPath } = managed(t);
  const result = install();
  assert.equal(result.ok, true, result.lines.join('\n'));
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  assert.deepEqual(settings.permissions, template.permissions);
  const named = settings.hooks.PreToolUse.map((g) => g.hooks[0].args[0]);
  assert.deepEqual(named, Array(3).fill(guardPath.replaceAll('\\', '/')));
  for (const file of [guardPath, path.join(dir, 'lab', 'kit', 'lib', 'guard.mjs'), path.join(dir, 'lab', 'kit', 'rules.json'), path.join(dir, 'lab', 'kit', 'schemas', 'rules.schema.json')]) assert.equal(existsSync(file), true, file);
  assert.match(result.lines.join('\n'), /Close this administrator window now\. Never start Claude Code from an administrator window\./);
  // Again: the same file, with no doubled hook groups.
  install();
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')), settings);
});

test('what is already in the managed file stays', () => {
  const existing = {
    cleanupPeriodDays: 30,
    permissions: { deny: ['Bash(curl *)', 'Bash(gh pr merge *)'], allow: ['Bash(ls *)'] },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['C:/it/audit.mjs'] }] }] },
  };
  const merged = mergeManaged(existing, template, 'C:\\Program Files\\ClaudeCode\\lab\\lab-managed-guard.mjs');
  assert.equal(merged.cleanupPeriodDays, 30);
  assert.deepEqual(merged.permissions.allow, ['Bash(ls *)']);
  assert.deepEqual(merged.permissions.deny.slice(0, 2), ['Bash(curl *)', 'Bash(gh pr merge *)']);
  assert.equal(merged.permissions.deny.length, 9, 'the rule that was there is not doubled');
  assert.deepEqual(merged.hooks.Stop, existing.hooks.Stop);
  assert.equal(merged.hooks.PreToolUse.length, 4);
  assert.deepEqual(merged.hooks.PreToolUse[0], existing.hooks.PreToolUse[0]);
  assert.equal(merged.hooks.PreToolUse[1].hooks[0].args[0], 'C:/Program Files/ClaudeCode/lab/lab-managed-guard.mjs');
  assert.deepEqual(mergeManaged(merged, template, 'C:\\Program Files\\ClaudeCode\\lab\\lab-managed-guard.mjs'), merged);
});

test('install-managed refuses in a session, off Windows, and on a broken file', (t) => {
  const { install, settingsPath, dir } = managed(t);
  const inSession = install({ env: { CLAUDECODE: '1' } });
  assert.equal(inSession.ok, false);
  assert.match(inSession.lines[0], /no session may write the managed file/);
  assert.match(install({ platform: 'linux' }).lines[0], /built for Windows only/);
  assert.equal(existsSync(path.join(dir, 'lab')), false);
  writeFileSync(settingsPath, '{ not json');
  const broken = install();
  assert.equal(broken.ok, false);
  assert.match(broken.lines[0], /exists and is not JSON\. Fix or remove it first: nothing was changed\./);
  assert.equal(readFileSync(settingsPath, 'utf8'), '{ not json');
  assert.equal(existsSync(path.join(dir, 'lab')), false);
});

test('the managed guard denies a force push in a kit repo, even with hooks turned off there', (t) => {
  const { install, guardPath } = managed(t);
  install();
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  // Local settings cannot reach a managed hook: Claude Code still runs it.
  repo.write('.claude/settings.local.json', '{"disableAllHooks": true}');
  const denied = runGuard(guardPath, repo, bash('git push --force origin lab/x'));
  assert.equal(denied.code, 2);
  assert.match(denied.err, /^lab managed guard G\d+: /);
  assert.equal(runGuard(guardPath, repo, bash('git status')).code, 0);
  assert.equal(runGuard(guardPath, repo, { tool_name: 'Read', tool_input: { file_path: 'README.md' } }).code, 0);
  // It decides with the admin copy of the rules: emptying the project's own changes nothing.
  repo.write('.lab/rules.json', '{"rules": [], "mcpReadOnly": []}');
  assert.equal(runGuard(guardPath, repo, bash('git push --force origin lab/x')).code, 2);
  // It changes nothing in the repo: no state, no canary.
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work')), false);
  assert.equal(existsSync(path.join(repo.root, '.lab', 'tmp')), false);
  // In a kit repo it fails closed.
  const { CLAUDECODE: _c, ...env } = repo.env;
  const garbled = spawnSync(process.execPath, [guardPath], { cwd: repo.root, env, encoding: 'utf8', input: 'not json' });
  assert.equal(garbled.status, 2);
  assert.match(garbled.stderr, /denied, because the guard could not decide \(the hook input is not JSON\)/);
});

test('in a repo without the kit the managed guard returns at once', (t) => {
  const { install, guardPath } = managed(t);
  install();
  const repo = makeRepo(t);
  // Stage 3 step 1 needs this in homebase: a plain session pushes a branch and opens a PR.
  for (const command of ['git push -u origin my-branch', 'gh pr create --fill', 'git push --force origin my-branch']) {
    assert.deepEqual(runGuard(guardPath, repo, bash(command)), { code: 0, err: '' }, command);
  }
  const { CLAUDECODE: _c, ...env } = repo.env;
  assert.equal(spawnSync(process.execPath, [guardPath], { cwd: repo.root, env, encoding: 'utf8', input: 'not json' }).status, 0);
});

test('the managed guard honours the project\'s own list of agents, and still guards that list', (t) => {
  const { install, guardPath } = managed(t);
  install();
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  const file = path.join(repo.root, '.lab', 'project.json');
  const agent = (type) => runGuard(guardPath, repo, { tool_name: 'Agent', tool_input: { subagent_type: type, prompt: 'x' } });
  assert.equal(agent('music-theorist').code, 2);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), extraAgents: ['music-theorist'] }));
  assert.deepEqual(agent('music-theorist'), { code: 0, err: '' });
  assert.equal(agent('general-purpose').code, 2);
  assert.match(runGuard(guardPath, repo, { tool_name: 'Edit', tool_input: { file_path: file } }).err, /^lab managed guard G7: /);
});

test('the managed guard protects the main checkout from an agent in its own', (t) => {
  const { install, guardPath } = managed(t);
  install();
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.commit('install the kit');
  const checkout = path.join(repo.root, '.claude', 'worktrees', 'agent-1');
  repo.git('worktree', 'add', '-q', checkout, '-b', 'worktree-agent-1');
  const { CLAUDE_PROJECT_DIR: _p, ...env } = repo.env;
  const write = (file, started) => runGuard(guardPath, { root: checkout, env: { ...env, ...(started ? { CLAUDE_PROJECT_DIR: started } : {}) } }, { tool_name: 'Write', tool_input: { file_path: file, content: 'x' } });
  for (const started of [undefined, repo.root]) {
    assert.match(write(path.join(repo.root, '.lab', 'rules.json'), started).err, /^lab managed guard G7: /);
    assert.match(write(path.join(checkout, '.lab', 'rules.json'), started).err, /^lab managed guard G7: /);
    assert.equal(write(path.join(checkout, 'src', 'a.ts'), started).code, 0);
  }
  // A session that was started in the worktree has it as its own repository.
  assert.match(write(path.join(checkout, '.lab', 'rules.json'), checkout).err, /^lab managed guard G7: /);
  assert.equal(write(path.join(checkout, 'src', 'a.ts'), checkout).code, 0);
});

test('the managed guard protects another checkout of the repository too', (t) => {
  const { install, guardPath } = managed(t);
  install();
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.commit('install the kit');
  const beside = path.join(path.dirname(repo.root), 'repo-session');
  repo.git('worktree', 'add', '-q', beside, '-b', 'claude/session');
  const write = (file) => runGuard(guardPath, repo, { tool_name: 'Write', tool_input: { file_path: file, content: 'x' } });
  const denied = write(path.join(beside, '.github', 'workflows', 'ci.yml'));
  assert.equal(denied.code, 2);
  assert.match(denied.err, /^lab managed guard G7: .*in another checkout of this repository/);
  assert.deepEqual(write(path.join(beside, 'src', 'a.ts')), { code: 0, err: '' });
});

test('the managed guard keeps to the folder the session was started in', (t) => {
  const { install, guardPath } = managed(t);
  install();
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.commit('install the kit');
  const base = path.dirname(repo.root);
  const beside = path.join(base, 'repo-session');
  const clone = path.join(base, 'clone');
  repo.git('worktree', 'add', '-q', beside, '-b', 'claude/session');
  repo.git('clone', '-q', repo.root, clone);
  repo.git('switch', '-q', '-c', 'lab/x');
  writeState(repo.root, 'lab/x', newState({ approvals: [{ kind: 'reply', value: 'gate change', promptSha256: SHA256, at: ISO }] }));
  const write = (cwd, top) => runGuard(guardPath, { root: cwd, env: { ...repo.env, CLAUDE_PROJECT_DIR: repo.root } }, { tool_name: 'Write', tool_input: { file_path: path.join(top, '.github', 'workflows', 'ci.yml'), content: 'x' } });
  // Connor's word for the change in the project folder counts wherever the session's cwd is.
  for (const cwd of [repo.root, beside]) {
    assert.deepEqual(write(cwd, repo.root), { code: 0, err: '' }, cwd);
    assert.match(write(cwd, beside).err, /in another checkout of this repository/, cwd);
  }
  // A clone is a repository of its own, with no change in progress.
  assert.match(write(clone, clone).err, /No lab change is in progress here/);
});
