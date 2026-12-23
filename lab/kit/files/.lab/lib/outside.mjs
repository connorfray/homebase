// PRs that do not come out of the loop (PROTOCOL.md sections 2 and 12):
//   - a kit PR (`lab pr --kit-install` or `--kit-update`), which carries a kit receipt
//   - the review of a PR or a merged commit the lab did not make (`/lab-review`), which
//     runs two seats with a fixed task line and posts a sticky review record

import { loadFindings, standing } from './findings.mjs';
import { changedFiles, mergeBase, resolveCommit, showFile, treeOf } from './git.mjs';
import { openPr, refusal } from './github.mjs';
import { isGatePath } from './guard-files.mjs';
import { renderRecord } from './receipt.mjs';
import { assertValid } from './schema.mjs';
import { loadSchema, readState, writeState } from './state.mjs';

// An outside PR has no words of Connor's, and its title and body stay unread: they are
// outside text.
export const OUTSIDE_TASK = 'No task text: review this change for defects';
const OUTSIDE_SEATS = 2;

// `lab pr --kit-install` and `--kit-update`: pushes the branch and opens the PR with the
// kit receipt. The gate holds every file of it to the release on homebase main, so it merges
// by itself where main requires the gate.
//   api   {findPr(branch), createPr({title, body, head, draft}), updateBody(n, body),
//          markReady(n), enableAutoMerge(n, checks)}
export function shipKitPr({ branch, lock, kind, project, api, push }) {
  if (lock === null) throw new Error('there is no .lab/lock.json: run the installer first');
  const receipt = assertValid(loadSchema('receipt'), { kind, kitVersion: lock.kitVersion, kitCommit: lock.kitCommit, files: lock.files }, 'the kit receipt');
  const verb = kind === 'kit-install' ? 'Install' : 'Update to';
  const body = [
    `${verb} lab kit ${lock.kitVersion}, from homebase commit \`${lock.kitCommit}\`.`,
    '',
    'This PR was made by the kit installer. The gate checks every changed file against that release; it needs no review seats and no `gate change`.',
    '',
    renderRecord('receipt', receipt),
    '',
  ].join('\n');
  push(branch);
  const { pr, notReady } = openPr({ api, branch, title: `${verb} lab kit ${lock.kitVersion}`, body });
  if (notReady !== null) return { ok: false, lines: [`Kit PR pushed, still a draft: ${pr.url}`, `GitHub did not take it out of draft (${notReady}): run this again.`] };
  const noAuto = refusal(() => api.enableAutoMerge(pr.number, project?.requiredChecks));
  return {
    ok: true,
    lines: [
      `Kit PR ready: ${pr.url}`,
      noAuto === null
        ? 'GitHub merges it by itself once its checks are green.'
        : `GitHub does not merge it by itself (${noAuto}). Merge it once \`lab-checks\` is green.`,
    ],
  };
}

// Why a PR cannot be reviewed from its own branch, or null. `/lab-review pr <n>` switches
// the working folder to the PR's branch, and every command after that runs that branch's
// copy of the lab: its scripts, its hooks and settings, its reviewer agent. A PR that
// changed one of them could write its own PASS record, and its script code would run on
// the laptop. So such a PR is refused before the switch. Nothing is lost by that: the
// gate fails a PR with no receipt that changes these files, whatever a review says.
//   base  the commit the PR is compared with
//   head  the PR's head commit, already fetched
export function prReviewProblem({ root, base, head }) {
  const paths = changedFiles(root, base, head).map((file) => file.path);
  const gated = paths.filter(isGatePath);
  if (gated.length > 0) {
    return `changes lab, CI or Claude settings files (${gated.slice(0, 3).join(', ')}${gated.length > 3 ? ` and ${gated.length - 3} more` : ''}), so a review from its branch would run the PR's own copy of the lab. Connor reads this PR himself`;
  }
  // `npm run lab` is whatever the root package.json says it is.
  const labScript = (ref) => {
    try {
      return JSON.parse(showFile(root, ref, 'package.json') ?? '{}').scripts?.lab ?? null;
    } catch {
      return undefined;
    }
  };
  if (paths.includes('package.json') && labScript(mergeBase(root, base, head)) !== labScript(head)) {
    return 'changes the `lab` script in package.json, so `npm run lab` on its branch would run the PR\'s own code. Connor reads this PR himself';
  }
  return null;
}

// Starts the review of an outside change on the current branch: a state with the fixed
// task line, the critical lane's two seats whatever the change's own lane, and the
// review step. Returns the state.
//   target  {kind: 'pr', number} or {kind: 'commit', sha}
//   base    the commit the change is compared with
export function startOutsideReview({ root, branch, target, base, project }) {
  if (readState(root, branch) !== null) throw new Error(`a change is already in progress on ${branch}`);
  const label = target.kind === 'pr' ? `PR #${target.number}` : `commit ${target.sha}`;
  const state = {
    base: resolveCommit(root, base),
    phase: 'review',
    lane: { predicted: 'critical', computed: null, labeled: null, raised: null, effective: 'critical', reasons: [`outside review of ${label}: two seats whatever the lane`] },
    task: { text: OUTSIDE_TASK, promptSha256: '0'.repeat(64) },
    approvals: [],
    decisions: [{ question: 'What is under review?', choice: label, class: 'mechanical', by: 'script' }],
    checks: [],
    acceptance: [],
    reviews: [],
    meter: { reliable: false, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: project.budgets.critical.ceilingUsd, prSpendUsd: 0, raisesUsd: [] },
    canaries: {},
    outsideText: [],
  };
  writeState(root, branch, state);
  return state;
}

// The review record for the current head, or the reasons it cannot be written yet.
// A P2 alone gives PASS, since a P2 never blocks.
export function buildReviewRecord({ root, branch, state, target }) {
  const tree = treeOf(root, 'HEAD');
  const done = state.reviews.filter((review) => review.reviewedTree === tree && review.verdict !== 'INCOMPLETE');
  if (done.length < OUTSIDE_SEATS) return { problems: [`${done.length} of ${OUTSIDE_SEATS} seats have reviewed this tree: run \`npm run lab -- next\``] };
  const findings = loadFindings(root, branch).map((entry) => entry.finding);
  const open = standing(findings);
  if (open.toConfirm.length > 0) return { problems: [`${open.toConfirm.length} findings have not been reproduced yet: run \`npm run lab -- next\``] };
  const unsettled = [...open.toRetry, ...open.forConnor];
  const blocking = [...open.toFix, ...unsettled];
  const record = {
    target: target.kind,
    head: resolveCommit(root, 'HEAD'),
    tree,
    seats: done.length,
    verdict: blocking.length > 0 ? 'FINDINGS' : 'PASS',
    findings: {
      open: unsettled.length,
      confirmed: open.toFix.length,
      fixed: findings.filter((f) => f.status === 'fixed').length,
      ids: findings.map((f) => f.id),
    },
  };
  return { record: assertValid(loadSchema('review-record'), record, 'the review record'), blocking };
}

// Posts the review record as the sticky comment on the PR and, for a PR, re-adds the
// `lab-reviewed` label, whose `labeled` event runs the gate again (a comment does not).
//   api  {upsertReviewRecord(number, body), relabel(number, label)}
export function postReviewRecord({ number, target, built, api }) {
  const { record, blocking } = built;
  const text = [
    `## lab review: ${record.verdict}`,
    '',
    `${record.seats} fresh seats reviewed \`${record.head}\`.`,
    ...(blocking.length > 0 ? ['', '**Findings that stand**', ...blocking.map((f) => `- ${f.id} ${f.severity} ${f.status}: \`${f.file}\` lines ${f.line_start} to ${f.line_end}`)] : []),
    '',
    renderRecord('review', record),
  ].join('\n');
  api.upsertReviewRecord(number, text);
  if (target.kind === 'pr') api.relabel(number, 'lab-reviewed');
  return { ok: true, lines: [`Review record posted on PR #${number}: ${record.verdict}.`, ...(target.kind === 'pr' ? ['The gate runs again for this head.'] : [])] };
}
