// `lab resume` and `lab status` (PROTOCOL.md section 4, "No CI waits in a big context").
// The PR body is the durable record: nothing under .lab/work/ has to survive a lost
// container. Resume rebuilds the state from the PR, reads what CI did, and says where the
// change stands.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { briefPath } from './brief.mjs';
import { notesPath, readNotes } from './flow.mjs';
import { currentBranch, resolveCommit } from './git.mjs';
import { readRecord } from './receipt.mjs';
import { loadSchema, readState, writeState } from './state.mjs';

const FAILED = new Set(['failure', 'timed_out', 'startup_failure', 'cancelled', 'action_required']);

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

// Rebuilds the state of a change from its PR, for a session that has none (a new cloud
// container, another laptop folder). Returns the state, or throws when the PR was not
// made by the lab.
function stateFromPr({ root, branch, pr, project }) {
  const parts = splitBody(pr.body);
  if (parts === null) throw new Error(`PR #${pr.number} was not made by the lab: use \`/lab-review pr ${pr.number}\` for it`);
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
    base: resolveCommit(root, 'main'),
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

// Resumes a change.
//   number    the PR number Connor gave, or undefined for the current branch's PR
//   api       {getPrByNumber(n), findPr(branch), mainRuns(sha)}; a PR is
//             {number, url, headRef, headSha, body, merged, state}
//   checkout  (branch) => void: fetches and switches to the PR's branch
// Returns {lines, phase?}: what to print and, when it changed, the new phase.
export function resumeChange({ root, number, api, project, checkout }) {
  let pr;
  if (number !== undefined) {
    pr = api.getPrByNumber(number);
    if (pr === null) throw new Error(`there is no PR #${number}`);
    if (currentBranch(root) !== pr.headRef) checkout(pr.headRef);
  } else {
    const branch = currentBranch(root);
    if (branch === null) throw new Error('HEAD is detached: give the PR number, `/lab-resume <number>`');
    pr = api.findPr(branch);
    if (pr === null) {
      if (readState(root, branch) !== null) return { lines: ['This change has no PR yet. Run `npm run lab -- next`.'] };
      throw new Error(`the branch ${branch} has no open PR and no change in progress`);
    }
  }
  const branch = pr.headRef;
  let state = readState(root, branch);
  const rebuilt = state === null;
  if (rebuilt) state = stateFromPr({ root, branch, pr, project });

  const lines = [`PR #${pr.number} on \`${branch}\`, lane ${state.lane.effective}${rebuilt ? ' (state rebuilt from the PR)' : ''}.`];
  const handoff = latestHandoff(readNotes(root, branch));
  if (handoff !== null) lines.push(`Handoff: ${handoff.slice(0, 300)}`);

  if (pr.merged) return { lines: [...lines, `SHIPPED ${pr.url}`], phase: 'shipped' };
  if (pr.state === 'closed') return { lines: [...lines, `NEEDS CONNOR: PR #${pr.number} was closed without merging.`] };
  if (state.phase !== 'ci') return { lines: [...lines, 'The change is not at the CI step. Run `npm run lab -- next`.'] };
  if (resolveCommit(root, 'HEAD') !== pr.headSha) {
    return { lines: [...lines, 'This folder is not at the PR head. Run `git pull` on this branch, then `npm run lab -- resume` again.'] };
  }
  const ci = ciStatus(api.mainRuns(pr.headSha));
  if (ci.status === 'pending') return { lines: [...lines, 'CI is still running. Type `/lab-resume` again when it has finished.'] };
  if (ci.status === 'red') {
    return {
      lines: [...lines, `CI failed: ${ci.failed.join(', ')}.`, 'Read the failing run with `gh run view <id> --log-failed`, fix the cause, commit, then run `npm run lab -- check`.'],
      phase: 'check',
    };
  }
  return { lines: [...lines, 'CI is green and the PR is open.', `SHIPPED ${pr.url}`, 'It merges by itself if auto-merge is on; otherwise it is ready for Connor to merge.'] };
}

// `lab status`: where the current change stands. No GitHub calls.
export function statusLines({ branch, state, notes }) {
  if (state === null) return [`No change is in progress on \`${branch ?? 'a detached HEAD'}\`.`];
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
  return lines;
}
