// `lab start` (PROTOCOL.md section 4, step 1): the checks a change must pass before it
// begins, and the branch and state it begins with. Every gate here fails closed: a check
// that cannot be made is a refusal, with the reason and what to do about it.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { currentBranch, git, resolveCommit, status, tryGit } from './git.mjs';
import { digestText } from './receipt.mjs';
import { assertValid } from './schema.mjs';
import { branchDir, loadSchema, readCanaries, readState, withLock, workDir, writeState } from './state.mjs';

// What Opus 5.6, the reviewer's model, needs (Claude Code docs, model configuration). It
// may never go below 2.1.314, the first version where the guard's Bash matcher also covers
// Monitor.
export const MIN_CLAUDE_CODE = '2.1.354';
const REQUIRED_CANARIES = ['SessionStart', 'UserPromptSubmit', 'PreToolUse'];

export function versionAtLeast(version, minimum) {
  const parts = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10));
  const [a, b] = [parts(version), parts(minimum)];
  if (a.length < 3 || a.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

// The Claude Code version a session runs, from its hooks' records, or null. The first hooks
// of a new session fire before Claude Code has written its version anywhere a hook can
// read, and record "unknown". The newest record that knows it stands for the session.
export function sessionVersion(canaries, sessionId) {
  const known = canaries.filter((c) => c.sessionId === sessionId && c.cliVersion !== 'unknown');
  return known.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1)?.cliVersion ?? null;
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
//   deps.fetchMain  () => void: brings origin/main up to date, or throws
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

  // Hooks live: a canary from each of the three hooks, from this session, and a Claude Code
  // that is new enough.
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
    const fired = REQUIRED_CANARIES.filter((event) => canaries.some((c) => c.event === event && c.sessionId === sessionId));
    for (const event of REQUIRED_CANARIES.filter((name) => !fired.includes(name))) {
      add('hooks', `the ${event} hook has not fired in this session`, 'Hooks may be off: close the session, run `npm run lab -- doctor`, start again.');
    }
    if (fired.length > 0) {
      const version = sessionVersion(canaries, sessionId);
      if (version === null) {
        add('version', 'no hook of this session could read the Claude Code version yet', 'Run `npm run lab -- next` once more. If it says this again, Connor starts a new session.');
      } else if (!versionAtLeast(version, MIN_CLAUDE_CODE)) {
        add('version', `Claude Code ${version} is below the kit minimum ${MIN_CLAUDE_CODE}`, 'Connor runs `claude update` and starts a new session. If the update stops at an older version, he sets **Auto-update channel** to latest in `/config` and updates again.');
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

  // A cloud session may push only its own branch, so that branch carries one change.
  const here = currentBranch(root);
  if (env.CLAUDE_CODE_REMOTE === 'true' && here !== null && readState(root, here) !== null) {
    add('cloud branch', `this cloud session's branch, ${here}, already carried a change`, 'Connor starts a new cloud session for the next one.');
  }

  // Fresh main: the change starts from GitHub's main as it is now, so a change that GitHub
  // has just merged is in it. The local main may lag behind, but may hold nothing of its own.
  let origin = null;
  try {
    deps.fetchMain();
    origin = resolveCommit(root, 'origin/main');
  } catch (error) {
    add('fresh main', `GitHub's main could not be read (${firstLine(error)})`, 'Check the connection and `gh auth status`, and that the default branch is main. Then try again.');
  }
  if (origin !== null) {
    const own = tryGit(['rev-list', '--count', 'origin/main..main'], { cwd: root })?.trim() ?? '0';
    if (own !== '0') add('fresh main', `the local main has ${own} commit${own === '1' ? '' : 's'} that GitHub's main does not have`, 'Ask Connor what to do with them: a change starts from GitHub\'s main.');
  }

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

// Whether a branch name was used before: by a branch here, by one on GitHub, or by an earlier
// change whose brief, notes and reviews are still in .lab/work/.
const isTaken = (root, branch) =>
  existsSync(branchDir(root, branch)) || ['heads', 'remotes/origin'].some((where) => tryGit(['rev-parse', '--verify', '--quiet', `refs/${where}/${branch}`], { cwd: root }) !== null);

// Begins the change: makes the branch from GitHub's main (a session's own claude/ branch is
// kept for its first change), writes the first state and takes the captured task. Returns
// {branch, state}.
//   redMain  the failed runs' names when main is red: the change then waits on a card
//            for Connor's `main red ok <reason>` before anything else
export function beginChange({ root, task, project, redMain = null }) {
  let branch = currentBranch(root);
  if (branch !== null && branch.startsWith('claude/') && readState(root, branch) === null) {
    // A branch the session came with, with nothing of its own yet, starts from GitHub's main too.
    tryGit(['merge', '--quiet', '--ff-only', 'origin/main'], { cwd: root });
  } else {
    const slug = slugOf(task.text);
    branch = `lab/${slug}`;
    for (let n = 2; isTaken(root, branch); n += 1) branch = `lab/${slug}-${n}`;
    git(['switch', '--quiet', '--create', branch, '--no-track', 'origin/main'], { cwd: root });
    // The local main follows, where nothing stands in the way: it only moves forward, and
    // git leaves it alone while another checkout of the repository has it open.
    tryGit(['fetch', '--quiet', '.', 'refs/remotes/origin/main:refs/heads/main'], { cwd: root });
  }
  // The lane starts at the bottom and only rises: the brief predicts it, the diff sets it.
  const lane = 'docs';
  const state = {
    base: leftMainAt(root),
    startedAt: new Date().toISOString(),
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
  dropPendingTask(root);
  return { branch, state };
}

export function dropPendingTask(root) {
  withLock(root, () => rmSync(pendingPath(root), { force: true }));
}

// Puts the captured task off until the change on `branch` is merged.
export function keepWaiting(root, branch) {
  const task = pendingTask(root);
  if (task !== null) savePendingTask(root, { ...task, waitsFor: branch });
}

export function savePendingTask(root, task) {
  assertValid(loadSchema('pending-task'), task, 'pending-task.json');
  withLock(root, () => {
    const path = pendingPath(root);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(task, null, 2)}\n`);
    renameSync(`${path}.tmp`, path);
  });
}

// The first line of a task, short enough for a card.
export function titleOf(text, max = 70) {
  const line = text.split('\n')[0].trim();
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

// The commit where the current branch left GitHub's main: what a change is compared with.
export const leftMainAt = (root) => tryGit(['merge-base', 'origin/main', 'HEAD'], { cwd: root })?.trim() ?? resolveCommit(root, 'origin/main');

// How Connor goes on after a merged change. A cloud session carries one change, so there the
// next one needs a new session, and a task that waits has to be typed again in it.
//   waiting  the title of the task that waits, or null
export function nextTaskLine(waiting, env = process.env) {
  const isCloud = env.CLAUDE_CODE_REMOTE === 'true';
  if (waiting === null) return `For the next change, Connor ${isCloud ? 'starts a new cloud session and types `/lab` and what he wants there' : 'types `/clear`, then `/lab` and what he wants'}.`;
  return `A new task is waiting: "${waiting}". Connor ${isCloud ? 'starts a new cloud session and types it again there' : 'types `/clear`, then `/lab` to start it'}.`;
}

const firstLine = (error) => {
  const text = String(error?.stderr ?? '').trim() || String(error?.message ?? error);
  return text.split('\n')[0].trim().slice(0, 160);
};

export const pendingPath = (root) => join(workDir(root), 'pending-task.json');

// The task the prompt hook captured, or null.
export function pendingTask(root) {
  try {
    const value = JSON.parse(readFileSync(pendingPath(root), 'utf8'));
    return assertValid(loadSchema('pending-task'), value, 'pending-task.json');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
