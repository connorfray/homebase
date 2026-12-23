// `lab resume` and `lab status` (PROTOCOL.md section 4, "No CI waits in a big context").
// The PR body is the durable record: nothing under .lab/work/ has to survive a lost
// container. Resume rebuilds the state from the PR, reads what CI did, and says where the
// change stands.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { briefPath } from './brief.mjs';
import { notesPath, readNotes } from './flow.mjs';
import { currentBranch, resolveCommit, tryGit } from './git.mjs';
import { readRecord } from './receipt.mjs';
import { leftMainAt, nextTaskLine } from './start.mjs';
import { loadSchema, readState, writeState } from './state.mjs';

const FAILED = new Set(['failure', 'timed_out', 'startup_failure', 'cancelled', 'action_required']);

// The decision that records an escalation by red CI heads. The seat count reads it.
export const ESCALATION = { question: 'Two red lab-checks heads in a row', choice: 'one more review seat, on the same budget', class: 'escalation', by: 'script' };

// The conclusions that make a head red for escalation: the checks ran and failed.
const RED = new Set(['failure', 'timed_out', 'startup_failure']);

// How many of a branch's latest heads were red in `lab-checks`, counted from the newest.
//   runs  the branch's workflow runs, newest first: [{name, headSha, status, conclusion}]
// A head is red when a completed `lab-checks` run of it failed and none passed: a run
// that failed and then passed on a rerun of the same head is flaky, and does not count.
// A head whose run has not finished is skipped.
export function redHeadsInARow(runs, check = 'lab-checks') {
  const heads = new Map();
  for (const run of runs) {
    if (run.name !== check || run.status !== 'completed') continue;
    const seen = heads.get(run.headSha) ?? { failed: false, passed: false };
    if (run.conclusion === 'success') seen.passed = true;
    else if (RED.has(run.conclusion)) seen.failed = true;
    // A cancelled run says nothing: a newer push cancels the run before it, since the
    // workflow sets cancel-in-progress. Such a head is skipped, not counted as red.
    else continue;
    heads.set(run.headSha, seen);
  }
  let count = 0;
  for (const head of heads.values()) {
    if (!head.failed || head.passed) break;
    count += 1;
  }
  return count;
}

// Splits a PR body, as `lab pr` wrote it, into the brief and the notes.
export function splitBody(body) {
  const text = String(body ?? '').replace(/\r\n/g, '\n');
  const spend = text.indexOf('\n## Spend\n');
  const notes = text.indexOf('\n## Notes\n');
  if (!text.startsWith('# Brief') || spend < 0 || notes < spend) return null;
  const noteLines = text.slice(notes).split('\n').filter((line) => /^- \d{4}-\d\d-\d\dT/.test(line));
  return { brief: `${text.slice(0, spend).trim()}\n`, notes: noteLines.length > 0 ? `${noteLines.join('\n')}\n` : '' };
}

// What CI did for a commit: "pending", "green" or "red", with the failed runs' names.
export function ciStatus(runs) {
  if (runs.length === 0) return { status: 'pending', failed: [] };
  const failed = runs.filter((run) => run.status === 'completed' && FAILED.has(run.conclusion)).map((run) => run.name);
  if (failed.length > 0) return { status: 'red', failed };
  return { status: runs.every((run) => run.status === 'completed') ? 'green' : 'pending', failed: [] };
}

// The latest handoff note of the change, or null.
export function latestHandoff(notes) {
  const lines = notes.split('\n').filter((line) => /\[handoff [0-9a-f]{40}\]/.test(line));
  return lines.length > 0 ? lines.at(-1).replace(/^- /, '') : null;
}

const notByTheLab = (pr) => new Error(`PR #${pr.number} was not made by the lab: use \`/lab-review pr ${pr.number}\` for it`);

// Rebuilds the state of a change from its PR, for a session that has none (a new cloud
// container, another laptop folder). Returns the state, or throws when the PR was not
// made by the lab.
function stateFromPr({ root, branch, pr, project }) {
  const parts = splitBody(pr.body);
  if (parts === null) throw notByTheLab(pr);
  const task = /<owner-words>\n([\s\S]*?)\n<\/owner-words>/.exec(parts.brief);
  if (!task) throw new Error(`PR #${pr.number} has no task in its brief`);
  const record = readRecord('receipt', pr.body, loadSchema('receipt'));
  const receipt = record.status === 'ok' && record.value.kind === 'change' ? record.value : null;
  for (const [path, text] of [[briefPath(root, branch), parts.brief], [notesPath(root, branch), parts.notes]]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const lane = receipt?.lane ?? 'docs';
  const state = {
    base: leftMainAt(root),
    phase: receipt === null ? 'brief' : 'ci',
    lane: { predicted: lane, computed: receipt === null ? null : lane, labeled: null, raised: null, effective: lane, reasons: ['rebuilt from the PR'] },
    // The hash of what Connor typed is not in the PR; the receipt's approvals keep theirs.
    task: { text: task[1], promptSha256: '0'.repeat(64) },
    approvals: receipt?.approvals ?? [],
    decisions: receipt?.decisions ?? [],
    checks: receipt?.checks ?? [],
    acceptance: receipt?.acceptance ?? [],
    reviews: receipt?.reviews ?? [],
    meter: { reliable: false, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: project.budgets[lane].ceilingUsd, prSpendUsd: receipt?.usage.pr ?? 0, raisesUsd: [] },
    canaries: {},
    outsideText: [],
  };
  writeState(root, branch, state);
  return state;
}

// A branch's PR: the open one, else the newest. GitHub merges some PRs by itself and then
// deletes the branch, so an open PR alone would miss a change that is done.
export const prOfChange = (api, branch) => api.findPr(branch) ?? api.lastPr(branch);

// Whether a PR that is no longer open is the PR of the change that is on its branch now, and
// not of an earlier change on a branch of the same name. Only `lab pr` moves a change to the
// CI step; before that, the branch must be at the PR's head, or the PR must have ended after
// this change began.
function isPrOf(root, branch, state, pr) {
  if (['ci', 'shipped'].includes(state?.phase)) return true;
  if (pr.headSha === tryGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: root })?.trim()) return true;
  return state?.startedAt !== undefined && Date.parse(pr.endedAt ?? '') > Date.parse(state.startedAt);
}

// Resumes a change.
//   number    the PR number Connor gave, or undefined for the current branch's PR
//   api       {getPrByNumber(n), findPr(branch), lastPr(branch), mainRuns(sha)}; a PR is
//             {number, url, headRef, headSha, body, merged, state}
//   checkout  (branch) => void: fetches and switches to the PR's branch
//   fetchMain () => void: updates origin/main from GitHub
//   waiting   the title of a new task that waits for this change, or null
// Returns {branch, lines, merged, phase?}: what to print, whether the PR is merged and, when
// it changed, the new phase of the change on that branch.
export function resumeChange({ root, number, api, project, checkout, fetchMain = () => {}, waiting = null }) {
  let pr;
  if (number !== undefined) {
    pr = api.getPrByNumber(number);
    if (pr === null) throw new Error(`there is no PR #${number}`);
    // Nothing is left to do on a merged PR, and GitHub has deleted its branch. A PR the lab
    // did not make is refused before anything moves.
    if (!pr.merged && currentBranch(root) !== pr.headRef) {
      if (readState(root, pr.headRef) === null && splitBody(pr.body) === null) throw notByTheLab(pr);
      checkout(pr.headRef);
    }
  } else {
    const branch = currentBranch(root);
    if (branch === null) throw new Error('HEAD is detached: give the PR number, `/lab-resume <number>`');
    const here = readState(root, branch);
    pr = prOfChange(api, branch);
    if (pr !== null && pr.state !== 'open' && !isPrOf(root, branch, here, pr)) pr = null;
    if (pr === null) {
      if (here !== null) return { branch, merged: false, lines: ['This change has no PR yet. Run `npm run lab -- next`.'] };
      throw new Error(`the branch ${branch} has no open PR and no change in progress`);
    }
  }
  const { headRef: branch, merged } = pr;
  return { branch, merged, ...resumePr({ root, branch, pr, api, project, fetchMain, waiting }) };
}

function resumePr({ root, branch, pr, api, project, fetchMain, waiting }) {
  let state = readState(root, branch);
  if (pr.merged) {
    if (state !== null && !isPrOf(root, branch, state, pr)) {
      return { lines: [`PR #${pr.number} is merged, but it was an earlier change. The one on \`${branch}\` now is at step ${state.phase}: run \`npm run lab -- next\`.`] };
    }
    // Work after the PR's last commit stays on the branch: say so, or it is forgotten.
    const after = Number(tryGit(['rev-list', '--count', `${pr.headSha}..refs/heads/${branch}`], { cwd: root }) ?? 0);
    return {
      lines: [
        `PR #${pr.number} on \`${branch}\` is merged.`,
        ...(after > 0 ? [`${after} commit${after > 1 ? 's' : ''} here came after it and ${after > 1 ? 'are' : 'is'} not in main: tell Connor.`] : []),
        nextTaskLine(waiting),
        `SHIPPED ${pr.url}`,
      ],
      ...(state === null ? {} : { phase: 'shipped' }),
    };
  }
  const rebuilt = state === null;
  if (rebuilt) {
    fetchMain();
    state = stateFromPr({ root, branch, pr, project });
  }

  const lines = [`PR #${pr.number} on \`${branch}\`, lane ${state.lane.effective}${rebuilt ? ' (state rebuilt from the PR)' : ''}.`];
  const handoff = latestHandoff(readNotes(root, branch));
  if (handoff !== null) lines.push(`Handoff: ${handoff.slice(0, 300)}`);

  if (pr.state === 'closed') return { lines: [...lines, `NEEDS CONNOR: PR #${pr.number} was closed without merging.`] };
  if (state.phase !== 'ci') return { lines: [...lines, 'The change is not at the CI step. Run `npm run lab -- next`.'] };
  if (resolveCommit(root, 'HEAD') !== pr.headSha) {
    return { lines: [...lines, 'This folder is not at the PR head. Run `git pull` on this branch, then `npm run lab -- resume` again.'] };
  }
  const ci = ciStatus(api.mainRuns(pr.headSha));
  if (ci.status === 'pending') return { lines: [...lines, 'CI is still running. Type `/lab-resume` again when it has finished.'] };
  if (ci.status === 'red') {
    const red = [...lines, `CI failed: ${ci.failed.join(', ')}.`, 'Read the failing run with `gh run view <id> --log-failed`, fix the cause, commit, then run `npm run lab -- check`.'];
    // Escalation (section 2): two red lab-checks heads in a row add one review seat.
    let heads = 0;
    try {
      heads = redHeadsInARow(api.branchRuns(branch));
    } catch {
      // the history could not be read: no escalation from it
    }
    if (heads >= 2 && !state.decisions.some((decision) => decision.class === ESCALATION.class)) {
      return { lines: [...red, `That is ${heads} red \`lab-checks\` heads in a row: the next head gets one more review seat, on the same budget.`], phase: 'check', decision: ESCALATION };
    }
    return { lines: red, phase: 'check' };
  }
  return { lines: [...lines, 'CI is green and the PR is open.', `SHIPPED ${pr.url}`, 'It merges by itself if auto-merge is on; otherwise it is ready for Connor to merge.'] };
}

// `lab status`: where the current change stands. No GitHub calls.
export function statusLines({ branch, state, notes, waiting = null }) {
  const isOpen = state !== null && state.phase !== 'shipped';
  const task = waiting === null ? [] : [isOpen ? `A new task waits until this change is merged: "${waiting}".` : nextTaskLine(waiting)];
  if (state === null) return [`No change is in progress on \`${branch ?? 'a detached HEAD'}\`.`, ...task];
  const { budget, meter, lane } = state;
  const ceiling = budget.ceilingUsd + budget.raisesUsd.reduce((a, b) => a + b, 0);
  const lines = [
    `Branch \`${branch}\`, lane ${lane.effective}, step ${state.phase}.`,
    `Spend: PR $${budget.prSpendUsd.toFixed(2)} of a $${ceiling.toFixed(2)} ceiling${meter.reliable ? '' : ' (the meter is not reliable: compare with /usage)'}.`,
    `Checks recorded: ${state.checks.length}. Review seats: ${state.reviews.length}. Replies from Connor: ${state.approvals.length}.`,
  ];
  if (state.pendingCard) lines.push(`Waiting for Connor: ${state.pendingCard.replies.map((r) => `\`${r}\``).join(', ')}`);
  const handoff = latestHandoff(notes);
  if (handoff !== null) lines.push(`Last handoff: ${handoff.slice(0, 200)}`);
  return [...lines, ...task];
}
