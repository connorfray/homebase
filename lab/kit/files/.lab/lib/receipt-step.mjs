// `lab receipt` and `lab pr` (PROTOCOL.md section 4, steps 8 to 10): the receipt is built
// by script from the state, the PR body carries it, and GitHub takes over from there.
//
// The receipt is a claim the gate checks, not a verdict. It is refused here, before it is
// written, when the state does not support it.

import { checkBrief, looksLikeFix } from './brief.mjs';
import { redTests } from './redbase.mjs';
import { countFindings, loadFindings, standing } from './findings.mjs';
import { readNotes } from './flow.mjs';
import { changedFiles, resolveCommit, status, treeOf } from './git.mjs';
import { openPr, refusal } from './github.mjs';
import { firstFileMatch } from './glob.mjs';
import { mergeRule } from './merge-rule.mjs';
import { whyUnreliable } from './meter.mjs';
import { upsertRecord } from './receipt.mjs';
import { seatsFor, unreviewedDelta as deltaSince } from './review-step.mjs';
import { assertValid } from './schema.mjs';
import { loadSchema } from './state.mjs';
import { loadTemplate, render } from './templates.mjs';

const usd = (n) => `$${n.toFixed(2)}`;

// Builds the receipt for the current head, or lists why it cannot be written yet.
// Returns {receipt} or {problems}.
export function buildReceipt({ root, branch, state, lanes, project, lock, briefText }) {
  const problems = [];
  if (status(root).length > 0) problems.push('there are uncommitted changes: the receipt names a committed tree');
  const head = resolveCommit(root, 'HEAD');
  const tree = treeOf(root, 'HEAD');
  const files = changedFiles(root, state.base, 'HEAD');

  const checks = state.checks.filter((check) => check.tree === tree);
  if (checks.length === 0) problems.push('no check has passed on this tree: run `npm run lab -- check`');
  const failed = checks.filter((check) => check.exit !== 0 && !check.flaky);
  if (failed.length > 0) problems.push(`checks failed on this tree: ${failed.map((c) => c.name).join(', ')}`);
  if (state.pendingCard !== undefined) problems.push('a card is waiting for Connor');
  // A bug fix needs a test that was seen failing on the old code.
  const notAFix = state.approvals.some((approval) => approval.kind === 'not a fix');
  if (looksLikeFix(state.task.text) && !notAFix && redTests(state.checks).length === 0) {
    problems.push('this is a bug fix and no test was recorded failing first: `npm run lab -- red "npx vitest run <file> -t <name>"` before the fix, or Connor answers `not a fix`');
  }

  const findings = loadFindings(root, branch).map((entry) => entry.finding);
  const open = standing(findings);
  if (Object.values(open).some((list) => list.length > 0)) {
    problems.push('findings are not settled: run `npm run lab -- next`');
  }

  // Seats: each required seat reviewed this tree, or the change since is a small delta.
  const required = project.reviews === 'on' ? seatsFor(root, branch, state) : 0;
  const done = state.reviews.filter((review) => review.verdict !== 'INCOMPLETE');
  const onHead = done.filter((review) => review.reviewedTree === tree).length;
  let unreviewedDelta;
  if (required > 0 && onHead < required) {
    unreviewedDelta = deltaSince({ root, state, tree, required });
    if (unreviewedDelta === undefined) problems.push(`${onHead} of ${required} review seats are on this tree: run \`npm run lab -- next\``);
  }

  const spent = state.budget.prSpendUsd;
  const ceiling = state.budget.ceilingUsd + state.budget.raisesUsd.reduce((a, b) => a + b, 0);
  if (spent >= ceiling) problems.push('the PR is at its spending ceiling: Connor decides with `budget +<N>`');

  // Scope: what changed against what the brief predicted.
  const brief = briefText === null ? null : checkBrief(briefText, { task: state.task.text, lanes, project, notAFix: true });
  const predicted = new Set((brief?.predictedPaths ?? []).map((p) => p.toLowerCase()));
  const ignore = [...lanes.ignoreForSize, ...(project.ignoreForSize ?? [])];
  const counted = files.filter((file) => !firstFileMatch(ignore, file.path)).reduce((sum, file) => sum + file.added + file.deleted, 0);
  const scope = {
    unpredicted: files.map((file) => file.path).filter((path) => !predicted.has(path.toLowerCase())),
    growth: brief && brief.predictedLines > 0 ? Math.round((counted / brief.predictedLines) * 100) / 100 : 0,
  };
  if (problems.length > 0) return { problems };

  const receipt = {
    kind: 'change',
    kitVersion: lock?.kitVersion ?? 'unlocked',
    lane: state.lane.effective,
    head,
    tree,
    reviewMode: project.reviews,
    checks,
    flaky: checks.filter((check) => check.flaky).map((check) => check.name),
    acceptance: state.acceptance,
    scope,
    reviews: state.reviews,
    findings: countFindings(findings),
    redTests: redTests(state.checks),
    approvals: state.approvals,
    decisions: state.decisions,
    hotfix: /^hotfix\b/i.test(state.task.text),
    outsideReview: { status: 'none' },
    usage: {
      tokens: state.meter.tokens ?? {},
      ...(state.meter.costUsdEst !== undefined ? { costUsdEst: state.meter.costUsdEst } : {}),
      byRole: {},
      session: state.meter.costUsdEst ?? 0,
      pr: spent,
      outside: 0,
      reliable: state.meter.reliable,
      ...(state.meter.reliable ? {} : { why: whyUnreliable(state.meter) }),
    },
    notVerified: state.acceptance.filter((a) => a.verdict !== 'VERIFIED').map((a) => a.id),
  };
  if (unreviewedDelta !== undefined) receipt.unreviewedDelta = unreviewedDelta;
  return { receipt: assertValid(loadSchema('receipt'), receipt, 'the receipt'), files };
}

// The PR body: the brief, the spend, the notes and, when there is one, the receipt.
export function prBody({ root, branch, state, briefText, receipt = null }) {
  const body = render(loadTemplate('pr-body'), {
    brief: (briefText ?? '# Brief\n\n(not written yet)').trim(),
    spend: `PR so far: ${usd(state.budget.prSpendUsd)} (estimated list price${state.meter.reliable ? '' : `; the meter was unreliable: ${whyUnreliable(state.meter)}`}).`,
    notes: readNotes(root, branch).trim() || '(none yet)',
    receipt: '',
  }).trimEnd();
  return receipt === null ? `${body}\n` : `${upsertRecord('receipt', body, receipt)}\n`;
}

// The title of the PR: the first line of the task. Skip-CI markers are taken out, since
// the title becomes the squash commit's title.
export function prTitle(state) {
  const first = state.task.text.split('\n')[0].replace(/\[(skip ci|ci skip|no ci|skip actions|actions skip)\]/gi, '').trim().slice(0, 70);
  return first.charAt(0).toUpperCase() + first.slice(1);
}

// `lab pr --draft`: pushes the branch and opens or updates the draft PR.
// `lab pr`: opens the PR with its receipt, or writes the receipt into the PR that is there,
// and turns on GitHub's auto-merge. The script does this, never the lead.
//   api   {findPr(branch), createPr({title, body, head, draft}), updateBody(n, body),
//          markReady(n), enableAutoMerge(n)}
//   push  (branch) => void: `git push -u origin <branch>`
// GitHub may refuse the last two, and has no auto-merge for a branch without required
// checks. The PR is out by then, so the step goes on: `lab resume` finishes what is left.
// Returns {ok, lines, phase?}.
export function shipPr({ change, lock, briefText, draft, hasHandoff, api, push }) {
  const { root, branch, state, project } = change;
  if (draft) {
    push(branch);
    const body = prBody({ root, branch, state, briefText });
    let pr = api.findPr(branch);
    if (pr === null) pr = api.createPr({ title: prTitle(state), body, head: branch, draft: true });
    else api.updateBody(pr.number, body);
    return { ok: true, lines: [`Draft PR: ${pr.url}`] };
  }
  const built = buildReceipt({ ...change, lock, briefText });
  if (built.problems) return { ok: false, lines: ['The receipt cannot be written yet:', ...built.problems.map((p) => `- ${p}`)] };
  if (!hasHandoff) {
    return {
      ok: false,
      lines: [
        'Save a handoff note for this head first, since the next session starts from the PR:',
        '`npm run lab -- note --handoff "<done; in progress; what failed and why; next step>"`',
      ],
    };
  }
  const merge = mergeRule({ approvals: state.approvals, project, lane: built.receipt.lane, paths: built.files.map((file) => file.path) });
  if (!merge.auto) return { ok: false, lines: [`Connor has not said yet that this may merge: ${merge.why}.`, 'Run `npm run lab -- next`: it asks him.'] };
  push(branch);
  const { pr, notReady } = openPr({ api, branch, title: prTitle(state), body: prBody({ root, branch, state, briefText, receipt: built.receipt }) });
  const later = 'Type `/clear`. When CI finishes, type `/lab-resume`';
  if (notReady !== null) {
    // A draft gets no checks and no auto-merge. `lab resume` tries again.
    return { ok: true, phase: 'ci', lines: [`PR pushed with its receipt, still a draft: ${pr.url}`, `GitHub did not take it out of draft (${notReady}).`, 'Run `npm run lab -- resume`: it tries that again.'] };
  }
  const noAuto = refusal(() => api.enableAutoMerge(pr.number));
  return {
    ok: true,
    phase: 'ci',
    lines: [
      `PR ready: ${pr.url}`,
      ...(noAuto === null
        ? ['GitHub merges it by itself once its checks are green.', `${later}.`]
        : [`GitHub's auto-merge is not on for it (${noAuto}).`, `${later}: that merges it once its checks are green.`]),
    ],
  };
}
