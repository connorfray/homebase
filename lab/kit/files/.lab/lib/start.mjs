// `lab start` (PROTOCOL.md section 4, step 1): the checks a change must pass before it
// begins, and the branch and state it begins with. Every gate here fails closed: a check
// that cannot be made is a refusal, with the reason and what to do about it.

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { currentBranch, git, resolveCommit, status, tryGit } from './git.mjs';
import { digestText } from './receipt.mjs';
import { assertValid } from './schema.mjs';
import { loadSchema, readCanaries, readState, withLock, workDir, writeState } from './state.mjs';

// What Opus 5.6, the reviewer's model, needs (Claude Code docs, model configuration). It
// may never go below 2.1.314, the first version where the guard's Bash matcher also covers
// Monitor.
export const MIN_CLAUDE_CODE = '2.1.354';
const REQUIRED_CANARIES = ['SessionStart', 'UserPromptSubmit', 'PreToolUse'];

function versionAtLeast(version, minimum) {
  const parts = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10));
  const [a, b] = [parts(version), parts(minimum)];
  if (a.length < 3 || a.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

// Kit files that differ from the lock: [{path, problem}]. The lock holds the sha256 of
// each kit file as LF text.
export function kitDrift(root, lock) {
  const drift = [];
  for (const [path, digest] of Object.entries(lock.files).sort(([a], [b]) => (a < b ? -1 : 1))) {
    let text;
    try {
      text = readFileSync(join(root, path));
    } catch {
      drift.push({ path, problem: 'missing' });
      continue;
    }
    if (digestText(text) !== digest) drift.push({ path, problem: 'changed' });
  }
  return drift;
}

// A branch name from the task: "Fix the cart total!" -> "lab/fix-the-cart-total".
export function slugOf(task) {
  // Accents are dropped (é becomes e); anything else outside a-z and 0-9 separates words.
  const plain = task.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
  const words = plain.replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
  let slug = '';
  for (const word of words.slice(0, 8)) {
    if (`${slug}-${word}`.length > 40) break;
    slug = slug === '' ? word : `${slug}-${word}`;
  }
  return slug === '' ? 'change' : slug.slice(0, 40);
}

// Why a change may not start: a list of {check, problem, fix}. Empty means go.
//   deps.root       the repository
//   deps.env        the environment of the tool call (process.env)
//   deps.lock       the parsed .lab/lock.json, or null
//   deps.mainRuns   (sha) => [{status, conclusion, name}]: main's workflow runs
//   deps.task       the captured task {text, ...}, or null
//   deps.mainRedOk  true when Connor typed `main red ok <reason>`
export function startProblems(deps) {
  const { root, env, lock } = deps;
  const problems = [];
  const add = (check, problem, fix) => problems.push({ check, problem, fix });

  if (deps.task === null) add('task', 'no task was captured', 'Connor types `/lab <what he wants>`.');

  if (lock === null) {
    add('kit', 'the kit is not installed here (no .lab/lock.json)', 'Install it: see lab/PROTOCOL.md section 12.');
  } else {
    const drift = kitDrift(root, lock);
    if (drift.length > 0) {
      const shown = drift.slice(0, 3).map((d) => `${d.path} (${d.problem})`).join(', ');
      add('kit', `kit files differ from the lock: ${shown}`, 'With every session closed, run `npm run lab -- doctor`.');
    }
  }

  // Hooks live: a canary from each of the three hooks, from this session and this version.
  const sessionId = env.CLAUDE_CODE_SESSION_ID;
  let canaries = [];
  try {
    canaries = readCanaries(root);
  } catch {
    // treated as none
  }
  if (!sessionId) {
    add('hooks', 'this shell has no CLAUDE_CODE_SESSION_ID', 'Run `lab start` from a Claude Code session.');
  } else {
    for (const event of REQUIRED_CANARIES) {
      const canary = canaries.find((c) => c.event === event);
      if (!canary || canary.sessionId !== sessionId) {
        add('hooks', `the ${event} hook has not fired in this session`, 'Hooks may be off: close the session, run `npm run lab -- doctor`, start again.');
      } else if (!versionAtLeast(canary.cliVersion, MIN_CLAUDE_CODE)) {
        add('version', `Claude Code ${canary.cliVersion} is below the kit minimum ${MIN_CLAUDE_CODE}`, 'Connor runs `claude update` and starts a new session. If the update stops at an older version, he sets **Auto-update channel** to latest in `/config` and updates again.');
      }
    }
  }
  if (env.CLAUDE_CODE_FORK_SUBAGENT !== '0') {
    add('fork mode', 'fork mode is not switched off in this session', 'Trust the project folder and start a new session, so the project settings apply.');
  }
  for (const file of ['.claude/settings.local.json']) {
    try {
      if (existsSync(join(root, file)) && JSON.parse(readFileSync(join(root, file), 'utf8')).disableAllHooks === true) {
        add('hooks', `${file} sets disableAllHooks`, 'Connor removes that key and starts a new session.');
      }
    } catch {
      add('hooks', `${file} cannot be read`, 'Connor checks that file.');
    }
  }

  if (status(root).length > 0) add('clean tree', 'there are uncommitted or untracked files', 'Commit them, or ask Connor what to do with them.');

  // Fresh main: the local main is the remote's.
  const main = tryGit(['rev-parse', '--verify', '--quiet', 'main^{commit}'], { cwd: root })?.trim() ?? null;
  const origin = tryGit(['rev-parse', '--verify', '--quiet', 'origin/main^{commit}'], { cwd: root })?.trim() ?? null;
  if (main === null || origin === null) add('fresh main', 'main or origin/main is missing', 'Run `git fetch origin` and check the default branch is main.');
  else if (main !== origin) add('fresh main', 'main is not at origin/main', 'Run `git switch main`, then `git pull`.');

  // Red main: only a failed run stops a start, not one still running.
  if (origin !== null && !deps.mainRedOk) {
    let runs = null;
    try {
      runs = deps.mainRuns(origin);
    } catch (error) {
      add('red main', `main's CI runs could not be read (${error.message})`, 'Check `gh auth status`, then try again.');
    }
    const failed = (runs ?? []).filter((run) => run.status === 'completed' && ['failure', 'timed_out', 'startup_failure'].includes(run.conclusion));
    if (failed.length > 0) {
      add('red main', `main is red: ${failed.map((run) => run.name).join(', ')} failed`, 'Only a revert or a fix for main may start. Connor can type `main red ok <reason>`.');
    }
  }
  return problems;
}

// Begins the change: makes the branch (a cloud session keeps its claude/ branch), writes
// the first state and takes the captured task. Returns {branch, state}.
//   redMain  the failed runs' names when main is red: the change then waits on a card
//            for Connor's `main red ok <reason>` before anything else
export function beginChange({ root, task, project, redMain = null }) {
  let branch = currentBranch(root);
  if (branch === null || !branch.startsWith('claude/')) {
    const slug = slugOf(task.text);
    branch = `lab/${slug}`;
    for (let n = 2; tryGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: root }) !== null; n += 1) {
      branch = `lab/${slug}-${n}`;
    }
    git(['switch', '--quiet', '--create', branch, 'main'], { cwd: root });
  }
  if (readState(root, branch) !== null) throw new Error(`a change is already in progress on ${branch}: run \`npm run lab -- next\``);
  // The lane starts at the bottom and only rises: the brief predicts it, the diff sets it.
  const lane = 'docs';
  const state = {
    base: resolveCommit(root, 'main'),
    phase: 'brief',
    lane: { predicted: lane, computed: null, labeled: null, raised: null, effective: lane, reasons: ['no change yet'] },
    task: { text: task.text, promptSha256: task.promptSha256 },
    approvals: [],
    decisions: [],
    checks: [],
    acceptance: [],
    reviews: [],
    meter: { reliable: false, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: project.budgets[lane].ceilingUsd, prSpendUsd: 0, raisesUsd: [] },
    canaries: {},
    outsideText: [],
  };
  if (redMain !== null) {
    state.phase = 'red-main';
    state.pendingCard = { id: 'red-main', replies: ['main red ok <reason>', 'stop'] };
  }
  writeState(root, branch, state);
  withLock(root, () => rmSync(join(workDir(root), 'pending-task.json'), { force: true }));
  return { branch, state };
}

// The task the prompt hook captured, or null.
export function pendingTask(root) {
  try {
    const value = JSON.parse(readFileSync(join(workDir(root), 'pending-task.json'), 'utf8'));
    return assertValid(loadSchema('pending-task'), value, 'pending-task.json');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
