// `lab doctor` (PROTOCOL.md section 12, "Versions and drift"): checks that the lab is
// installed and live. It reports each check as ok, FAIL or "cannot check", and names the
// fix. A "note" is something Connor may want to change, not a fault. It changes nothing.

import { execFileSync, execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { unpinnedActions } from './gate-run.mjs';
import { isIgnored } from './git.mjs';
import { digestText } from './receipt.mjs';
import { projectExtras, readCanaries } from './state.mjs';
import { kitDrift, MIN_CLAUDE_CODE, sessionVersion, versionAtLeast } from './start.mjs';

export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SubagentStop', 'Stop', 'ConfigChange'];
const MIN_GIT = [2, 40]; // GIT_ATTR_SOURCE, which every lab git call sets
const MIN_NODE = 22;

function versionOf(command, args) {
  try {
    // On Windows these are .cmd or .exe shims that need a shell. The words are fixed
    // names from this file, so joining them into one command line is safe.
    if (process.platform === 'win32') return execSync([command, ...args].join(' '), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}
const readJsonIf = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};
const hasLabHook = (groups) =>
  (groups ?? []).some((group) => (group.hooks ?? []).some((hook) => [hook.command, ...(hook.args ?? [])].some((part) => typeof part === 'string' && part.includes('.lab/hooks/'))));

// The project's own agents, by the name Claude Code starts them by: `name` in the file's
// frontmatter, or else the file name. The kit's two are left out.
function ownAgents(root) {
  const dir = join(root, '.claude', 'agents');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith('.md'))
    .map((file) => {
      const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(dir, file), 'utf8'))?.[1] ?? '';
      return /^name:[ \t]*["']?([^"'\r\n]+?)["']?[ \t]*$/m.exec(front)?.[1] ?? basename(file, '.md');
    })
    .filter((name) => !name.startsWith('lab-'))
    .sort();
}

// Runs the checks. Returns [{name, status: 'ok' | 'fail' | 'note' | 'unknown', detail, fix?}].
//   lock      the parsed .lab/lock.json, or null
//   kitSettings  the kit's settings (merge/settings.lab.json is not installed, so the
//                expected deny rules and switches are read from the project file's own
//                kit entries: the caller passes what it expects)
//   env       the environment
//   home      the user's home folder
//   probes    {git(), node(), gitleaks(), ghAuth()}: overridable for tests
//   managedDir  the ClaudeCode folder under Program Files (a temp folder in kit-test)
export function runDoctor({ root, lock, expected, env, home, probes = {}, managedDir }) {
  const results = [];
  const add = (name, status, detail, fix) => results.push({ name, status, detail, ...(fix ? { fix } : {}) });
  const run = { git: () => versionOf('git', ['--version']), node: () => process.version, gitleaks: () => versionOf('gitleaks', ['version']), ghAuth: () => versionOf('gh', ['auth', 'status']), ...probes };

  // The kit itself.
  if (lock === null) {
    add('kit files', 'fail', 'the kit is not installed here (no .lab/lock.json)', 'Install it: lab/PROTOCOL.md section 12.');
  } else {
    const drift = kitDrift(root, lock);
    if (drift.length === 0) add('kit files', 'ok', `kit ${lock.kitVersion}, ${Object.keys(lock.files).length} files match the lock`);
    else add('kit files', 'fail', `${drift.length} differ from the lock: ${drift.slice(0, 3).map((d) => `${d.path} (${d.problem})`).join(', ')}`, 'With every session closed: node <homebase>\\lab\\kit\\bin\\lab.mjs repair');
  }

  // Workflows the project already had. The gate holds a PR to pinned actions only in the
  // workflows it changes, so the ones that were unpinned before the kit came show up here,
  // and in the installer's output, which runs this.
  const workflowDir = join(root, '.github', 'workflows');
  const unpinned = (existsSync(workflowDir) ? readdirSync(workflowDir) : [])
    .filter((name) => /\.ya?ml$/i.test(name))
    .flatMap((name) => unpinnedActions(readFileSync(join(workflowDir, name), 'utf8')).map((ref) => `${name}: ${ref}`));
  if (unpinned.length === 0) add('actions pinned', 'ok', 'every workflow action names a full commit SHA');
  else add('actions pinned', 'fail', `${unpinned.length} not pinned to a full commit SHA: ${unpinned.slice(0, 3).join(', ')}`, 'Pin each one to a full commit SHA in a PR of its own: `lab doctor --ci` fails in lab-checks until they are.');

  // Settings: the project file carries the kit's hooks, deny rules and switches.
  const settings = readJsonIf(join(root, '.claude', 'settings.json'));
  if (settings === null) {
    add('project settings', 'fail', '.claude/settings.json is missing or not JSON', 'Run the installer again, or `repair`.');
  } else {
    const problems = [];
    for (const event of HOOK_EVENTS) if (!hasLabHook(settings.hooks?.[event])) problems.push(`no kit hook for ${event}`);
    const deny = settings.permissions?.deny ?? [];
    for (const rule of expected.deny) if (!deny.includes(rule)) problems.push(`deny rule missing: ${rule}`);
    for (const [key, value] of Object.entries(expected.switches)) if (settings[key] !== value) problems.push(`${key} is not ${JSON.stringify(value)}`);
    for (const [key, value] of Object.entries(expected.env)) if (settings.env?.[key] !== value) problems.push(`env ${key} is not "${value}"`);
    if (problems.length === 0) add('project settings', 'ok', 'hooks, deny rules and switches are in place');
    else add('project settings', 'fail', problems.slice(0, 4).join('; '), 'Run `update` or `repair` from the homebase clone.');
  }
  // Settings that outrank or undercut the project file.
  const local = readJsonIf(join(root, '.claude', 'settings.local.json'));
  if (local?.disableAllHooks === true) add('local settings', 'fail', '.claude/settings.local.json sets disableAllHooks, which outranks the project file', 'Connor removes that key and starts a new session.');
  else add('local settings', 'ok', 'no local switch turns hooks off');
  const user = readJsonIf(join(home, '.claude', 'settings.json'));
  if (user?.disableAllHooks === true) add('user settings', 'ok', 'the user file sets disableAllHooks; the project file\'s false overrides it');
  else add('user settings', 'ok', 'the user file does not turn hooks off');
  if (user?.autoContinueAtUsageLimit === true) add('usage limit', 'fail', 'a user setting continues work by itself at a usage limit, which skips /lab-resume', 'Connor sets autoContinueAtUsageLimit to false in ~/.claude/settings.json.');

  // Skills load only when typed.
  const skillsDir = join(root, '.claude', 'skills');
  const loose = existsSync(skillsDir)
    ? readdirSync(skillsDir).filter((name) => name.startsWith('lab')).filter((name) => !/^disable-model-invocation:\s*true\s*$/m.test(readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8')))
    : ['(no skills folder)'];
  if (loose.length === 0) add('skills', 'ok', 'every lab skill loads only when typed');
  else add('skills', 'fail', `not marked disable-model-invocation: ${loose.join(', ')}`, 'Run `repair` from the homebase clone.');

  // The project's own agents: the guard starts only those the project file lists, and
  // without this line that shows up first as a denial in the middle of some task.
  const own = ownAgents(root);
  const { agents: listed } = projectExtras(root);
  const blocked = own.filter((name) => !listed.includes(name));
  if (blocked.length > 0) {
    add('project agents', 'note', `the guard blocks ${blocked.length} of this project's ${own.length} own agents: ${blocked.join(', ')}`, 'To let sessions start them, add their names to `extraAgents` in .lab/project.json, by PR.');
  } else if (own.length > 0) {
    add('project agents', 'ok', `sessions may start all ${own.length} of this project's own agents`);
  }

  // An agent with its own checkout can leave it behind. Git shows it as an untracked
  // folder unless it is ignored, and then every step asks for it to be committed.
  if (listed.length > 0 && !isIgnored(root, '.claude/worktrees/agent')) {
    add('agent checkouts', 'note', "git does not ignore .claude/worktrees/, where agents' own checkouts are kept: one left behind stops the lab until it is gone", 'Add the line `.claude/worktrees/` to .gitignore, by PR.');
  }

  // The session's environment.
  if (env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS === '1') add('agent teams', 'fail', 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS is 1', 'Connor unsets it and starts a new session.');
  else add('agent teams', 'ok', 'off');
  if (env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE === '1') add('code mode', 'fail', 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE is 1', 'Connor unsets it and starts a new session.');
  else add('code mode', 'ok', 'off');
  if (env.CLAUDECODE === '1' && env.CLAUDE_CODE_FORK_SUBAGENT !== '0') add('fork mode', 'fail', 'fork mode is not switched off in this session', 'Trust the project folder and start a new session.');
  else add('fork mode', env.CLAUDECODE === '1' ? 'ok' : 'unknown', env.CLAUDECODE === '1' ? 'off' : 'not in a Claude Code session');

  // The managed laptop guard (Stage 5d), where it is installed: its own copy of the kit
  // must be this project's release, or it decides with older rules.
  const managed = managedGuardState({ dir: managedDir ?? join(env.ProgramFiles ?? 'C:\\Program Files', 'ClaudeCode'), lock });
  if (managed !== null) add('managed guard', managed.status, managed.detail, managed.fix);

  // Tools.
  const git = /(\d+)\.(\d+)/.exec(run.git() ?? '');
  if (!git) add('git', 'fail', 'git was not found', 'Install Git for Windows.');
  else if (Number(git[1]) < MIN_GIT[0] || (Number(git[1]) === MIN_GIT[0] && Number(git[2]) < MIN_GIT[1])) add('git', 'fail', `git ${git[0]} is below ${MIN_GIT.join('.')}`, 'Update Git for Windows.');
  else add('git', 'ok', `git ${git[0]}`);
  const node = /v(\d+)/.exec(run.node() ?? '');
  if (!node || Number(node[1]) < MIN_NODE) add('node', 'fail', `Node.js ${run.node() ?? 'not found'} is below ${MIN_NODE}`, 'Install Node.js 22 or later.');
  else add('node', 'ok', `Node.js ${run.node()}`);
  if (run.gitleaks() === null) add('gitleaks', 'fail', 'gitleaks was not found', 'Laptop: winget install --id Gitleaks.Gitleaks. Cloud: npm run lab -- tools');
  else add('gitleaks', 'ok', `gitleaks ${run.gitleaks()}`);
  if (run.ghAuth() === null) add('GitHub login', 'unknown', '`gh auth status` did not succeed', 'Connor runs `gh auth login`.');
  else add('GitHub login', 'ok', 'gh is logged in');
  return results;
}

// The state of the managed laptop guard: null when this is not Windows' kind of setup
// to check (no lock), else {status, detail, fix?}.
//   dir  the folder that holds managed-settings.json and lab/
export function managedGuardState({ dir, lock }) {
  if (lock === null) return null;
  const guard = join(dir, 'lab', 'lab-managed-guard.mjs');
  if (!existsSync(join(dir, 'managed-settings.json')) || !existsSync(guard)) {
    return { status: 'ok', detail: 'not installed (it is the optional Stage 5d hardening)' };
  }
  // The managed copy holds the kit's .lab/ files under lab/kit/.
  const stale = [];
  for (const [path, digest] of Object.entries(lock.files)) {
    if (!path.startsWith('.lab/')) continue;
    let text;
    try {
      text = readFileSync(join(dir, 'lab', 'kit', path.slice('.lab/'.length)));
    } catch {
      stale.push(path);
      continue;
    }
    if (digestText(text) !== digest) stale.push(path);
  }
  if (stale.length === 0) return { status: 'ok', detail: `installed, and its copy of the kit is release ${lock.kitVersion}` };
  return {
    status: 'fail',
    detail: `its copy of the kit differs from release ${lock.kitVersion} in ${stale.length} files (${stale.slice(0, 3).join(', ')}): it decides with other rules than this project's`,
    fix: 'In an Administrator PowerShell, with every session closed: node <homebase>\\lab\\kit\\bin\\lab.mjs install-managed',
  };
}

// The Actions secrets a lab repo may hold at repository level: the two for CI deploys
// (Stage 5c keeps them in an environment; at repository level they are tolerated).
export const ALLOWED_SECRETS = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'];

// The three checks that read GitHub (section 12, "Versions and drift"). Each is "cannot
// check" when the call fails: a token without the right to read a setting is expected.
//   api   {secrets(): [name], rulesets(): [{name, target, enforcement}], workflowPermissions(): "read" | "write"}
//   plan  the project's githubPlan: a Free private repo has no rulesets to expect
export function githubChecks({ api, plan = 'pro' }) {
  const results = [];
  const check = (name, read, judge) => {
    let value;
    try {
      value = read();
    } catch (error) {
      results.push({ name, status: 'unknown', detail: `GitHub did not answer (${String(error.message).split('\n')[0].slice(0, 100)})` });
      return;
    }
    results.push({ name, ...judge(value) });
  };
  if (api === null) {
    for (const name of ['Actions secrets', 'ruleset', 'Actions token']) results.push({ name, status: 'unknown', detail: 'origin is not a GitHub repository' });
    return results;
  }
  check('Actions secrets', () => api.secrets(), (names) => {
    const extra = names.filter((name) => !ALLOWED_SECRETS.includes(name));
    return extra.length === 0
      ? { status: 'ok', detail: names.length === 0 ? 'the repository holds none' : `only the deploy secrets: ${names.join(', ')}` }
      : { status: 'fail', detail: `secrets a PR workflow could be made to read: ${extra.join(', ')}`, fix: 'Connor removes them under Settings, Secrets and variables, Actions, or moves them to a main-only environment.' };
  });
  check('ruleset', () => api.rulesets(), (rulesets) => {
    const active = rulesets.filter((ruleset) => ruleset.target === 'branch' && ruleset.enforcement === 'active');
    if (active.length > 0) return { status: 'ok', detail: `active: ${active.map((ruleset) => ruleset.name).join(', ')}` };
    if (plan !== 'pro') return { status: 'ok', detail: 'none, as expected without the Pro plan' };
    return { status: 'fail', detail: 'no active ruleset protects a branch', fix: 'With every session closed: node <homebase>\\lab\\kit\\bin\\lab.mjs setup' };
  });
  check('Actions token', () => api.workflowPermissions(), (permissions) =>
    permissions === 'read'
      ? { status: 'ok', detail: 'the default workflow token is read-only' }
      : { status: 'fail', detail: `the default workflow token is "${permissions}"`, fix: 'Connor sets Settings, Actions, General, Workflow permissions to "Read repository contents and packages permissions".' });
  return results;
}

// The real calls, through the `gh` login, for one repository ("owner/name").
export function githubDoctorApi(slug) {
  const get = (path) => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  return {
    secrets: () => (get(`repos/${slug}/actions/secrets`).secrets ?? []).map((secret) => secret.name),
    rulesets: () => get(`repos/${slug}/rulesets`),
    workflowPermissions: () => get(`repos/${slug}/actions/permissions/workflow`).default_workflow_permissions,
  };
}

// The last fire of each hook, and whether it was in this session and on a supported
// Claude Code version. A hook that fired before the version could be read is judged by the
// version another hook of the same session recorded.
export function canaryReport({ root, env }) {
  const sessionId = env.CLAUDE_CODE_SESSION_ID;
  let canaries = [];
  try {
    canaries = readCanaries(root);
  } catch {
    // none
  }
  const version = sessionVersion(canaries, sessionId);
  return HOOK_EVENTS.map((event) => {
    const canary = canaries.find((c) => c.event === event);
    if (!canary) return { name: `hook ${event}`, status: 'fail', detail: 'has never fired here' };
    if (!sessionId) return { name: `hook ${event}`, status: 'unknown', detail: `last fired ${canary.at}; this shell is not a Claude Code session` };
    if (canary.sessionId !== sessionId) return { name: `hook ${event}`, status: 'fail', detail: `last fired ${canary.at}, in another session` };
    const firedOn = canary.cliVersion === 'unknown' ? version : canary.cliVersion;
    if (firedOn === null) return { name: `hook ${event}`, status: 'unknown', detail: `fired ${canary.at}; no hook of this session could read the Claude Code version yet` };
    if (!versionAtLeast(firedOn, MIN_CLAUDE_CODE)) return { name: `hook ${event}`, status: 'fail', detail: `fired on Claude Code ${firedOn}, below ${MIN_CLAUDE_CODE}` };
    return { name: `hook ${event}`, status: 'ok', detail: `fired ${canary.at} (Claude Code ${firedOn}, ${canary.permissionMode} mode)` };
  });
}

export function doctorLines(results) {
  const mark = { ok: 'ok  ', fail: 'FAIL', note: 'note', unknown: '?   ' };
  const lines = results.map((r) => `${mark[r.status]} ${r.name}: ${r.detail}${r.status !== 'ok' && r.fix ? `\n       Fix: ${r.fix}` : ''}`);
  const failed = results.filter((r) => r.status === 'fail').length;
  const unknown = results.filter((r) => r.status === 'unknown').length;
  lines.push(failed === 0 ? `Doctor: all checks passed${unknown > 0 ? `, ${unknown} could not be checked` : ''}.` : `Doctor: ${failed} checks failed.`);
  return lines;
}
