// The gate's verdict (PROTOCOL.md sections 2, 4 and 6), as a pure function. lab-gate runs
// it in CI from main's copy of the kit, on facts it gathered itself: it never runs the
// PR's code, and it reads the PR's receipt as a claim to check, not as a result.
//
// Verdicts: PASS, PASS-WITH-WARNINGS, FAIL, and NO-RECEIPT for a PR the lab did not make.
// In observe mode the verdict is computed in full and reported, and the job exits green.

import { isGatePath } from './guard-files.mjs';
import { laneRank, maxLane } from './lanes.mjs';
import { lastReview } from './review.mjs';

const SEATS = { docs: 0, quick: 0, standard: 1, critical: 2 };
const MAX_DELTA_LINES = 40;

// The diff-guard rules Connor allowed, from the receipt's recorded replies.
export function decidedRules(approvals) {
  const rules = [];
  for (const approval of approvals ?? []) {
    const m = /^diff-guard ok ([a-z-]+(?:,[a-z-]+)*) \S/.exec(approval.value ?? '');
    if (approval.kind === 'diff-guard ok' && m) rules.push(...m[1].split(','));
  }
  return [...new Set(rules)];
}

// facts:
//   mode          "observe" or "enforce", from main's project.json
//   reviews       "on" or "off", from main's project.json
//   prHead        the PR's head commit, from the event
//   headTree      the tree of that commit, read by the gate
//   ciLane        the lane computed from main's rules, labels included
//   botAuthor     true for Dependabot or Renovate
//   receipt       readRecord() result for the PR body
//   reviewRecord  readRecord() result for the sticky review record
//   diffGuard     (decided) => judge() result: {fail, warn, decided, open}
//   scope         {unpredicted, growth}
//   riskPaths     changed files that matched a critical glob
//   changedPaths  every changed path
//   kit           "match", "drift" or "modified"
//   kitReceipt    {ok, reason?}: the kit-receipt check, when the receipt is one
//   workflowsChanged, actionsPinned  booleans
// Returns {comment, fails, warnings, exitCode}.
export function judgeGate(facts) {
  const fails = [];
  const warnings = [];
  const { receipt, ciLane } = facts;
  const value = receipt.status === 'ok' ? receipt.value : null;
  const isChange = value?.kind === 'change';
  const isKit = value !== null && !isChange;
  const approvals = isChange ? value.approvals : [];
  const guard = facts.diffGuard(decidedRules(approvals));
  let seatsOnHead = false;
  let noReceipt = false;

  if (!facts.actionsPinned) fails.push('a workflow uses an action that is not pinned to a full commit SHA');
  if (guard.open.length > 0) {
    fails.push(`diff-guard items need Connor's \`diff-guard ok\`: ${guard.open.join(', ')}`);
  }

  if (receipt.status === 'many' || receipt.status === 'invalid') {
    fails.push(`the receipt cannot be trusted (${(receipt.errors ?? []).slice(0, 3).join('; ')})`);
  } else if (receipt.status === 'none') {
    // A PR the lab did not make: Dependabot, a web edit, a revert.
    noReceipt = true;
    const light = ciLane === 'docs' || ciLane === 'quick' || (ciLane === 'standard' && facts.botAuthor);
    const record = facts.reviewRecord?.status === 'ok' ? facts.reviewRecord.value : null;
    const reviewed = record !== null && record.head === facts.prHead && record.verdict === 'PASS';
    if (!light && !reviewed) {
      fails.push('this PR has no receipt and its lane needs a review: type `/lab-review pr <number>`');
    }
    // Nobody could type `gate change` for it, and a review record does not stand in for
    // that reply: the lab's own files change only in a lab change or a kit PR.
    const gatePaths = facts.changedPaths.filter(isGatePath);
    if (gatePaths.length > 0) {
      fails.push(`lab, CI or Claude settings files changed in a PR with no receipt: ${gatePaths.slice(0, 5).join(', ')}. Make this change through the lab, where Connor can type \`gate change\``);
    }
    if (facts.kit === 'modified') fails.push('kit files differ from the release: kit files change only through a kit update');
    seatsOnHead = reviewed;
  } else if (isKit) {
    if (!facts.kitReceipt?.ok) fails.push(`the kit receipt does not hold: ${facts.kitReceipt?.reason ?? 'not checked'}`);
  } else {
    if (value.head !== facts.prHead) fails.push('the receipt is for another commit than the PR head');
    if (value.tree !== facts.headTree) fails.push("the receipt's tree is not the tree of the PR head");
    if (laneRank(ciLane) > laneRank(value.lane)) {
      fails.push(`main's rules make this a ${ciLane} change, above the receipt's ${value.lane}`);
    }
    if (facts.kit === 'modified') fails.push('kit files differ from the release: kit files change only through a kit update');
    const gatePaths = facts.changedPaths.filter(isGatePath);
    if (gatePaths.length > 0 && !approvals.some((a) => a.kind === 'gate change' && a.value === 'gate change')) {
      fails.push(`lab, CI or Claude settings files changed without \`gate change\`: ${gatePaths.slice(0, 5).join(', ')}`);
    }
    const failed = value.checks.filter((check) => check.exit !== 0 && !check.flaky);
    if (failed.length > 0) fails.push(`the receipt lists failed checks: ${failed.map((c) => c.name).join(', ')}`);
    if (value.checks.some((check) => check.tree !== value.tree)) {
      fails.push('a check in the receipt ran on another tree than the head');
    }
    if (value.findings.open > 0 || value.findings.confirmed > 0) {
      fails.push('findings are still open or confirmed and not fixed');
    }

    // Connor can raise the lane above main's rules, and its seats with it.
    const required = SEATS[maxLane(ciLane, value.lane)];
    const onHead = value.reviews.filter((review) => review.reviewedTree === value.tree && review.verdict !== 'INCOMPLETE').length;
    seatsOnHead = required > 0 && onHead >= required;
    const delta = value.unreviewedDelta;
    const deltaHolds = delta !== undefined && delta.lines <= MAX_DELTA_LINES && lastReview(value.reviews).seats >= required;
    if (required > 0 && !seatsOnHead && !deltaHolds) {
      const missing = `${onHead} of ${required} review seats are on the head tree`;
      if (value.hotfix) warnings.push(`hotfix: ${missing}; a review of the merged commit is due within 48 hours`);
      // Main decides whether reviews are on. What the receipt says about it changes nothing.
      else if (facts.reviews === 'off') warnings.push(`reviews are off: ${missing}`);
      else fails.push(missing);
    }
    if (required > 0 && !seatsOnHead && deltaHolds) {
      warnings.push(`${delta.lines} lines in ${delta.files.length} files changed after the last review${delta.testLines > 0 ? `, and ${delta.testLines} lines were added to tests` : ''}`);
    }
    if (value.reviewMode !== facts.reviews) warnings.push(`the receipt says reviews are ${value.reviewMode}, main says ${facts.reviews}`);
    if (value.hotfix) warnings.push('hotfix');
    if (value.flaky.length > 0) warnings.push(`flaky tests: ${value.flaky.join(', ')}`);
    if (value.notVerified.length > 0) warnings.push(`not verified: ${value.notVerified.join(', ')}`);
    if (value.outsideReview.status === 'UNVERIFIED') warnings.push('the outside review is UNVERIFIED');
    if (!value.usage.reliable) warnings.push(`the cost meter was unreliable${value.usage.why === undefined ? '' : `: ${value.usage.why}`}`);
  }

  if (facts.kit === 'drift') warnings.push('the kit is behind the latest release');
  if (facts.workflowsChanged) warnings.push('workflow files changed: read them yourself before trusting this comment');
  if (guard.warn.length > 0) warnings.push(`diff-guard warnings: ${guard.warn.join(', ')}`);
  if (facts.scope.unpredicted.length > 0) warnings.push(`files the brief did not predict: ${facts.scope.unpredicted.slice(0, 5).join(', ')}`);
  if (facts.scope.growth > 2) warnings.push(`the change is ${facts.scope.growth} times the predicted size`);

  let verdict = 'PASS';
  if (fails.length > 0) verdict = 'FAIL';
  else if (noReceipt) verdict = 'NO-RECEIPT';
  else if (warnings.length > 0) verdict = 'PASS-WITH-WARNINGS';

  const comment = {
    mode: facts.mode,
    head: facts.prHead,
    ciLane,
    receiptLane: isChange ? value.lane : null,
    seatsOnHead,
    diffGuard: { fail: guard.fail, warn: guard.warn, decided: guard.decided },
    scope: facts.scope,
    riskPaths: facts.riskPaths,
    kit: facts.kit,
    workflowsChanged: facts.workflowsChanged,
    actionsPinned: facts.actionsPinned,
    verdict,
  };
  if (isChange && value.unreviewedDelta !== undefined) comment.unreviewedDelta = value.unreviewedDelta;
  const exitCode = verdict === 'FAIL' && facts.mode === 'enforce' ? 1 : 0;
  return { comment, fails, warnings, exitCode };
}

// The headline of the gate comment: "PASS", "FAIL (observe)" and so on.
export function headline(comment) {
  return comment.mode === 'observe' ? `${comment.verdict} (observe)` : comment.verdict;
}

// File names, check names and receipt text come from the PR. In the comment each stays on
// its own line and cannot open a heading, an HTML comment or a second record.
const oneLine = (text) => String(text).replace(/[\r\n]+/g, ' ').replace(/[<>]/g, '?');

// The text of the sticky gate comment, without its record (the caller appends that).
export function gateCommentText(result) {
  const { comment, fails, warnings } = result;
  const lines = [`## lab-gate: ${headline(comment)}`, '', `Head \`${comment.head}\`, lane **${comment.ciLane}**.`];
  if (fails.length > 0) lines.push('', '**Fails**', ...fails.map((f) => `- ${oneLine(f)}`));
  if (warnings.length > 0) lines.push('', '**Warnings**', ...warnings.map((w) => `- ${oneLine(w)}`));
  if (comment.riskPaths.length > 0) {
    const shown = comment.riskPaths.slice(0, 20).map((p) => `- \`${oneLine(p).replace(/`/g, '?')}\``);
    lines.push('', '**Risk files to read**', ...shown);
  }
  lines.push('', 'This comment does not carry the result of `lab-checks`: check that it is green for this head.');
  return lines.join('\n');
}
