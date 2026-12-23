// `lab next` (PROTOCOL.md section 4): the state machine. It prints one next step, in at
// most 15 lines, until SHIPPED or NEEDS CONNOR. The script owns the state: each step is
// re-derived from what is on disk, so a skipped step is simply the step printed again.

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { applyBrief, briefPath, checkBrief, ensureBrief, readBriefFile } from './brief.mjs';
import { applyDecisions, describe, loadFindings, standing } from './findings.mjs';
import { resolveCommit, status, treeOf } from './git.mjs';
import { doorDecision, ruleFor } from './merge-rule.mjs';
import { overCeiling } from './meter.mjs';
import { OUTSIDE_TASK } from './outside.mjs';
import { lastReview } from './review.mjs';
import { hasRoundLeft, noRoundLeft, SEATS, seatsFor, unreviewedDelta } from './review-step.mjs';
import { nextTaskLine } from './start.mjs';
import { branchDir, updateState } from './state.mjs';

export const MAX_LINES = 15;
// The phases, in order. A phase names the step the change is waiting at.
export const PHASES = ['red-main', 'brief', 'door', 'build', 'check', 'review', 'findings', 'receipt', 'pr', 'ci', 'shipped'];

const hasApproval = (state, kind) => state.approvals.some((approval) => approval.kind === kind);
const card = (reason, lines) => ({ lines: [`NEEDS CONNOR: ${reason}`, ...lines], stop: true });

export const notesPath = (root, branch) => join(branchDir(root, branch), 'notes.md');

// Appends a note. A handoff note names the head it was written at, so the script can
// tell whether one exists for the current head.
export function addNote(root, branch, text, { handoff = false, now = new Date() } = {}) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  if (clean === '') throw new Error('the note is empty');
  const head = handoff ? ` [handoff ${resolveCommit(root, 'HEAD')}]` : '';
  const path = notesPath(root, branch);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `- ${now.toISOString()}${head} ${clean}\n`);
}

export function readNotes(root, branch) {
  try {
    return readFileSync(notesPath(root, branch), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

// True when a handoff note exists for the current head: a card that ends the session is
// shown only then (section 8, "Handoffs").
export function hasHandoff(root, branch) {
  return readNotes(root, branch).includes(`[handoff ${resolveCommit(root, 'HEAD')}]`);
}

// Runs `lab brief --check`: reads the brief and, when it is complete, moves the change on.
// Returns {ok, problems, state}.
export function runBriefCheck({ root, branch, state, lanes, project }) {
  const text = readBriefFile(root, branch);
  if (text === null) return { ok: false, problems: ['there is no brief yet: run `npm run lab -- brief`'], state };
  const brief = checkBrief(text, { task: state.task.text, lanes, project, notAFix: hasApproval(state, 'not a fix') });
  if (brief.problems.length > 0) return { ok: false, problems: brief.problems, state };
  const next = updateState(root, branch, (s) => (s.phase === 'brief' ? applyBrief(s, brief, project) : s));
  return { ok: true, problems: [], state: next, brief };
}

// Why a tree has not passed its checks, as a sentence, or null when it has.
export function uncheckedTree(state, tree) {
  const onTree = state.checks.filter((c) => c.tree === tree && !c.name.startsWith('red:'));
  const failed = onTree.filter((c) => c.exit !== 0 && !c.flaky).map((c) => c.name);
  if (onTree.length === 0) return 'No check has run on this tree yet.';
  return failed.length > 0 ? `These checks fail on this tree: ${failed.join(', ')}.` : null;
}

// The next step for a change: {lines, stop}. `stop` is true when the lead must stop and
// wait (a card for Connor, or the end).
export function nextStep({ root, branch, state, lanes, project }) {
  const run = (command) => `\`npm run lab -- ${command}\``;
  // A budget that is used up stops every step but the wait for a PR that is out already.
  if (overCeiling(state.budget) && !['ci', 'shipped', 'guest'].includes(state.phase)) {
    const { ceilingUsd, prSpendUsd, raisesUsd } = state.budget;
    // A card that waits already stays: a raise is recorded in a pause whatever the card offers.
    updateState(root, branch, (s) => {
      s.pendingCard ??= { id: 'guard-G13', replies: ['budget +<N>', 'stop'] };
    });
    return card('the budget of this change is used up.', [
      `Spent: $${prSpendUsd.toFixed(2)} of $${raisesUsd.reduce((a, b) => a + b, ceilingUsd).toFixed(2)}, an estimate at list prices. The change is at step ${state.phase}.`,
      `Save a handoff note (${run('note --handoff "<done; in progress; what failed and why; next step>"')}), then tell him what is done and what is left.`,
      'Recommendation: enough for what is left, if it is worth that.',
      'Reply with one of these, as your whole message: `budget +<N>`, `stop`',
    ]);
  }
  // A step's own question is the one that waits: another card may have taken its place.
  const ask = (id, replies) => updateState(root, branch, (s) => {
    s.pendingCard = { id, replies };
  });
  // A tree that has not passed its checks goes back to them, whatever step the change is at.
  const checkFirst = (unchecked) => ({
    lines: [
      `Step 5, check (lane ${state.lane.effective}). ${unchecked}`,
      'If a check fails, fix the cause, not the check: do not skip, delete or weaken a test.',
      `Commit your work, then run ${run('check')}. After the same check fails twice, stop and tell Connor.`,
    ],
    stop: false,
  });
  if (state.pendingCard?.id === 'diff-guard') {
    return card('the change has diff-guard items only he can allow.', [
      `Show him each item ${run('check')} listed under diff-guard or ratchet, with its file and line.`,
      'Recommendation: remove the item (un-skip the test, drop the suppression) unless he asked for it.',
      'Reply with one of these, as your whole message: `diff-guard ok <rule>[,<rule>] <reason>`, `stop`',
    ]);
  }
  switch (state.phase) {
    case 'red-main': {
      if (hasApproval(state, 'main red ok')) {
        const next = updateState(root, branch, (s) => {
          s.phase = 'brief';
        });
        return nextStep({ root, branch, state: next, lanes, project });
      }
      ask('red-main', ['main red ok <reason>', 'stop']);
      return card('main is red.', [
        'While main is red, only a revert or a fix for main goes ahead.',
        'Recommendation: `stop`, unless this task is that fix.',
        'Reply with one of these, as your whole message: `main red ok <reason>`, `stop`',
      ]);
    }
    case 'brief': {
      ensureBrief(root, branch, state);
      const shown = briefPath(root, branch).slice(root.length + 1).replace(/\\/g, '/');
      const text = readBriefFile(root, branch);
      const { problems } = checkBrief(text, { task: state.task.text, lanes, project, notAFix: hasApproval(state, 'not a fix') });
      const lines = [
        `Step 2, brief. Fill in ${shown}. The script made it: keep its headings.`,
        "Leave Connor's words as they are. Replace each TODO.",
        'Each acceptance check: `- <what>: `<command that fails today>` (evidence: test)`.',
        `Then run ${run('brief --check')}.`,
      ];
      if (problems.length > 0) lines.push('Still open:', ...problems.slice(0, 8).map((p) => `- ${p}`));
      return { lines, stop: false };
    }
    case 'door': {
      if (hasApproval(state, 'go') && state.pendingCard === undefined) {
        // The brief can still change while the change is built, so what he saw is kept now.
        const { doorPaths } = checkBrief(readBriefFile(root, branch) ?? '', { task: state.task.text, lanes, project, notAFix: true });
        const next = updateState(root, branch, (s) => {
          s.phase = 'build';
          s.decisions.push(...doorPaths.map(doorDecision));
        });
        return nextStep({ root, branch, state: next, lanes, project });
      }
      ask('one-way-door', ['go', 'stop']);
      return card('this change goes through a one-way door.', [
        'Show Connor the Approach and Rollback sections of the brief, word for word.',
        'Recommendation: `go` if the rollback is one he can run himself.',
        'Reply with one of these, as your whole message: `go`, `stop`',
      ]);
    }
    case 'build': {
      const dirty = status(root).length > 0;
      const changed = treeOf(root, 'HEAD') !== treeOf(root, state.base);
      const lines = [`Step 4, build (lane ${state.lane.effective}). Make the smallest change that passes the acceptance checks.`];
      if (!changed && !dirty) lines.push('Write the failing test first, then the change. Commit on this branch.');
      else if (dirty) lines.push('Commit your work on this branch: the checks run on a committed tree.');
      lines.push(`Keep notes: ${run('note "<what you tried, what failed, why>"')}.`, `When the change is committed, run ${run('check')}.`);
      return { lines, stop: false };
    }
    case 'check':
      return {
        lines: [
          `Step 5, check (lane ${state.lane.effective}). A check failed on the last tree it ran on.`,
          'Fix the cause, not the check: do not skip, delete or weaken a test.',
          `Commit, then run ${run('check')} again. After the same check fails twice, stop and tell Connor.`,
        ],
        stop: false,
      };
    case 'review': {
      const headTree = treeOf(root, 'HEAD');
      // A seat reads a tree only once its checks have passed (`review-brief` refuses too).
      const isOutside = state.task.text === OUTSIDE_TASK;
      const unchecked = isOutside ? null : uncheckedTree(state, headTree);
      if (unchecked !== null) return checkFirst(unchecked);
      const seats = seatsFor(root, branch, state);
      const done = state.reviews.filter((r) => r.reviewedTree === headTree && r.verdict !== 'INCOMPLETE');
      if (done.length >= seats) {
        const found = done.some((r) => r.verdict === 'FINDINGS');
        const next = updateState(root, branch, (s) => {
          s.phase = found ? 'findings' : 'receipt';
        });
        return nextStep({ root, branch, state: next, lanes, project });
      }
      if (!state.reviews.some((r) => r.reviewedTree === headTree)) {
        // A small change after a review that found nothing needs no other one. What was changed
        // because of findings gets one, as long as a round is left.
        const goesOn = !hasRoundLeft(state) || (!isOutside && !lastReview(state.reviews).found);
        if (goesOn && unreviewedDelta({ root, state, tree: headTree, required: seats }) !== undefined) {
          const next = updateState(root, branch, (s) => {
            s.phase = 'receipt';
          });
          return nextStep({ root, branch, state: next, lanes, project });
        }
        if (!hasRoundLeft(state)) return { lines: noRoundLeft({ root, branch, state, seats }), stop: true };
      }
      const incomplete = state.reviews.some((r) => r.reviewedTree === headTree && r.verdict === 'INCOMPLETE');
      return {
        lines: [
          `Step 6, review (lane ${state.lane.effective}): ${done.length} of ${seats} seats have reviewed this tree.`,
          ...(incomplete ? ['A seat ended without a report that could be captured. It runs again.'] : []),
          `Run ${run('review-brief')} and do exactly what it prints.`,
          'Do not tell a reviewer anything else, and do not read or edit its brief.',
        ],
        stop: false,
      };
    }
    case 'findings': {
      applyDecisions(root, branch, state.approvals);
      const findings = loadFindings(root, branch).map((entry) => entry.finding);
      const { toConfirm, toRetry, toFix, forConnor } = standing(findings);
      if (toConfirm.length > 0) {
        return {
          lines: [
            `Step 7, findings: ${toConfirm.length} to reproduce.`,
            ...toConfirm.slice(0, 5).map((f) => `- ${describe(f)}`),
            `For each, run ${run('findings confirm <id>')}. It runs the finding's own repro on the reviewed tree.`,
            'Reproduce before you change any code. Do not argue a finding closed.',
          ],
          stop: false,
        };
      }
      if (toRetry.length > 0) {
        return {
          lines: [
            `Step 7, findings: ${toRetry.length} whose own repro gave no answer.`,
            ...toRetry.slice(0, 5).map((f) => `- ${describe(f)}`),
            'For each, write a test of your own that fails because of the defect, as `lab-repro/<id>-lead.test.ts`.',
            'It runs from that folder with the lab\'s own Vitest settings: import the code by its path from there, such as `../src/cart`.',
            `Then run ${run('findings confirm <id> --repro "npx vitest run lab-repro/<id>-lead.test.ts"')}.`,
            'Git ignores that folder. Change no other code yet. Without an answer from your test either, Connor is asked.',
          ],
          stop: false,
        };
      }
      if (toFix.length > 0) {
        return {
          lines: [
            `Step 7, findings: ${toFix.length} confirmed, to fix.`,
            ...toFix.slice(0, 5).map((f) => `- ${describe(f)}`),
            `Fix each, commit, then run ${run('findings check <id>')}: the same repro must now pass.`,
            'Leave the repro as it is. A changed repro closes nothing.',
          ],
          stop: false,
        };
      }
      if (forConnor.length > 0) {
        const next = updateState(root, branch, (s) => {
          s.pendingCard = { id: 'findings', replies: ['accept <id> <reason>', 'refute <id> <reason>', 'defer <id> <issue>', 'stop'] };
        });
        return card(`${forConnor.length} finding${forConnor.length > 1 ? 's' : ''} could not be reproduced either way.`, [
          ...forConnor.slice(0, 5).map((f) => `- ${describe(f)}`),
          'Show him each finding in full, with what the repro did.',
          'Recommendation: `defer <id> <issue>` for a real risk that needs more work, `refute <id> <reason>` only with a reason he can check.',
          `Reply with one of these, as your whole message: ${next.pendingCard.replies.map((r) => `\`${r}\``).join(', ')}`,
        ]);
      }
      // Everything is settled. A fix changed the code, so fresh seats review the new head.
      const headTree = treeOf(root, 'HEAD');
      const onHead = state.reviews.filter((r) => r.reviewedTree === headTree && r.verdict !== 'INCOMPLETE').length;
      const next = updateState(root, branch, (s) => {
        s.phase = onHead >= seatsFor(root, branch, s) ? 'receipt' : 'review';
      });
      return nextStep({ root, branch, state: next, lanes, project });
    }
    case 'receipt': {
      // An outside review ends with a review record on the PR, not with a receipt.
      if (state.task.text === OUTSIDE_TASK) {
        return { lines: ['The review is done.', `Run ${run('pr --review-record')}. It posts the result on the PR.`], stop: false };
      }
      // A commit after the checks or the review: `lab pr` would refuse it.
      const headTree = treeOf(root, 'HEAD');
      const unchecked = uncheckedTree(state, headTree);
      if (unchecked !== null) return checkFirst(unchecked);
      const required = project.reviews === 'on' ? seatsFor(root, branch, state) : 0;
      const onHead = state.reviews.filter((r) => r.reviewedTree === headTree && r.verdict !== 'INCOMPLETE').length;
      if (onHead < required && unreviewedDelta({ root, state, tree: headTree, required }) === undefined) {
        const next = updateState(root, branch, (s) => {
          s.phase = 'review';
        });
        return nextStep({ root, branch, state: next, lanes, project });
      }
      // The change merges by itself from here on. One he was never asked about waits for a word.
      const merge = ruleFor({ root, state, project });
      if (!merge.auto) {
        ask('merge', [merge.reply, 'stop']);
        return card(`this change is ready, and waits for his OK to merge: ${merge.why}.`, [
          'Tell him in a few sentences what it does, what could go wrong, and how he can try it here.',
          `Recommendation: \`${merge.reply}\`, once he has tried it. It then merges by itself when its checks on GitHub are green.`,
          `Reply with one of these, as your whole message: \`${merge.reply}\`, \`stop\``,
        ]);
      }
      // Whatever a card asked before has settled itself, or the change would not be here.
      if (state.pendingCard !== undefined) {
        updateState(root, branch, (s) => {
          delete s.pendingCard;
        });
      }
      return {
        lines: [
          `Step 8, receipt (lane ${state.lane.effective}). The checks${SEATS[state.lane.effective] > 0 && project.reviews === 'on' ? ' and reviews' : ''} are done.`,
          `1. Save a handoff note: ${run('note --handoff "<done; in progress; what failed and why; next step>"')}.`,
          `2. Run ${run('pr')}. It opens the PR with its receipt and sets it to merge by itself once its checks are green.`,
          'Do not merge, and do not edit the PR yourself.',
        ],
        stop: false,
      };
    }
    case 'ci':
      if (!ruleFor({ root, state, project }).auto) {
        return { lines: ['The PR is out, and GitHub merges it by itself once its checks are green, but it may not merge yet.', `Run ${run('resume')} now: it holds the PR, and says why.`], stop: false };
      }
      return {
        lines: ['The PR is ready and CI is running.', 'Type `/clear`. When CI finishes, type `/lab-resume`.'],
        stop: true,
      };
    case 'guest':
      return {
        lines: [
          'This is a guest branch: another lab\'s model builds here, in its own tool, from the brief.',
          `When it is done, Connor runs ${run('guest pr')} in PowerShell, or a Claude lead adopts it with ${run('adopt <this branch>')}.`,
        ],
        stop: true,
      };
    case 'shipped':
      return { lines: ['This change is merged.', nextTaskLine(null), 'SHIPPED'], stop: true };
    default:
      return { lines: [`NEEDS CONNOR: the state names a step this kit does not know ("${state.phase}").`], stop: true };
  }
}

// Keeps a step to the line limit.
export function clip(lines) {
  if (lines.length <= MAX_LINES) return lines;
  return [...lines.slice(0, MAX_LINES - 1), `(and ${lines.length - MAX_LINES + 1} more lines)`];
}

// Keeps the lines of a check run to it: what failed comes first, and the checks that passed
// share one line.
export function clipChecks(lines) {
  if (lines.length <= MAX_LINES) return lines;
  const [first, ...rest] = lines;
  const checks = []; // each with the lines that belong to it
  for (const line of rest) {
    if (line.startsWith('- ') || checks.length === 0) checks.push([line]);
    else checks.at(-1).push(line);
  }
  const isFailed = ([line]) => /: (FAIL|UNMAPPED|NOT VERIFIED|INCONCLUSIVE)\b/.test(line);
  const isPlain = ([line, ...more]) => more.length === 0 && /^- [^:(]+: pass( \(.*\))?$/.test(line);
  const others = checks.filter((check) => !isFailed(check) && !isPlain(check));
  return clip([first, ...checks.filter(isFailed).flat(), `- ${checks.filter(isPlain).length} checks: pass`, ...others.flat()]);
}
