// `lab resume` and `lab status`.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { briefPath, ensureBrief } from '../files/.lab/lib/brief.mjs';
import { addNote, readNotes } from '../files/.lab/lib/flow.mjs';
import { prBody } from '../files/.lab/lib/receipt-step.mjs';
import { ciStatus, ESCALATION, latestHandoff, redHeadsInARow, resumeChange, splitBody, statusLines } from '../files/.lab/lib/resume.mjs';
import { seatsFor } from '../files/.lab/lib/review-step.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { loadSchema, readState, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const SHA256 = 'b'.repeat(64);
const ISO = '2026-12-19T17:31:36Z';
const project = {
  commands: {}, extraRiskGlobs: [], oneWayDoorGlobs: [], trustBoundaryGlobs: [], contractGlobs: [], ignoreForSize: [],
  regressionDir: 'test/regression', githubPlan: 'pro', gateMode: 'observe', reviews: 'off',
  outsideReview: { providers: [], tiers: [], mode: 'off', spotRate: 0 },
  budgets: {
    docs: { targetUsd: 0.4, ceilingUsd: 1.5 }, quick: { targetUsd: 0.85, ceilingUsd: 3 },
    standard: { targetUsd: 3.55, ceilingUsd: 10 }, critical: { targetUsd: 7.7, ceilingUsd: 22 },
  },
  deploy: { mode: 'none' },
};
const run = (name, status, conclusion = null) => ({ name, status, conclusion });

// A change whose PR is ready: the state, the brief, the notes and a PR body with receipt.
function shipped(t) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n');
  const base = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/cart.ts', 'export const total = () => 6;\n');
  const head = repo.commit('Add the cart total');
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  const state = {
    base, phase: 'ci',
    lane: { predicted: 'quick', computed: 'quick', labeled: null, raised: null, effective: 'quick', reasons: [] },
    task: { text: 'add a cart total\n\nMultiply by quantity.', promptSha256: SHA256 },
    approvals: [{ kind: 'go', value: 'go', promptSha256: SHA256, at: ISO }], decisions: [],
    checks: [{ name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0, testsRun: 4, skipped: 0, tree, flaky: false }],
    acceptance: [], reviews: [],
    meter: { reliable: true, contextPeak: 100, transcripts: {} },
    budget: { ceilingUsd: 3, prSpendUsd: 1.25, raisesUsd: [] },
    canaries: {}, outsideText: [],
  };
  writeState(repo.root, 'lab/x', state);
  ensureBrief(repo.root, 'lab/x', state);
  addNote(repo.root, 'lab/x', 'tried reduce; switched to a loop');
  addNote(repo.root, 'lab/x', 'done: total. next: wait for CI', { handoff: true });
  const briefText = readFileSync(briefPath(repo.root, 'lab/x'), 'utf8');
  const receipt = {
    kind: 'change', kitVersion: '0.1.0', lane: 'quick', head, tree, reviewMode: 'off', checks: state.checks, flaky: [], acceptance: [],
    scope: { unpredicted: [], growth: 1 }, reviews: [],
    findings: { open: 0, confirmed: 0, fixed: 0, refuted: 0, inconclusive: 0, deferred: 0, accepted: 0, ids: [] },
    redTests: [], approvals: state.approvals, decisions: [], hotfix: false, outsideReview: { status: 'none' },
    usage: { tokens: {}, byRole: {}, session: 1.25, pr: 1.25, outside: 0, reliable: true }, notVerified: [],
  };
  const body = prBody({ root: repo.root, branch: 'lab/x', state, briefText, receipt });
  const pr = (overrides = {}) => ({ number: 12, url: 'https://github.com/o/r/pull/12', headRef: 'lab/x', headSha: head, body, merged: false, state: 'open', ...overrides });
  //   found  whether the branch has an open PR;  last  its newest PR, open or not
  const resume = ({ runs = [run('lab-checks', 'completed', 'success')], prOverrides = {}, number, found = true, last = null, branchRuns, waiting, checkout } = {}) => {
    const switched = [];
    const result = resumeChange({
      root: repo.root,
      number,
      project,
      waiting,
      api: { getPrByNumber: (n) => (n === 12 ? pr(prOverrides) : null), findPr: () => (found ? pr(prOverrides) : null), lastPr: () => last && pr(last), mainRuns: () => runs, ...(branchRuns ? { branchRuns } : {}) },
      checkout: checkout ?? ((branch) => {
        switched.push(branch);
        repo.git('switch', '-q', branch);
      }),
    });
    return { ...result, switched, text: result.lines.join('\n') };
  };
  return { repo, head, state, body, briefText, resume };
}

test('splitBody reads the brief and the notes back out of a PR body', (t) => {
  const { body, briefText } = shipped(t);
  const parts = splitBody(body);
  assert.equal(parts.brief, `${briefText.trim()}\n`);
  assert.equal(parts.notes.trimEnd().split('\n').length, 2);
  assert.match(parts.notes, /^- \S+ tried reduce; switched to a loop\n- \S+ \[handoff [0-9a-f]{40}\] done: total\./);
  assert.deepEqual(splitBody(body.replace(/\n/g, '\r\n')), parts);
  assert.equal(splitBody('Bumps lodash from 4.17.20 to 4.17.21.'), null);
  assert.equal(splitBody(null), null);
});

test('ciStatus: pending until every run is done, red on any failure', () => {
  assert.deepEqual(ciStatus([]), { status: 'pending', failed: [] });
  assert.equal(ciStatus([run('lab-checks', 'in_progress'), run('lab-gate', 'completed', 'success')]).status, 'pending');
  assert.equal(ciStatus([run('lab-checks', 'completed', 'success'), run('lab-gate', 'completed', 'skipped')]).status, 'green');
  assert.deepEqual(ciStatus([run('lab-checks', 'completed', 'failure'), run('lab-gate', 'in_progress')]), { status: 'red', failed: ['lab-checks'] });
  assert.equal(ciStatus([run('lab-checks', 'completed', 'cancelled')]).status, 'red');
});

test('green CI on an open PR is SHIPPED; a merged PR is SHIPPED and the change is done', (t) => {
  const { resume } = shipped(t);
  const green = resume();
  assert.match(green.text, /^PR #12 on `lab\/x`, lane quick\.\nHandoff: \S+ \[handoff [0-9a-f]{40}\] done: total\. next: wait for CI\nCI is green and the PR is open\.\nSHIPPED https:\/\/github\.com\/o\/r\/pull\/12\n/);
  assert.equal(green.phase, undefined);
  const merged = resume({ prOverrides: { merged: true, state: 'closed' } });
  assert.match(merged.text, /SHIPPED https:\/\/github\.com\/o\/r\/pull\/12$/);
  assert.equal(merged.phase, 'shipped');
});

test('a PR that GitHub merged by itself is found, though its branch is gone', (t) => {
  const { repo, state, resume } = shipped(t);
  const merged = { merged: true, state: 'closed' };
  const text = 'PR #12 on `lab/x` is merged.\nFor the next change, Connor types `/clear`, then `/lab` and what he wants.\nSHIPPED https://github.com/o/r/pull/12';
  // Without a number: the branch has no open PR any more.
  const found = resume({ found: false, last: merged });
  assert.deepEqual([found.text, found.phase, found.branch], [text, 'shipped', 'lab/x']);
  assert.match(resume({ found: false, last: merged, waiting: 'Build your own track' }).text, /A new task is waiting: "Build your own track"\. Connor types `\/clear`, then `\/lab` to start it\.\nSHIPPED/);
  // With a number, from another branch: there is nothing left to fetch or switch to.
  repo.git('switch', '-q', 'main');
  const gone = () => {
    throw new Error("fatal: couldn't find remote ref lab/x");
  };
  const byNumber = resume({ number: 12, prOverrides: merged, checkout: gone });
  assert.deepEqual([byNumber.text, byNumber.phase, byNumber.branch], [text, 'shipped', 'lab/x']);
  assert.throws(() => resume({ number: 12, checkout: gone }), /couldn't find remote ref/, 'an open PR still needs its branch');
  // Without a state here there is no phase to record, and the answer is the same.
  rmSync(path.join(repo.root, '.lab', 'work', 'lab'), { recursive: true });
  assert.deepEqual([resume({ number: 12, prOverrides: merged }).text, resume({ number: 12, prOverrides: merged }).phase], [text, undefined]);

  // A merged PR of an earlier change, on a branch of the same name, is not this change's.
  repo.git('switch', '-q', 'lab/x');
  writeState(repo.root, 'lab/x', { ...state, phase: 'build' });
  assert.match(resume({ found: false, last: { ...merged, headSha: 'f'.repeat(40) } }).text, /^This change has no PR yet\./);
  assert.match(resume({ found: false, last: merged }).text, /SHIPPED/, 'the same head: Connor merged it by hand');
  writeState(repo.root, 'lab/x', { ...state, phase: 'ci' });
  assert.match(resume({ found: false, last: { ...merged, headSha: 'f'.repeat(40) } }).text, /SHIPPED/, 'at the CI step the newest PR is its own');
  assert.match(resume({ found: false, last: { state: 'closed' } }).text, /NEEDS CONNOR: PR #12 was closed without merging\.$/);
});

test('pending CI says to come back; red CI sends the change back to the checks', (t) => {
  const { resume } = shipped(t);
  assert.match(resume({ runs: [run('lab-checks', 'queued')] }).text, /CI is still running\. Type `\/lab-resume` again when it has finished\.$/);
  const red = resume({ runs: [run('lab-checks', 'completed', 'failure'), run('lab-gate', 'completed', 'success')] });
  assert.match(red.text, /CI failed: lab-checks\.\nRead the failing run/);
  assert.equal(red.phase, 'check');
});

const headRun = (headSha, conclusion, name = 'lab-checks', status = 'completed') => ({ name, headSha, status, conclusion });

test('red heads in a row are counted from the newest, and a rerun that passed is not red', () => {
  assert.equal(redHeadsInARow([]), 0);
  assert.equal(redHeadsInARow([headRun('c', 'failure'), headRun('b', 'failure'), headRun('a', 'success')]), 2);
  assert.equal(redHeadsInARow([headRun('c', 'failure'), headRun('b', 'success'), headRun('a', 'failure')]), 1);
  assert.equal(redHeadsInARow([headRun('c', 'success'), headRun('b', 'failure'), headRun('a', 'failure')]), 0);
  // The same head failed, then passed on a rerun: flaky, not red (section 5).
  assert.equal(redHeadsInARow([headRun('c', 'failure'), headRun('b', 'success'), headRun('b', 'failure'), headRun('a', 'failure')]), 1);
  assert.equal(redHeadsInARow([headRun('c', 'success'), headRun('c', 'failure'), headRun('b', 'failure')]), 0);
  // Two failed runs of one head are one red head.
  assert.equal(redHeadsInARow([headRun('c', 'failure'), headRun('c', 'failure')]), 1);
  // Other workflows and unfinished runs say nothing about lab-checks.
  assert.equal(redHeadsInARow([headRun('d', null, 'lab-checks', 'in_progress'), headRun('c', 'failure'), headRun('c', 'failure', 'lab-gate'), headRun('b', 'timed_out'), headRun('a', 'failure', 'lab-gate')]), 2);
  assert.equal(redHeadsInARow([headRun('c', 'failure', 'lab-gate'), headRun('b', 'failure', 'lab-gate')]), 0);
  // A run a newer push cancelled is not a failed check: that head is skipped. (Seen for
  // real on homebase, where a branch's history read success, then cancelled.)
  assert.equal(redHeadsInARow([headRun('c', 'failure'), headRun('b', 'cancelled'), headRun('a', 'success')]), 1);
  assert.equal(redHeadsInARow([headRun('c', 'failure'), headRun('b', 'cancelled'), headRun('a', 'failure')]), 2);
  assert.equal(redHeadsInARow([headRun('c', 'cancelled'), headRun('b', 'cancelled')]), 0);
  assert.equal(redHeadsInARow([headRun('b', 'success'), headRun('a', 'cancelled')]), 0);
});

test('two red lab-checks heads in a row escalate once: a decision that adds a review seat', (t) => {
  const { repo, head, resume } = shipped(t);
  const failing = [run('lab-checks', 'completed', 'failure')];
  // One red head: back to the checks, no escalation.
  const one = resume({ runs: failing, branchRuns: () => [headRun(head, 'failure'), headRun('a'.repeat(40), 'success')] });
  assert.deepEqual([one.phase, one.decision], ['check', undefined]);
  const two = resume({ runs: failing, branchRuns: () => [headRun(head, 'failure'), headRun('a'.repeat(40), 'failure')] });
  assert.equal(two.phase, 'check');
  assert.deepEqual(two.decision, ESCALATION);
  assert.match(two.text, /That is 2 red `lab-checks` heads in a row: the next head gets one more review seat, on the same budget\.$/);
  // The history could not be read: the change still goes back to the checks.
  const offline = resume({ runs: failing, branchRuns: () => { throw new Error('HTTP 403'); } });
  assert.deepEqual([offline.phase, offline.decision], ['check', undefined]);

  // The seat count reads the decision: a quick change, which has no seat, now has one.
  const quick = readState(repo.root, 'lab/x');
  assert.deepEqual([quick.lane.effective, seatsFor(repo.root, 'lab/x', quick)], ['quick', 0]);
  const escalated = { ...quick, decisions: [...quick.decisions, ESCALATION] };
  assert.equal(seatsFor(repo.root, 'lab/x', escalated), 1);
  assert.equal(seatsFor(repo.root, 'lab/x', { ...escalated, lane: { ...quick.lane, effective: 'standard' } }), 2);
  assert.equal(seatsFor(repo.root, 'lab/x', { ...escalated, lane: { ...quick.lane, effective: 'critical' } }), 3);
  assert.equal(seatsFor(repo.root, 'lab/x', { ...escalated, lane: { ...quick.lane, effective: 'docs' } }), 0, 'a docs change never has a seat');
  // A decision Connor made, of whatever class, is not an escalation.
  assert.equal(seatsFor(repo.root, 'lab/x', { ...quick, decisions: [{ ...ESCALATION, by: 'Connor' }] }), 0);
  // Once it is recorded, the next red head does not record it again.
  writeState(repo.root, 'lab/x', { ...escalated, phase: 'ci' });
  const again = resume({ runs: failing, branchRuns: () => [headRun(head, 'failure'), headRun('a'.repeat(40), 'failure')] });
  assert.deepEqual([again.phase, again.decision], ['check', undefined]);
});

test('a closed PR, a stale folder and a change that is not at CI are each named', (t) => {
  const { repo, resume } = shipped(t);
  assert.match(resume({ prOverrides: { state: 'closed' } }).text, /NEEDS CONNOR: PR #12 was closed without merging\.$/);
  assert.match(resume({ prOverrides: { headSha: 'f'.repeat(40) } }).text, /This folder is not at the PR head\./);
  const state = readState(repo.root, 'lab/x');
  writeState(repo.root, 'lab/x', { ...state, phase: 'build' });
  assert.match(resume().text, /The change is not at the CI step\. Run `npm run lab -- next`\.$/);
  assert.match(resume({ found: false }).text, /^This change has no PR yet\./);
});

test('with a PR number it switches to the PR branch first', (t) => {
  const { repo, resume } = shipped(t);
  repo.git('switch', '-q', 'main');
  const result = resume({ number: 12 });
  assert.deepEqual(result.switched, ['lab/x']);
  assert.match(result.text, /SHIPPED/);
  assert.equal(resume({ number: 12 }).switched.length, 0, 'already on the branch');
  assert.throws(() => resume({ number: 99 }), /there is no PR #99/);
  repo.git('switch', '-q', 'main');
  assert.throws(() => resume({ found: false }), /has no open PR and no change in progress/);
});

test('a lost container loses nothing: the state, the brief and the notes come back from the PR', (t) => {
  const { repo, state, briefText, resume } = shipped(t);
  const notes = readNotes(repo.root, 'lab/x');
  rmSync(path.join(repo.root, '.lab', 'work'), { recursive: true, force: true });
  assert.equal(readState(repo.root, 'lab/x'), null);
  const result = resume();
  assert.match(result.text, /^PR #12 on `lab\/x`, lane quick \(state rebuilt from the PR\)\.\nHandoff: /);
  assert.match(result.text, /SHIPPED/);
  const rebuilt = readState(repo.root, 'lab/x');
  assert.deepEqual(validate(loadSchema('state'), rebuilt), []);
  assert.deepEqual(
    [rebuilt.phase, rebuilt.task.text, rebuilt.lane.effective, rebuilt.budget.prSpendUsd, rebuilt.budget.ceilingUsd],
    ['ci', state.task.text, 'quick', 1.25, 3],
  );
  assert.deepEqual(rebuilt.approvals, state.approvals);
  assert.deepEqual(rebuilt.checks, state.checks);
  assert.equal(readFileSync(briefPath(repo.root, 'lab/x'), 'utf8').trim(), briefText.trim());
  assert.equal(readNotes(repo.root, 'lab/x'), notes);
});

test('a draft PR, which has no receipt yet, comes back at the brief step', (t) => {
  const { repo, state, briefText, resume } = shipped(t);
  rmSync(path.join(repo.root, '.lab', 'work'), { recursive: true, force: true });
  const draft = prBody({ root: repo.root, branch: 'lab/x', state, briefText });
  const result = resume({ prOverrides: { body: draft } });
  assert.match(result.text, /The change is not at the CI step\. Run `npm run lab -- next`\.$/);
  assert.deepEqual([readState(repo.root, 'lab/x').phase, readState(repo.root, 'lab/x').lane.effective], ['brief', 'docs']);
});

test('a PR the lab did not make is not resumed', (t) => {
  const { repo, resume } = shipped(t);
  rmSync(path.join(repo.root, '.lab', 'work'), { recursive: true, force: true });
  assert.throws(() => resume({ prOverrides: { body: 'Bumps lodash from 4.17.20 to 4.17.21.' } }), /PR #12 was not made by the lab: use `\/lab-review pr 12` for it/);
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work', 'lab', 'x', 'state.json')), false);
});

test('status: the branch, the lane, the step, the spend and what is waiting', (t) => {
  const { repo, state } = shipped(t);
  const lines = statusLines({ branch: 'lab/x', state: { ...state, pendingCard: { id: 'c', replies: ['go', 'stop'] }, budget: { ceilingUsd: 3, prSpendUsd: 1.25, raisesUsd: [5] } }, notes: readNotes(repo.root, 'lab/x') });
  assert.equal(lines[0], 'Branch `lab/x`, lane quick, step ci.');
  assert.equal(lines[1], 'Spend: PR $1.25 of a $8.00 ceiling.');
  assert.match(lines[3], /^Waiting for Connor: `go`, `stop`$/);
  assert.match(lines[4], /^Last handoff: \S+ \[handoff /);
  assert.match(statusLines({ branch: 'lab/x', state: { ...state, meter: { ...state.meter, reliable: false } }, notes: '' })[1], /the meter is not reliable: compare with \/usage/);
  assert.deepEqual(statusLines({ branch: 'main', state: null, notes: '' }), ['No change is in progress on `main`.']);
  assert.equal(latestHandoff('- 2026 plain note\n'), null);
});
