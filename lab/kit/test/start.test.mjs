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
import { beginChange, kitDrift, MIN_CLAUDE_CODE, nextTaskLine, pendingTask, sessionVersion, slugOf, startProblems } from '../files/.lab/lib/start.mjs';
import { canaryPath, loadSchema, readState, recordCanary } from '../files/.lab/lib/state.mjs';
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
    fetchMain: () => {},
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
  const fired = (event, cliVersion, at = ISO) => recordCanary(repo.root, { event, cliVersion, permissionMode: 'auto', sessionId: SESSION, at });
  fired('PreToolUse', '2.1.353', '2026-12-19T17:31:40Z');
  only({}, 'version', new RegExp(`2\\.1\\.353 is below the kit minimum ${MIN_CLAUDE_CODE.replace(/\./g, '\\.')}`));
  fired('PreToolUse', '2.2.0', '2026-12-19T17:31:40Z');
  assert.deepEqual(startProblems(deps()), []);
});

test('in a new session the first hooks cannot read the version yet: the one that can speaks for all', (t) => {
  const { repo, deps } = ready(t);
  const fired = (event, cliVersion, at = ISO) => recordCanary(repo.root, { event, cliVersion, permissionMode: 'auto', sessionId: SESSION, at });
  // As Claude Code leaves them when `/lab` is the first message of a session.
  fired('SessionStart', 'unknown');
  fired('UserPromptSubmit', 'unknown');
  assert.deepEqual(startProblems(deps()), []);
  // The newest reading counts, whatever hook made it.
  fired('PreToolUse', '2.1.300', '2026-12-19T17:32:00Z');
  assert.match(startProblems(deps())[0].problem, /^Claude Code 2\.1\.300 is below/);
  fired('UserPromptSubmit', MIN_CLAUDE_CODE, '2026-12-19T17:33:00Z');
  assert.deepEqual(startProblems(deps()), []);
  // None of them could: one problem, not three, and not "too old".
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse']) fired(event, 'unknown');
  const [problem, ...more] = startProblems(deps());
  assert.deepEqual([problem.check, more], ['version', []]);
  assert.match(problem.problem, /^no hook of this session could read the Claude Code version yet$/);
  // Another session's reading is not this one's.
  const canaries = JSON.parse(readFileSync(canaryPath(repo.root), 'utf8'));
  assert.equal(sessionVersion([...canaries, { event: 'Stop', cliVersion: '2.2.0', sessionId: 'session-2', at: ISO }], SESSION), null);
});

test('the tree must be clean, main fresh, and hooks not switched off locally', (t) => {
  const { repo, deps } = ready(t);
  repo.write('notes.txt', 'x');
  assert.deepEqual(checks(startProblems(deps())), ['clean tree']);
  repo.commit('more on main');
  const own = startProblems(deps());
  assert.deepEqual(checks(own), ['fresh main']);
  assert.match(own[0].problem, /^the local main has 1 commit that GitHub's main does not have$/);
  repo.git('update-ref', 'refs/remotes/origin/main', 'main');
  assert.deepEqual(startProblems(deps()), []);
  // GitHub's main moved on, for example because a PR merged itself: that stops nothing.
  // The fetch is what shows it, so without one there is no start.
  repo.git('update-ref', 'refs/heads/main', 'main~1');
  repo.git('reset', '-q', '--hard');
  assert.deepEqual(startProblems(deps()), []);
  const offline = startProblems(deps({ fetchMain: () => { throw Object.assign(new Error('Command failed'), { stderr: 'fatal: unable to access\nmore' }); } }));
  assert.deepEqual(checks(offline), ['fresh main']);
  assert.match(offline[0].problem, /^GitHub's main could not be read \(fatal: unable to access\)$/);
  repo.git('update-ref', 'refs/heads/main', 'origin/main');
  repo.git('reset', '-q', '--hard');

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
  // On the laptop the next change gets a branch of its own, merged or not: Connor said which
  // goes first. A cloud session may push only its own branch, so there it needs a new session.
  const cloudSession = startProblems({ ...ready(t).deps(), root: repo.root, env: { CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CODE_FORK_SUBAGENT: '0', CLAUDE_CODE_REMOTE: 'true' } });
  assert.deepEqual(checks(cloudSession), ['cloud branch']);
  assert.match(cloudSession[0].fix, /starts a new cloud session/);
  assert.equal(beginChange({ root: repo.root, task, project }).branch, 'lab/fix-the-cart-total-5');
  assert.equal(readState(repo.root, 'claude/clever-davinci-bb8vls').phase, 'red-main', 'the other change is left as it is');
});

test('a branch name is never used twice: an old change of that name would lend its brief and reviews', (t) => {
  const { repo } = ready(t);
  const begin = (text) => {
    repo.git('switch', '-q', 'main');
    return beginChange({ root: repo.root, task: { text, promptSha256: 'b'.repeat(64) }, project }).branch;
  };
  assert.equal(begin('update the packages'), 'lab/update-the-packages');
  // Merged last month, and `git branch -D` has tidied up. Its folder is still there.
  repo.write('.lab/work/lab/update-the-packages/brief.md', '# Brief of last month\n');
  repo.git('switch', '-q', 'main');
  repo.git('branch', '-q', '-D', 'lab/update-the-packages');
  assert.equal(begin('update the packages'), 'lab/update-the-packages-2');
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work', 'lab', 'update-the-packages-2', 'brief.md')), false);
  // A branch that is on GitHub only, from the other computer.
  repo.git('update-ref', 'refs/remotes/origin/lab/add-a-map', 'main');
  assert.equal(begin('add a map'), 'lab/add-a-map-2');
});

test('beginChange starts from GitHub\'s main, not from a local main that lags behind', (t) => {
  const { repo, deps } = ready(t);
  const old = repo.git('rev-parse', 'main');
  repo.write('src/merged.ts', 'export const merged = true;\n');
  const merged = repo.commit('A PR that GitHub merged by itself');
  repo.git('update-ref', 'refs/remotes/origin/main', merged);
  repo.git('reset', '-q', '--hard', old);
  // The usual place to be after a merge: still on the branch of the change before.
  repo.git('switch', '-q', '-c', 'lab/the-change-before');
  const { state } = beginChange({ root: repo.root, task: deps().task, project });
  assert.equal(repo.git('rev-parse', 'HEAD'), merged);
  assert.equal(state.base, merged);
  assert.ok(existsSync(path.join(repo.root, 'src', 'merged.ts')));
  assert.equal(repo.git('rev-parse', 'main'), merged, 'the local main follows');
  assert.equal(spawnSync('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], { cwd: repo.root, env: repo.env }).status !== 0, true, 'the new branch does not track main');

  // A cloud session's branch that has nothing of its own yet moves up as well.
  repo.git('switch', '-q', '-c', 'claude/quiet-river', old);
  const cloud = beginChange({ root: repo.root, task: { text: 'another', promptSha256: 'b'.repeat(64) }, project });
  assert.deepEqual([cloud.branch, cloud.state.base, repo.git('rev-parse', 'HEAD')], ['claude/quiet-river', merged, merged]);
  // One that has commits of its own keeps them, and is compared from where it left main.
  repo.git('switch', '-q', '-c', 'claude/own-work', old);
  repo.commit('own work');
  const own = beginChange({ root: repo.root, task: { text: 'a third', promptSha256: 'b'.repeat(64) }, project });
  assert.equal(own.state.base, old);
});

test('how Connor goes on after a merged change: a cloud session carries one change', () => {
  const cloud = { CLAUDE_CODE_REMOTE: 'true' };
  assert.equal(nextTaskLine(null, {}), 'For the next change, Connor types `/clear`, then `/lab` and what he wants.');
  assert.equal(nextTaskLine('Add a map', {}), 'A new task is waiting: "Add a map". Connor types `/clear`, then `/lab` to start it.');
  assert.equal(nextTaskLine(null, cloud), 'For the next change, Connor starts a new cloud session and types `/lab` and what he wants there.');
  assert.equal(nextTaskLine('Add a map', cloud), 'A new task is waiting: "Add a map". Connor starts a new cloud session and types it again there.');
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
