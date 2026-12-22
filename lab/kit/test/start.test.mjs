// `lab start`: the start-up checks and the first state of a change.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { repoSlug } from '../files/.lab/lib/git.mjs';
import { digestText } from '../files/.lab/lib/receipt.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { beginChange, kitDrift, MIN_CLAUDE_CODE, pendingTask, slugOf, startProblems } from '../files/.lab/lib/start.mjs';
import { loadSchema, readState, recordCanary } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const KIT_FILES = fileURLToPath(new URL('../files/', import.meta.url));
const ISO = '2026-12-19T17:31:36Z';
const SESSION = 'session-1';
const project = {
  commands: {}, extraRiskGlobs: [], oneWayDoorGlobs: [], trustBoundaryGlobs: [], contractGlobs: [], ignoreForSize: [],
  regressionDir: 'test/regression', githubPlan: 'pro', gateMode: 'observe', reviews: 'off',
  outsideReview: { providers: [], tiers: [], mode: 'off', spotRate: 0 },
  budgets: {
    docs: { targetUsd: 0.4, ceilingUsd: 1.5 }, quick: { targetUsd: 0.85, ceilingUsd: 3 },
    standard: { targetUsd: 3.55, ceilingUsd: 10 }, critical: { targetUsd: 7.7, ceilingUsd: 22 },
  },
  deploy: { mode: 'none' },
};

// Every kit file with its digest, as a lock holds them.
function lockOf() {
  const files = {};
  for (const name of readdirSync(KIT_FILES, { recursive: true, withFileTypes: true })) {
    if (!name.isFile()) continue;
    const full = path.join(name.parentPath, name.name);
    files[path.relative(KIT_FILES, full).split(path.sep).join('/')] = digestText(readFileSync(full));
  }
  return { kitVersion: '0.1.0', kitCommit: 'a'.repeat(40), installedAt: ISO, files };
}

// A repository as an install leaves it, with a session whose hooks have fired and a
// captured task.
function ready(t, { task = '/lab fix the cart total' } = {}) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n');
  repo.write('.lab/project.json', `${JSON.stringify(project)}\n`);
  repo.write('.lab/lock.json', `${JSON.stringify(lockOf())}\n`);
  repo.commit('install the kit');
  repo.git('update-ref', 'refs/remotes/origin/main', 'main');
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse']) {
    recordCanary(repo.root, { event, cliVersion: MIN_CLAUDE_CODE, permissionMode: 'auto', sessionId: SESSION, at: ISO });
  }
  if (task !== null) {
    repo.write('.lab/work/pending-task.json', JSON.stringify({ text: task.replace(/^\/lab /, ''), promptSha256: 'b'.repeat(64), sessionId: SESSION, at: ISO }));
  }
  const deps = (overrides = {}) => ({
    root: repo.root,
    env: { CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CODE_FORK_SUBAGENT: '0' },
    lock: lockOf(),
    task: pendingTask(repo.root),
    mainRedOk: false,
    mainRuns: () => [{ name: 'lab-checks', status: 'completed', conclusion: 'success' }],
    ...overrides,
  });
  return { repo, deps };
}
const checks = (problems) => problems.map((p) => p.check);

test('a ready repository and session may start', (t) => {
  const { deps } = ready(t);
  assert.deepEqual(startProblems(deps()), []);
});

test('each start-up check refuses on its own, with a fix', (t) => {
  const { repo, deps } = ready(t);
  const only = (overrides, check, pattern) => {
    const problems = startProblems(deps(overrides));
    assert.deepEqual(checks(problems), [check], JSON.stringify(problems));
    assert.match(problems[0].problem, pattern);
    assert.ok(problems[0].fix.length > 10);
  };
  only({ task: null }, 'task', /no task was captured/);
  only({ lock: null }, 'kit', /not installed here/);
  only({ env: { CLAUDE_CODE_SESSION_ID: SESSION } }, 'fork mode', /not switched off/);
  only({ env: { CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CODE_FORK_SUBAGENT: '1' } }, 'fork mode', /not switched off/);
  only({ env: { CLAUDE_CODE_FORK_SUBAGENT: '0' } }, 'hooks', /no CLAUDE_CODE_SESSION_ID/);
  only({ mainRuns: () => [{ name: 'lab-checks', status: 'completed', conclusion: 'failure' }] }, 'red main', /^main is red: lab-checks failed/);
  only({ mainRuns: () => { throw new Error('gh: not logged in'); } }, 'red main', /could not be read \(gh: not logged in\)/);
  // A run still going, or a skipped one, does not stop a start. Nor does a red main
  // Connor has answered for.
  assert.deepEqual(startProblems(deps({ mainRuns: () => [{ name: 'x', status: 'in_progress', conclusion: null }, { name: 'y', status: 'completed', conclusion: 'skipped' }] })), []);
  assert.deepEqual(startProblems(deps({ mainRedOk: true, mainRuns: () => [{ name: 'x', status: 'completed', conclusion: 'failure' }] })), []);

  // Canaries from another session, or from an old Claude Code, vouch for nothing.
  const other = startProblems(deps({ env: { CLAUDE_CODE_SESSION_ID: 'session-2', CLAUDE_CODE_FORK_SUBAGENT: '0' } }));
  assert.deepEqual(checks(other), ['hooks', 'hooks', 'hooks']);
  assert.match(other[0].problem, /SessionStart hook has not fired in this session/);
  recordCanary(repo.root, { event: 'PreToolUse', cliVersion: '2.1.353', permissionMode: 'auto', sessionId: SESSION, at: ISO });
  only({}, 'version', new RegExp(`2\\.1\\.353 is below the kit minimum ${MIN_CLAUDE_CODE.replace(/\./g, '\\.')}`));
  recordCanary(repo.root, { event: 'PreToolUse', cliVersion: 'unknown', permissionMode: 'auto', sessionId: SESSION, at: ISO });
  only({}, 'version', /unknown is below/);
  recordCanary(repo.root, { event: 'PreToolUse', cliVersion: '2.2.0', permissionMode: 'auto', sessionId: SESSION, at: ISO });
  assert.deepEqual(startProblems(deps()), []);
});

test('the tree must be clean, main fresh, and hooks not switched off locally', (t) => {
  const { repo, deps } = ready(t);
  repo.write('notes.txt', 'x');
  assert.deepEqual(checks(startProblems(deps())), ['clean tree']);
  repo.commit('more on main');
  assert.deepEqual(checks(startProblems(deps())), ['fresh main'], 'main is ahead of origin/main');
  repo.git('update-ref', 'refs/remotes/origin/main', 'main');
  assert.deepEqual(startProblems(deps()), []);

  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n.claude/settings.local.json\n');
  repo.commit('ignore local settings');
  repo.git('update-ref', 'refs/remotes/origin/main', 'main');
  repo.write('.claude/settings.local.json', '{"disableAllHooks": true}');
  const off = startProblems(deps());
  assert.deepEqual(checks(off), ['hooks']);
  assert.match(off[0].problem, /settings\.local\.json sets disableAllHooks/);
  repo.write('.claude/settings.local.json', '{"disableAllHooks": false}');
  assert.deepEqual(startProblems(deps()), []);
  repo.write('.claude/settings.local.json', '{ not json');
  assert.match(startProblems(deps())[0].problem, /cannot be read/);
});

test('kit files that differ from the lock stop a start', (t) => {
  const { repo, deps } = ready(t);
  assert.deepEqual(kitDrift(repo.root, lockOf()), []);
  const guard = path.join(repo.root, '.lab', 'lib', 'guard.mjs');
  // CRLF line endings are the same file.
  writeFileSync(guard, readFileSync(guard, 'utf8').replace(/\r?\n/g, '\r\n'));
  assert.deepEqual(kitDrift(repo.root, lockOf()), []);
  writeFileSync(guard, 'export const decide = () => ({ decision: "allow" });\n');
  repo.git('rm', '-q', '.lab/rules.json');
  assert.deepEqual(kitDrift(repo.root, lockOf()), [{ path: '.lab/lib/guard.mjs', problem: 'changed' }, { path: '.lab/rules.json', problem: 'missing' }]);
  const problems = startProblems(deps());
  assert.ok(checks(problems).includes('kit'));
  assert.match(problems.find((p) => p.check === 'kit').problem, /\.lab\/lib\/guard\.mjs \(changed\), \.lab\/rules\.json \(missing\)/);
});

test('slugOf makes a short branch name from the task', () => {
  assert.equal(slugOf('Fix the cart total!'), 'fix-the-cart-total');
  assert.equal(slugOf('add a dark mode switch to the settings page, with a preview and a keyboard shortcut'), 'add-a-dark-mode-switch-to-the-settings');
  assert.equal(slugOf('  Ünïcode & "quotes" / slashes\\ '), 'unicode-quotes-slashes');
  assert.equal(slugOf('???'), 'change');
  assert.ok(slugOf('x'.repeat(200)).length <= 40);
  assert.match(slugOf('a'.repeat(39) + ' b ' + 'c'.repeat(30)), /^a{39}$/);
});

test('beginChange makes the branch, writes the first state and takes the task', (t) => {
  const { repo, deps } = ready(t);
  const { branch, state } = beginChange({ root: repo.root, task: deps().task, project });
  assert.equal(branch, 'lab/fix-the-cart-total');
  assert.equal(repo.git('branch', '--show-current'), branch);
  assert.deepEqual(validate(loadSchema('state'), state), []);
  assert.deepEqual(readState(repo.root, branch), state);
  assert.deepEqual([state.phase, state.task.text, state.base], ['brief', 'fix the cart total', repo.git('rev-parse', 'main')]);
  assert.deepEqual([state.lane.effective, state.budget.ceilingUsd], ['docs', 1.5]);
  assert.equal(pendingTask(repo.root), null, 'the captured task is taken once');
});

test('beginChange: a taken branch name gets a number, a cloud branch is kept, and a red main waits on a card', (t) => {
  const { repo } = ready(t);
  const task = { text: 'fix the cart total', promptSha256: 'b'.repeat(64) };
  repo.git('branch', 'lab/fix-the-cart-total');
  repo.git('branch', 'lab/fix-the-cart-total-2');
  assert.equal(beginChange({ root: repo.root, task, project }).branch, 'lab/fix-the-cart-total-3');
  // A second task, started from a lab branch, gets a branch of its own from main.
  assert.equal(beginChange({ root: repo.root, task, project }).branch, 'lab/fix-the-cart-total-4');
  assert.equal(repo.git('rev-parse', 'HEAD'), repo.git('rev-parse', 'main'));

  repo.git('switch', '-q', 'main');
  repo.git('switch', '-q', '-c', 'claude/clever-davinci-bb8vls');
  const cloud = beginChange({ root: repo.root, task, project, redMain: 'main is red: lab-checks failed' });
  assert.equal(cloud.branch, 'claude/clever-davinci-bb8vls');
  assert.deepEqual([cloud.state.phase, cloud.state.pendingCard], ['red-main', { id: 'red-main', replies: ['main red ok <reason>', 'stop'] }]);
  assert.throws(() => beginChange({ root: repo.root, task, project }), /a change is already in progress on claude\/clever-davinci-bb8vls/);
});

test('repoSlug reads owner/name from the origin URL', (t) => {
  const repo = makeRepo(t);
  assert.equal(repoSlug(repo.root), null);
  repo.git('remote', 'add', 'origin', 'https://github.com/connorfray/homebase.git');
  assert.equal(repoSlug(repo.root), 'connorfray/homebase');
  repo.git('remote', 'set-url', 'origin', 'git@github.com:connorfray/my.app');
  assert.equal(repoSlug(repo.root), 'connorfray/my.app');
  repo.git('remote', 'set-url', 'origin', 'https://example.com/x/y.git');
  assert.equal(repoSlug(repo.root), null);
});

test('command line: `lab start` lists what stands in the way and exits 1', (t) => {
  const { repo } = ready(t, { task: null });
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, CLAUDE_CODE_SESSION_ID: _s, CLAUDE_CODE_FORK_SUBAGENT: _f, ...env } = repo.env;
  const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'start'], { cwd: repo.root, env, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^Cannot start yet:\n- task: no task was captured\. Connor types `\/lab <what he wants>`\.\n/);
  assert.match(result.stdout, /- hooks: this shell has no CLAUDE_CODE_SESSION_ID/);
  assert.match(result.stdout, /- fork mode: /);
  assert.ok(result.stdout.trimEnd().split('\n').length <= 15);
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work', 'lab')), false, 'nothing was started');
});
