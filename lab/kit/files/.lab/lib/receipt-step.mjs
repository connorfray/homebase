// `lab receipt` and `lab pr` (PROTOCOL.md section 4, steps 8 to 10): the receipt is built
// by script from the state, the PR body carries it, and GitHub takes over from there.
//
// The receipt is a claim the gate checks, not a verdict. It is refused here, before it is
// written, when the state does not support it.

import { checkBrief, looksLikeFix } from './brief.mjs';
import { redTests } from './redbase.mjs';
import { countFindings, loadFindings, standing } from './findings.mjs';
import { readNotes } from './flow.mjs';
import { changedFiles, git, resolveCommit, status, treeOf } from './git.mjs';
import { refusal } from './github.mjs';
import { firstFileMatch } from './glob.mjs';
import { isGatePath } from './guard-files.mjs';
import { parseNumstat } from './lanes.mjs';
import { upsertRecord } from './receipt.mjs';
import { seatsFor } from './review-step.mjs';
import { assertValid } from './schema.mjs';
import { loadSchema } from './state.mjs';
import { loadTemplate, render } from './templates.mjs';

const MAX_DELTA_LINES = 40;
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
  if (open.toConfirm.length + open.toFix.length + open.forConnor.length > 0) {
    problems.push('findings are not settled: run `npm run lab -- next`');
  }

  // Seats: each required seat reviewed this tree, or the change since is a small delta.
  const required = project.reviews === 'on' ? seatsFor(root, branch, state) : 0;
  const done = state.reviews.filter((review) => review.verdict !== 'INCOMPLETE');
  const onHead = done.filter((review) => review.reviewedTree === tree).length;
  let unreviewedDelta;
  if (required > 0 && onHead < required) {
    const last = done.at(-1)?.reviewedTree;
    if (done.length >= required && last !== undefined) {
      const delta = parseNumstat(git(['diff', '--numstat', '-z', '--no-renames', last, tree], { cwd: root }));
      const lines = delta.reduce((sum, file) => sum + file.added + file.deleted, 0);
      if (lines <= MAX_DELTA_LINES) unreviewedDelta = { files: delta.map((file) => file.path), lines };
    }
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
    spend: `PR so far: ${usd(state.budget.prSpendUsd)} (estimated list price${state.meter.reliable ? '' : '; the meter was unreliable'}).`,
    notes: readNotes(root, branch).trim() || '(none yet)',
    receipt: '',
  }).trimEnd();
  return receipt === null ? `${body}\n` : `${upsertRecord('receipt', body, receipt)}\n`;
}

// Whether GitHub may merge this PR by itself (section 0, "Automation"). Returns
// {auto: true} or {auto: false, why}.
export function autoMerge({ state, project, receipt, files }) {
  if (receipt.hotfix) return { auto: false, why: 'a hotfix waits for Connor' };
  const gated = files.map((file) => file.path).filter(isGatePath);
  if (gated.length > 0) return { auto: false, why: `it changes lab, CI or Claude settings files (${gated[0]})` };
  if (state.pendingCard !== undefined) return { auto: false, why: 'a card is waiting for Connor' };
  if (receipt.approvals.some((a) => ['diff-guard ok', 'gate change', 'budget'].includes(a.kind))) {
    return { auto: false, why: 'it carries a stop Connor answered (a diff-guard item, a gate change or a budget raise)' };
  }
  // Stage 1: reviews off and the gate observing. Only docs and quick changes qualify.
  const stageOne = project.reviews === 'off' || project.gateMode === 'observe';
  if (stageOne && !['docs', 'quick'].includes(receipt.lane)) {
    return { auto: false, why: `with reviews off or the gate observing, a ${receipt.lane} change waits for Connor` };
  }
  return { auto: true };
}

// The title of the PR: the first line of the task. Skip-CI markers are taken out, since
// the title becomes the squash commit's title.
export function prTitle(state) {
  const first = state.task.text.split('\n')[0].replace(/\[(skip ci|ci skip|no ci|skip actions|actions skip)\]/gi, '').trim().slice(0, 70);
  return first.charAt(0).toUpperCase() + first.slice(1);
}

// `lab pr --draft`: pushes the branch and opens or updates the draft PR.
// `lab pr`: writes the receipt into the PR body, marks it ready and, where the change
// qualifies, turns on GitHub's auto-merge. The script does this, never the lead.
//   api   {findPr(branch), createDraft({title, body, head}), updateBody(n, body),
//          markReady(n), enableAutoMerge(n)}
//   push  (branch) => void: `git push -u origin <branch>`
// GitHub may refuse the last two (the cloud proxy does, and a repository that does not
// allow auto-merge refuses that one). The PR is pushed and carries its receipt by then,
// so the step goes on: it says what is left for Connor to do by hand, and the phase is
// still recorded.
// Returns {ok, lines, phase?}.
export function shipPr({ change, lock, briefText, draft, hasHandoff, api, push }) {
  const { root, branch, state, project } = change;
  if (draft) {
    push(branch);
    const body = prBody({ root, branch, state, briefText });
    let pr = api.findPr(branch);
    if (pr === null) pr = api.createDraft({ title: prTitle(state), body, head: branch });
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
  push(branch);
  const body = prBody({ root, branch, state, briefText, receipt: built.receipt });
  let pr = api.findPr(branch);
  if (pr === null) pr = api.createDraft({ title: prTitle(state), body, head: branch });
  else api.updateBody(pr.number, body);
  const notReady = refusal(() => api.markReady(pr.number));
  const brief = briefText === null ? null : checkBrief(briefText, { task: state.task.text, lanes: change.lanes, project, notAFix: true });
  const merge = (brief?.doorPaths.length ?? 0) > 0
    ? { auto: false, why: 'it went through a one-way door' }
    : autoMerge({ state, project, receipt: built.receipt, files: built.files });
  const lines = [];
  if (notReady === null) {
    lines.push(`PR ready: ${pr.url}`);
  } else {
    lines.push(
      `PR pushed with its receipt, still a draft: ${pr.url}`,
      `The script could not mark it ready (${notReady}).`,
      `Connor does it by hand: open the PR and click "Ready for review"${merge.auto ? ', then "Enable auto-merge" with squash' : ''}.`,
    );
  }
  if (!merge.auto) {
    lines.push(`This PR waits for Connor's merge click: ${merge.why}.`);
  } else if (notReady === null) {
    // A draft cannot be set to auto-merge, so this is tried only on a ready PR.
    const noAuto = refusal(() => api.enableAutoMerge(pr.number));
    if (noAuto === null) {
      lines.push('Auto-merge is on: GitHub merges it once the required checks pass.');
    } else {
      lines.push(
        `The script could not turn on auto-merge (${noAuto}).`,
        'Connor does it by hand: on the PR, click "Enable auto-merge" with squash, or merge it once the required checks pass.',
      );
    }
  }
  lines.push('Type `/clear`. When CI finishes, type `/lab-resume`.');
  return { ok: true, phase: 'ci', lines };
}
