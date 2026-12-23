// `lab doctor` and `lab doctor --canaries` (PROTOCOL.md section 12).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { kitVersion, writeKit } from '../bin/installer.mjs';
import { installManaged } from '../bin/managed.mjs';
import { ALLOWED_SECRETS, canaryReport, doctorLines, githubChecks, HOOK_EVENTS, managedGuardState, runDoctor } from '../files/.lab/lib/doctor.mjs';
import { MIN_CLAUDE_CODE } from '../files/.lab/lib/start.mjs';
import { recordCanary } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const kit = JSON.parse(read('../files/.lab/settings.lab.json'));
const { hooks: _hooks, permissions, env: kitEnv, ...switches } = kit;
const expected = { deny: permissions.deny, switches, env: kitEnv };
const ISO = '2026-12-19T17:31:36Z';
const PROBES = { git: () => 'git version 2.56.1.windows.2', node: () => 'v26.15.0', gitleaks: () => '8.30.1', ghAuth: () => 'Logged in' };
const SESSION = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's1', CLAUDE_CODE_FORK_SUBAGENT: '0' };

function installed(t) {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.commit('install the kit');
  const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'lab-kit-home-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lock = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'lock.json'), 'utf8'));
  // The managed guard is looked for in a temp folder, never in the real Program Files.
  const managedDir = path.join(home, 'ClaudeCode');
  const doctor = (overrides = {}) => runDoctor({ root: repo.root, lock, expected, env: SESSION, home, probes: PROBES, managedDir, ...overrides });
  const failed = (overrides) => doctor(overrides).filter((r) => r.status === 'fail').map((r) => r.name);
  return { repo, home, lock, doctor, failed, managedDir };
}

test('the managed guard: not installed is fine; installed, its copy of the kit must be this release', (t) => {
  const { doctor, failed, managedDir, lock } = installed(t);
  const state = () => doctor().find((r) => r.name === 'managed guard');
  assert.deepEqual([state().status, state().detail], ['ok', 'not installed (it is the optional Stage 5d hardening)']);
  assert.equal(installManaged({ dir: managedDir, env: {}, platform: 'win32' }).ok, true);
  assert.deepEqual([state().status, state().detail], ['ok', `installed, and its copy of the kit is release ${kitVersion()}`]);
  // The project moved to a newer release, or someone edited the managed copy: the
  // managed guard would decide with other rules than the project's.
  writeFileSync(path.join(managedDir, 'lab', 'kit', 'rules.json'), '{"rules": [], "mcpReadOnly": []}');
  rmSync(path.join(managedDir, 'lab', 'kit', 'lib', 'guard.mjs'));
  const stale = state();
  assert.equal(stale.status, 'fail');
  assert.ok(stale.detail.startsWith(`its copy of the kit differs from release ${kitVersion()} in 2 files (.lab/lib/guard.mjs, .lab/rules.json)`), stale.detail);
  assert.match(stale.fix, /install-managed$/);
  assert.deepEqual(failed(), ['managed guard']);
  // Running install-managed again brings it back.
  installManaged({ dir: managedDir, env: {}, platform: 'win32' });
  assert.equal(state().status, 'ok');
  // Without the kit installed there is nothing to compare with.
  assert.equal(doctor({ lock: null }).some((r) => r.name === 'managed guard'), false);
  assert.equal(managedGuardState({ dir: managedDir, lock }).status, 'ok');
});

test('the kit ships the settings doctor compares against, the same as the merge source', () => {
  assert.deepEqual(kit, JSON.parse(read('../merge/settings.lab.json')));
});

test('a fresh install in a live session is all ok', (t) => {
  const { doctor } = installed(t);
  const results = doctor();
  assert.deepEqual(results.filter((r) => r.status !== 'ok'), []);
  const lines = doctorLines(results);
  assert.equal(lines.at(-1), 'Doctor: all checks passed.');
  assert.match(lines[0], new RegExp(`^ok {3}kit files: kit ${kitVersion()}, \\d+ files match the lock$`));
  for (const name of ['actions pinned', 'project settings', 'local settings', 'skills', 'agent teams', 'code mode', 'fork mode', 'git', 'node', 'gitleaks', 'GitHub login']) {
    assert.ok(results.some((r) => r.name === name), name);
  }
});

test('each broken thing is found on its own, with a fix', (t) => {
  const { repo, home, failed, doctor } = installed(t);
  assert.deepEqual(failed({ lock: null }), ['kit files']);
  assert.deepEqual(failed({ env: { ...SESSION, CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' } }), ['agent teams']);
  assert.deepEqual(failed({ env: { ...SESSION, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } }), ['code mode']);
  assert.deepEqual(failed({ env: { ...SESSION, CLAUDE_CODE_FORK_SUBAGENT: '1' } }), ['fork mode']);
  assert.deepEqual(failed({ probes: { ...PROBES, git: () => 'git version 2.39.2' } }), ['git']);
  assert.deepEqual(failed({ probes: { ...PROBES, node: () => 'v20.11.0' } }), ['node']);
  assert.deepEqual(failed({ probes: { ...PROBES, gitleaks: () => null } }), ['gitleaks']);
  // gh not logged in cannot be told from gh missing: it is "cannot check", with a fix.
  const gh = doctor({ probes: { ...PROBES, ghAuth: () => null } }).find((r) => r.name === 'GitHub login');
  assert.deepEqual([gh.status, gh.fix], ['unknown', 'Connor runs `gh auth login`.']);

  repo.write('.lab/rules.json', '{"rules": [], "mcpReadOnly": []}');
  assert.deepEqual(failed(), ['kit files']);
  repo.git('checkout', '--', '.lab/rules.json');

  // A workflow the project had before the kit, with an action pinned to a tag only.
  repo.write('.github/workflows/ci.yml', 'jobs:\n  test:\n    steps:\n      - uses: actions/checkout@v5\n      - uses: actions/setup-node@v6\n');
  assert.deepEqual(failed(), ['actions pinned']);
  const pins = doctor().find((r) => r.name === 'actions pinned');
  assert.equal(pins.detail, '2 not pinned to a full commit SHA: ci.yml: actions/checkout@v5, ci.yml: actions/setup-node@v6');
  assert.match(pins.fix, /Pin each one to a full commit SHA/);
  rmSync(path.join(repo.root, '.github', 'workflows', 'ci.yml'));

  const settingsPath = path.join(repo.root, '.claude', 'settings.json');
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  repo.write('.claude/settings.json', JSON.stringify({ ...settings, disableAllHooks: true, hooks: { ...settings.hooks, PreToolUse: [] }, permissions: { deny: settings.permissions.deny.filter((r) => r !== 'Workflow') } }));
  const broken = doctor().find((r) => r.name === 'project settings');
  assert.equal(broken.status, 'fail');
  assert.match(broken.detail, /no kit hook for PreToolUse; deny rule missing: Workflow; disableAllHooks is not false/);
  repo.git('checkout', '--', '.claude/settings.json');

  repo.write('.claude/settings.local.json', '{"disableAllHooks": true}');
  assert.deepEqual(failed(), ['local settings']);
  repo.write('.claude/settings.local.json', '{}');

  const skill = path.join(repo.root, '.claude', 'skills', 'lab', 'SKILL.md');
  repo.write('.claude/skills/lab/SKILL.md', readFileSync(skill, 'utf8').replace('disable-model-invocation: true\n', ''));
  assert.deepEqual(failed(), ['kit files', 'skills']);
  repo.git('checkout', '--', '.claude/skills/lab/SKILL.md');

  // The user file: disableAllHooks there is overridden by the project file (ok, and said
  // so), but auto-continue at a usage limit is not.
  mkdirSync(path.join(home, '.claude'), { recursive: true });
  writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ disableAllHooks: true, autoContinueAtUsageLimit: true }));
  const withUser = doctor();
  assert.match(withUser.find((r) => r.name === 'user settings').detail, /the project file's false overrides it/);
  assert.equal(withUser.find((r) => r.name === 'usage limit').status, 'fail');
});

test('outside a session, the session checks are "cannot check", not failures', (t) => {
  const { doctor } = installed(t);
  const results = doctor({ env: {} });
  assert.equal(results.find((r) => r.name === 'fork mode').status, 'unknown');
  assert.deepEqual(results.filter((r) => r.status === 'fail'), []);
  assert.equal(doctorLines(results).at(-1), 'Doctor: all checks passed, 1 could not be checked.');
});

test('canaries: every hook must have fired in this session, on a supported version', (t) => {
  const { repo } = installed(t);
  const report = (env = SESSION) => canaryReport({ root: repo.root, env });
  assert.deepEqual(report().map((r) => r.status), HOOK_EVENTS.map(() => 'fail'));
  assert.match(report()[0].detail, /has never fired here/);
  for (const event of HOOK_EVENTS) recordCanary(repo.root, { event, cliVersion: MIN_CLAUDE_CODE, permissionMode: 'auto', sessionId: 's1', at: ISO });
  assert.deepEqual(report().map((r) => r.status), HOOK_EVENTS.map(() => 'ok'));
  assert.equal(report()[2].detail, `fired ${ISO} (Claude Code ${MIN_CLAUDE_CODE}, auto mode)`);
  assert.equal(doctorLines(report()).at(-1), 'Doctor: all checks passed.');
  // Another session's canaries vouch for nothing.
  const other = report({ ...SESSION, CLAUDE_CODE_SESSION_ID: 's2' });
  assert.ok(other.every((r) => r.status === 'fail' && /in another session/.test(r.detail)));
  // The session's version is the newest one a hook read. After `claude update` and
  // `claude --continue` the hooks that fired before the update stand under the new one.
  const later = (minutes) => new Date(Date.parse(ISO) + minutes * 60_000).toISOString();
  recordCanary(repo.root, { event: 'Stop', cliVersion: '2.1.300', permissionMode: 'auto', sessionId: 's1', at: later(1) });
  assert.ok(report().every((r) => r.status === 'fail' && r.detail.endsWith(`below ${MIN_CLAUDE_CODE}`)));
  recordCanary(repo.root, { event: 'PreToolUse', cliVersion: MIN_CLAUDE_CODE, permissionMode: 'auto', sessionId: 's1', at: later(2) });
  assert.deepEqual(report().map((r) => r.status), HOOK_EVENTS.map(() => 'ok'));
  // The first hooks of a new session cannot read the version yet: the session's own
  // version, which a later hook read, stands for them.
  const fired = (event, cliVersion) => recordCanary(repo.root, { event, cliVersion, permissionMode: 'auto', sessionId: 's1', at: later(3) });
  for (const event of ['SessionStart', 'UserPromptSubmit']) fired(event, 'unknown');
  fired('Stop', MIN_CLAUDE_CODE);
  assert.deepEqual(report().map((r) => r.status), HOOK_EVENTS.map(() => 'ok'));
  assert.equal(report()[0].detail, `fired ${later(3)} (Claude Code ${MIN_CLAUDE_CODE}, auto mode)`);
  for (const event of HOOK_EVENTS) fired(event, 'unknown');
  assert.ok(report().every((r) => r.status === 'unknown' && /no hook of this session could read the Claude Code version yet$/.test(r.detail)));
  assert.ok(report({}).every((r) => r.status === 'unknown'));
});

test('the three GitHub checks: secrets, ruleset and the default workflow token', () => {
  const api = (overrides = {}) => ({
    secrets: () => [],
    rulesets: () => [{ name: 'lab-main', target: 'branch', enforcement: 'active' }],
    workflowPermissions: () => 'read',
    ...overrides,
  });
  const run = (overrides, plan = 'pro') => githubChecks({ api: api(overrides), plan });
  const failed = (overrides, plan) => run(overrides, plan).filter((r) => r.status === 'fail').map((r) => r.name);
  assert.deepEqual(run().map((r) => [r.name, r.status, r.detail]), [
    ['Actions secrets', 'ok', 'the repository holds none'],
    ['ruleset', 'ok', 'active: lab-main'],
    ['Actions token', 'ok', 'the default workflow token is read-only'],
  ]);
  // The two deploy secrets are tolerated; any other is one a PR workflow could be made to read.
  assert.deepEqual(failed({ secrets: () => [...ALLOWED_SECRETS] }), []);
  const secrets = run({ secrets: () => ['CLOUDFLARE_API_TOKEN', 'OPENAI_API_KEY', 'NPM_TOKEN'] })[0];
  assert.deepEqual([secrets.status, secrets.detail], ['fail', 'secrets a PR workflow could be made to read: OPENAI_API_KEY, NPM_TOKEN']);
  assert.match(secrets.fix, /Connor removes them/);
  // A ruleset that is off, or one for tags, protects no branch.
  assert.deepEqual(failed({ rulesets: () => [{ name: 'lab-main', target: 'branch', enforcement: 'disabled' }, { name: 'tags', target: 'tag', enforcement: 'active' }] }), ['ruleset']);
  assert.deepEqual(failed({ rulesets: () => [] }), ['ruleset']);
  assert.deepEqual(failed({ rulesets: () => [] }, 'free'), [], 'without Pro a private repo has no ruleset to expect');
  assert.deepEqual(failed({ workflowPermissions: () => 'write' }), ['Actions token']);
  // A call GitHub refuses is "cannot check", not a failure, and the others still run.
  const refused = run({ secrets: () => { throw new Error('gh: Resource not accessible by personal access token (HTTP 403)\nmore'); } });
  assert.deepEqual(refused.map((r) => r.status), ['unknown', 'ok', 'ok']);
  assert.equal(refused[0].detail, 'GitHub did not answer (gh: Resource not accessible by personal access token (HTTP 403))');
  assert.deepEqual(githubChecks({ api: null }).map((r) => [r.name, r.status]), [['Actions secrets', 'unknown'], ['ruleset', 'unknown'], ['Actions token', 'unknown']]);
});

test('command line: doctor and doctor --canaries', (t) => {
  const { repo } = installed(t);
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, CLAUDECODE: _c, CLAUDE_CODE_SESSION_ID: _s, CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: _a, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: _m, ...env } = repo.env;
  const lab = (...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], { cwd: repo.root, env, encoding: 'utf8' });
    return { code: result.status, out: result.stdout };
  };
  const full = lab('doctor');
  assert.ok(full.out.startsWith(`ok   kit files: kit ${kitVersion()}`), full.out);
  assert.match(full.out, /ok {3}project settings: hooks, deny rules and switches are in place/);
  assert.match(full.out, /\nDoctor: /);
  // The test repo has no GitHub origin, so the GitHub checks say they cannot check.
  assert.match(full.out, /\n\? {4}Actions secrets: origin is not a GitHub repository\n\? {4}ruleset: origin is not a GitHub repository\n\? {4}Actions token: origin is not a GitHub repository\n/);
  const canaries = lab('doctor', '--canaries');
  assert.equal(canaries.code, 1);
  assert.match(canaries.out, /^FAIL hook SessionStart: has never fired here\n/);
  assert.match(canaries.out, /Doctor: 7 checks failed\.\n$/);
});

test('the project\'s own agents that the guard blocks are a note, not a fault', (t) => {
  const { repo, doctor, failed } = installed(t);
  const row = () => doctor().find((r) => r.name === 'project agents');
  assert.equal(row(), undefined, 'a project with no agents of its own has nothing to note');
  repo.write('.claude/agents/theory.md', '---\nname: music-theorist\ndescription: name: not this\n---\nname: nor this\n');
  repo.write('.claude/agents/team/qa-engineer.md', 'No frontmatter.\n');
  const note = row();
  assert.deepEqual([note.status, note.detail], ['note', "the guard blocks 2 of this project's 2 own agents: music-theorist, qa-engineer"]);
  assert.match(note.fix, /`extraAgents` in \.lab\/project\.json, by PR/);
  assert.deepEqual(failed(), []);
  const lines = doctorLines(doctor());
  assert.ok(lines.some((line) => /^note project agents: the guard blocks 2 .*\n {7}Fix: /.test(line)));
  assert.equal(lines.at(-1), 'Doctor: all checks passed.');

  const file = path.join(repo.root, '.lab', 'project.json');
  const list = (extraAgents) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), extraAgents }));
  list(['music-theorist']);
  assert.match(row().detail, /^the guard blocks 1 of this project's 2 own agents: qa-engineer$/);
  list(['music-theorist', 'qa-engineer', 'Explore']);
  assert.deepEqual([row().status, row().detail], ['ok', "sessions may start all 2 of this project's own agents"]);

  // Agents may run now, so a checkout one leaves behind must not show up in git.
  const checkouts = () => doctor().find((r) => r.name === 'agent checkouts');
  assert.deepEqual([checkouts().status, checkouts().fix], ['note', 'Add the line `.claude/worktrees/` to .gitignore, by PR.']);
  repo.write('.gitignore', '.claude/worktrees/\n');
  assert.equal(checkouts(), undefined);
  repo.write('.gitignore', '');
  list([]);
  assert.equal(checkouts(), undefined, 'no agent may run, so there is nothing to ignore');
});
