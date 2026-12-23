// `lab resume` and `lab status` (PROTOCOL.md section 4, "No CI waits in a big context").
// The PR body is the durable record: nothing under .lab/work/ has to survive a lost
// container. Resume rebuilds the state from the PR, reads what CI did, and says where the
// change stands.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { briefPath } from './brief.mjs';
import { notesPath, readNotes } from './flow.mjs';
import { currentBranch, git, resolveCommit, tryGit } from './git.mjs';
import { LAB_CHECKS, refusal } from './github.mjs';
import { laneRank } from './lanes.mjs';
import { ruleFor } from './merge-rule.mjs';
import { NOT_RECORDED, whyUnreliable } from './meter.mjs';
import { readRecord } from './receipt.mjs';
import { redChecks } from './redbase.mjs';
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

// The run that speaks for each workflow at a commit: its newest, but not one that was skipped
// while another ran. The runs of a draft are skipped, and an edited PR body starts the gate
// again, which cancels its run before. A push and its PR can cancel each other's run as well: a
// cancelled one says nothing where the workflow ran for the other.
function standingRuns(runs) {
  const standing = new Map();
  for (const run of runs) {
    const workflow = `${run.name} ${run.event}`;
    const held = standing.get(workflow);
    if (held === undefined || (held.conclusion === 'skipped' && run.conclusion !== 'skipped')) standing.set(workflow, run);
  }
  const ran = (name) => [...standing.values()].some((run) => run.name === name && !['cancelled', 'skipped'].includes(run.conclusion));
  return [...standing.values()].filter((run) => run.conclusion !== 'cancelled' || !ran(run.name));
}

const didFail = (run) => run.status === 'completed' && FAILED.has(run.conclusion);

// What CI did for a commit: "pending", "green" or "red", with the failed runs' names.
//   runs  the commit's workflow runs, newest first: [{name, event, status, conclusion}]
export function ciStatus(runs) {
  const standing = standingRuns(runs);
  if (standing.length === 0) return { status: 'pending', failed: [] };
  const failed = standing.filter(didFail).map((run) => run.name);
  if (failed.length > 0) return { status: 'red', failed };
  return { status: standing.every((run) => run.status === 'completed') ? 'green' : 'pending', failed: [] };
}

// Merges a change whose checks are green, for a PR that GitHub does not merge by itself: its
// auto-merge was refused, or main requires no checks. The lab's own two must have passed at
// this head; a skipped run, as a draft has, is not a pass. Returns null when the PR is
// merged, else why not.
export function finishMerge({ pr, runs, api }) {
  const standing = standingRuns(runs);
  const missing = LAB_CHECKS.filter((name) => !standing.some((run) => run.name === name && run.conclusion === 'success'));
  if (missing.length > 0) return `${missing.join(' and ')} did not pass at this commit`;
  const why = refusal(() => api.merge(pr.number, pr.headSha));
  // GitHub's own auto-merge may have been quicker.
  return why === null || api.getPrByNumber(pr.number)?.merged ? null : why;
}

// The latest handoff note of the change, or null.
export function latestHandoff(notes) {
  const lines = notes.split('\n').filter((line) => /\[handoff [0-9a-f]{40}\]/.test(line));
  return lines.length > 0 ? lines.at(-1).replace(/^- /, '') : null;
}

const notByTheLab = (pr) => new Error(`PR #${pr.number} was not made by the lab: use \`/lab-review pr ${pr.number}\` for it`);

// The receipt in a PR's body, or null.
function receiptOf(pr) {
  const record = readRecord('receipt', pr.body, loadSchema('receipt'));
  return record.status === 'ok' && record.value.kind === 'change' ? record.value : null;
}

// Rebuilds the state of a change from its PR, for a session that has none (a new cloud
// container, another laptop folder). Returns the state, or throws when the PR was not
// made by the lab.
function stateFromPr({ root, branch, pr, project }) {
  const parts = splitBody(pr.body);
  if (parts === null) throw notByTheLab(pr);
  const task = /<owner-words>\n([\s\S]*?)\n<\/owner-words>/.exec(parts.brief);
  if (!task) throw new Error(`PR #${pr.number} has no task in its brief`);
  const receipt = receiptOf(pr);
  for (const [path, text] of [[briefPath(root, branch), parts.brief], [notesPath(root, branch), parts.notes]]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const lane = receipt?.lane ?? 'docs';
  // What was spent before this session is as sure as the PR says it is.
  const usage = receipt?.usage ?? { reliable: false, why: 'the PR does not say what was spent before this session' };
  const state = {
    base: leftMainAt(root),
    phase: receipt === null ? 'brief' : 'ci',
    lane: { predicted: lane, computed: receipt === null ? null : lane, labeled: null, raised: null, effective: lane, reasons: ['rebuilt from the PR'] },
    // The hash of what Connor typed is not in the PR; the receipt's approvals keep theirs.
    task: { text: task[1], promptSha256: '0'.repeat(64) },
    approvals: receipt?.approvals ?? [],
    decisions: receipt?.decisions ?? [],
    checks: receipt === null ? [] : [...receipt.checks, ...redChecks(receipt.redTests)],
    acceptance: receipt?.acceptance ?? [],
    reviews: receipt?.reviews ?? [],
    meter: { reliable: false, ...(usage.reliable ? {} : { why: usage.why ?? NOT_RECORDED }), contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: project.budgets[lane].ceilingUsd, prSpendUsd: usage.pr ?? 0, raisesUsd: [] },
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
//   api       {getPrByNumber(n), findPr(branch), lastPr(branch), mainRuns(sha),
//             rerunFailed(id), markReady(n), markDraft(n), merge(n, headSha)}; a PR is
//             {number, url, headRef, headSha, body, draft, conflicts, merged, state}
//   checkout  (branch) => fetches and switches to the PR's branch; false when that branch
//             holds another kit than the one that runs now
//   fetchMain () => void: updates origin/main from GitHub
//   waiting   the title of a new task that waits for this change, or null
//   rerun     true to start the failed jobs of its CI again, instead of going on with a fix
// Returns {branch, lines, merged, phase?, base?}: what to print, whether the PR is merged and,
// when they changed, the new phase of the change on that branch and what it is compared with.
// {branch, otherKit: true} says that the kit on that branch has to do it.
export function resumeChange({ root, number, api, project, checkout, fetchMain = () => {}, waiting = null, rerun = false }) {
  let pr;
  if (number !== undefined) {
    pr = api.getPrByNumber(number);
    if (pr === null) throw new Error(`there is no PR #${number}`);
    // Nothing is left to do on a merged PR, and GitHub has deleted its branch. A PR the lab
    // did not make is refused before anything moves.
    if (!pr.merged && currentBranch(root) !== pr.headRef) {
      if (readState(root, pr.headRef) === null && splitBody(pr.body) === null) throw notByTheLab(pr);
      if (checkout(pr.headRef) === false) return { branch: pr.headRef, otherKit: true };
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
  return { branch, merged, ...resumePr({ root, branch, pr, api, project, fetchMain, waiting, rerun }) };
}

// Why an open PR may not merge as it is, {why, next, phase}, or null. Its receipt speaks for one
// commit and one lane, and Connor may have typed something since.
function reasonToHold({ root, pr, state, project }) {
  const receipt = receiptOf(pr);
  const checkAgain = { next: 'Run `npm run lab -- check`, then do what `npm run lab -- next` says.', phase: 'check' };
  const ahead = Number(git(['rev-list', '--count', `${pr.headSha}..HEAD`], { cwd: root }));
  if (ahead > 0) return { why: `${ahead} commit${ahead > 1 ? 's' : ''} here ${ahead > 1 ? 'are' : 'is'} not in it`, ...checkAgain };
  if (receipt?.head !== pr.headSha) return { why: 'it has no receipt for its last commit: something was pushed without `lab pr`', ...checkAgain };
  if (laneRank(state.lane.effective) > laneRank(receipt.lane)) return { why: `it is a ${state.lane.effective} change now, and was checked and reviewed as a ${receipt.lane} one`, ...checkAgain };
  const rule = ruleFor({ root, state, project });
  return rule.auto ? null : { why: `it waits for Connor's word: ${rule.why}`, next: 'Run `npm run lab -- next`: it asks him.', phase: 'receipt' };
}

function resumePr({ root, branch, pr, api, project, fetchMain, waiting, rerun }) {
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
  // The first look at a red PR has sent the change back to its checks: a rerun comes after it.
  if (state.phase !== 'ci' && !(rerun && state.phase === 'check')) return { lines: [...lines, 'The change is not at the CI step. Run `npm run lab -- next`.'] };
  // A pull does not help a folder that is ahead of the PR.
  if (tryGit(['merge-base', '--is-ancestor', pr.headSha, 'HEAD'], { cwd: root }) === null) {
    return { lines: [...lines, 'This folder is not at the PR head. Run `git pull` on this branch, then `npm run lab -- resume` again.'] };
  }
  const hold = reasonToHold({ root, pr, state, project });
  if (hold !== null) {
    // GitHub merges a PR as soon as its checks are green, and leaves a draft alone. `lab pr`
    // takes it out of draft again.
    const refused = pr.draft ? null : refusal(() => api.markDraft(pr.number));
    return {
      lines: [
        ...lines,
        `The PR may not merge yet: ${hold.why}.`,
        refused === null
          ? 'It is a draft now, so GitHub does not merge it.'
          : `GitHub does not make it a draft (${refused}), so it may still merge by itself. Tell Connor: "Disable auto-merge" on ${pr.url} stops that.`,
        hold.next,
      ],
      phase: hold.phase,
    };
  }
  const again = 'Type `/lab-resume` again when its checks have finished.';
  // The list of a branch's PRs does not say whether one conflicts with main.
  const { conflicts, draft } = api.getPrByNumber(pr.number) ?? pr;
  if (conflicts) {
    fetchMain();
    return {
      lines: [
        ...lines,
        'The PR conflicts with main, so GitHub starts no checks for it.',
        'Run `git merge origin/main`, keep what both sides meant, and commit. Then run `npm run lab -- check`.',
      ],
      phase: 'check',
      base: resolveCommit(root, 'origin/main'),
    };
  }
  if (draft) {
    const notReady = refusal(() => api.markReady(pr.number));
    return { lines: [...lines, notReady === null ? `The PR was still a draft. It is ready now, and its checks are starting. ${again}` : `NEEDS CONNOR: GitHub does not take the PR out of draft (${notReady}). He opens ${pr.url} and clicks "Ready for review".`] };
  }
  const runs = api.mainRuns(pr.headSha);
  const ci = ciStatus(runs);
  if (ci.status === 'pending') return { lines: [...lines, `CI is still running, so the PR is not merged yet. ${again}`], phase: 'ci' };
  // Every other check can be done before the lab's own have started.
  const late = ci.status === 'green' ? LAB_CHECKS.filter((name) => !runs.some((one) => one.name === name && one.conclusion !== 'skipped')) : [];
  if (late.length > 0) return { lines: [...lines, `The PR is not merged yet: ${late.join(' and ')} ${late.length > 1 ? 'have' : 'has'} not started at this commit. ${again}`], phase: 'ci' };
  if (ci.status === 'red') {
    const failed = standingRuns(runs).filter(didFail);
    const isSecond = failed.some((one) => one.attempt > 1);
    if (rerun && !isSecond) {
      const refused = refusal(() => failed.forEach((one) => api.rerunFailed(one.id)));
      if (refused !== null) return { lines: [...lines, `NEEDS CONNOR: CI failed, and GitHub does not start its failed jobs again (${refused}).`, `The PR: ${pr.url}`] };
      return { lines: [...lines, `The failed jobs are starting again, this once: ${ci.failed.join(', ')}. ${again}`], phase: 'ci' };
    }
    const red = [
      ...lines,
      `CI failed: ${ci.failed.join(', ')}.${isSecond ? ' Its failed jobs were started again once already.' : ''}`,
      'Read why: `gh run view <id> --log-failed`. Then fix the cause, commit, and run `npm run lab -- check`.',
      ...(isSecond ? [] : ['Only when the change cannot have caused it (a lost connection, a machine that stopped, a test that is known to fail by chance): `npm run lab -- resume --rerun` starts the failed jobs again, once.']),
    ];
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
  const why = finishMerge({ pr, runs, api });
  if (why === null) return { merged: true, lines: [`PR #${pr.number} on \`${branch}\` is merged.`, nextTaskLine(waiting), `SHIPPED ${pr.url}`], phase: 'shipped' };
  return { lines: [...lines, `NEEDS CONNOR: CI is green, and GitHub does not merge the PR (${why}).`, `The PR: ${pr.url}`] };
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
    `Spend: PR $${budget.prSpendUsd.toFixed(2)} of a $${ceiling.toFixed(2)} ceiling${meter.reliable ? '' : ` (the meter is not reliable, compare with /usage: ${whyUnreliable(meter)})`}.`,
    `Checks recorded: ${state.checks.length}. Review seats: ${state.reviews.length}. Replies from Connor: ${state.approvals.length}.`,
  ];
  if (state.pendingCard) lines.push(`Waiting for Connor: ${state.pendingCard.replies.map((r) => `\`${r}\``).join(', ')}`);
  const handoff = latestHandoff(notes);
  if (handoff !== null) lines.push(`Last handoff: ${handoff.slice(0, 200)}`);
  return [...lines, ...task];
}
