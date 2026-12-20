// `lab doctor` (PROTOCOL.md section 12, "Versions and drift"): checks that the lab is
// installed and live. It reports each check as ok, FAIL or "cannot check", and names the
// fix. It changes nothing.

import { execFileSync, execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readCanaries } from './state.mjs';
import { kitDrift, MIN_CLAUDE_CODE } from './start.mjs';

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

// Runs the checks. Returns [{name, status: 'ok' | 'fail' | 'unknown', detail, fix?}].
//   lock      the parsed .lab/lock.json, or null
//   kitSettings  the kit's settings (merge/settings.lab.json is not installed, so the
//                expected deny rules and switches are read from the project file's own
//                kit entries: the caller passes what it expects)
//   env       the environment
//   home      the user's home folder
//   probes    {git(), node(), gitleaks(), ghAuth()}: overridable for tests
export function runDoctor({ root, lock, expected, env, home, probes = {} }) {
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

  // The session's environment.
  if (env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS === '1') add('agent teams', 'fail', 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS is 1', 'Connor unsets it and starts a new session.');
  else add('agent teams', 'ok', 'off');
  if (env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE === '1') add('code mode', 'fail', 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE is 1', 'Connor unsets it and starts a new session.');
  else add('code mode', 'ok', 'off');
  if (env.CLAUDECODE === '1' && env.CLAUDE_CODE_FORK_SUBAGENT !== '0') add('fork mode', 'fail', 'fork mode is not switched off in this session', 'Trust the project folder and start a new session.');
  else add('fork mode', env.CLAUDECODE === '1' ? 'ok' : 'unknown', env.CLAUDECODE === '1' ? 'off' : 'not in a Claude Code session');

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

// The last fire of each hook, and whether it was in this session and on a supported
// Claude Code version.
export function canaryReport({ root, env }) {
  const sessionId = env.CLAUDE_CODE_SESSION_ID;
  let canaries = [];
  try {
    canaries = readCanaries(root);
  } catch {
    // none
  }
  const atLeast = (version) => {
    const [a, b] = [String(version).split('.').map(Number), MIN_CLAUDE_CODE.split('.').map(Number)];
    if (a.length < 3 || a.some(Number.isNaN)) return false;
    for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
    return true;
  };
  return HOOK_EVENTS.map((event) => {
    const canary = canaries.find((c) => c.event === event);
    if (!canary) return { name: `hook ${event}`, status: 'fail', detail: 'has never fired here' };
    if (!sessionId) return { name: `hook ${event}`, status: 'unknown', detail: `last fired ${canary.at}; this shell is not a Claude Code session` };
    if (canary.sessionId !== sessionId) return { name: `hook ${event}`, status: 'fail', detail: `last fired ${canary.at}, in another session` };
    if (!atLeast(canary.cliVersion)) return { name: `hook ${event}`, status: 'fail', detail: `fired on Claude Code ${canary.cliVersion}, below ${MIN_CLAUDE_CODE}` };
    return { name: `hook ${event}`, status: 'ok', detail: `fired ${canary.at} (Claude Code ${canary.cliVersion}, ${canary.permissionMode} mode)` };
  });
}

export function doctorLines(results) {
  const mark = { ok: 'ok  ', fail: 'FAIL', unknown: '?   ' };
  const lines = results.map((r) => `${mark[r.status]} ${r.name}: ${r.detail}${r.status !== 'ok' && r.fix ? `\n       Fix: ${r.fix}` : ''}`);
  const failed = results.filter((r) => r.status === 'fail').length;
  const unknown = results.filter((r) => r.status === 'unknown').length;
  lines.push(failed === 0 ? `Doctor: all checks passed${unknown > 0 ? `, ${unknown} could not be checked` : ''}.` : `Doctor: ${failed} checks failed.`);
  return lines;
}
