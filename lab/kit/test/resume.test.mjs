// `lab resume` and `lab status`.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { briefPath, ensureBrief } from '../files/.lab/lib/brief.mjs';
import { meterTranscript } from '../files/.lab/lib/capture.mjs';
import { addNote, readNotes } from '../files/.lab/lib/flow.mjs';
import { prBody } from '../files/.lab/lib/receipt-step.mjs';
import { redTests } from '../files/.lab/lib/redbase.mjs';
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
const run = (name, status, conclusion = null, event = 'pull_request') => ({ name, event, status, conclusion });
const GREEN = [run('lab-gate', 'completed', 'success', 'pull_request_target'), run('lab-checks', 'completed', 'success')];

// A change whose PR is ready: the state, the brief, the notes and a PR body with receipt.
function shipped(t, { lane = 'quick', receiptOverrides = {} } = {}) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n');
  const base = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/cart.ts', 'export const total = () => 6;\n');
  const head = repo.commit('Add the cart total');
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  const state = {
    base, phase: 'ci',
    lane: { predicted: lane, computed: lane, labeled: null, raised: null, effective: lane, reasons: [] },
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
    kind: 'change', kitVersion: '0.1.0', lane, head, tree, reviewMode: 'off', checks: state.checks, flaky: [], acceptance: [],
    scope: { unpredicted: [], growth: 1 }, reviews: [],
    findings: { open: 0, confirmed: 0, fixed: 0, refuted: 0, inconclusive: 0, deferred: 0, accepted: 0, ids: [] },
    redTests: [], approvals: state.approvals, decisions: [], hotfix: false, outsideReview: { status: 'none' },
    usage: { tokens: {}, byRole: {}, session: 1.25, pr: 1.25, outside: 0, reliable: true }, notVerified: [],
    ...receiptOverrides,
  };
  const body = prBody({ root: repo.root, branch: 'lab/x', state, briefText, receipt });
  const pr = (overrides = {}) => ({ number: 12, url: 'https://github.com/o/r/pull/12', headRef: 'lab/x', headSha: head, body, merged: false, state: 'open', ...overrides });
  // GitHub's main has moved on since this folder last pulled, and the change with it.
  repo.git('switch', '-q', 'main');
  const lagging = repo.git('rev-parse', 'HEAD~1');
  repo.git('switch', '-q', 'lab/x');
  repo.git('branch', '-q', '-f', 'main', lagging);
  //   found  whether the branch has an open PR;  last  its newest PR, open or not
  //   merge  what GitHub answers to a merge;  ready  to taking the PR out of draft;  undo  to
  //          making it one again
  //   start  to starting the failed jobs of a run again
  const resume = ({ runs = GREEN, prOverrides = {}, number, found = true, last = null, branchRuns, waiting, checkout, rerun, merge = () => {}, ready = () => {}, undo = () => {}, start = () => {} } = {}) => {
    const switched = [];
    const asked = [];
    const result = resumeChange({
      root: repo.root,
      number,
      project,
      waiting,
      rerun,
      fetchMain: () => repo.git('update-ref', 'refs/remotes/origin/main', base),
      api: { getPrByNumber: (n) => (n === 12 ? pr(prOverrides) : null), findPr: () => (found ? pr(prOverrides) : null), lastPr: () => last && pr(last), mainRuns: () => runs, merge: (...args) => { asked.push(['merge', ...args]); merge(); }, markReady: (n) => { asked.push(['markReady', n]); ready(); }, markDraft: (n) => { asked.push(['markDraft', n]); undo(); }, rerunFailed: (id) => { asked.push(['rerunFailed', id]); start(); }, ...(branchRuns ? { branchRuns } : {}) },
      checkout: checkout ?? ((branch) => {
        switched.push(branch);
        repo.git('switch', '-q', branch);
      }),
    });
    return { ...result, switched, asked, text: result.lines.join('\n') };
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
  // The newest run of a workflow speaks for it. An edited PR body starts the gate again.
  assert.equal(ciStatus([run('lab-gate', 'completed', 'success'), run('lab-gate', 'completed', 'cancelled')]).status, 'green');
  assert.equal(ciStatus([run('lab-gate', 'completed', 'failure'), run('lab-gate', 'completed', 'success')]).status, 'red');
  assert.equal(ciStatus([run('lab-gate', 'queued'), run('lab-gate', 'completed', 'failure')]).status, 'pending');
  // One that was skipped says nothing while another ran, whichever GitHub lists first.
  assert.equal(ciStatus([run('CI', 'completed', 'skipped'), run('CI', 'completed', 'failure')]).status, 'red');
  // The same workflow for a push and for the PR: both count.
  assert.equal(ciStatus([run('CI', 'completed', 'success', 'push'), run('CI', 'completed', 'failure')]).status, 'red');
  // In one concurrency group one of the two cancels the other, which then says nothing.
  assert.equal(ciStatus([run('CI', 'completed', 'success'), run('CI', 'completed', 'cancelled', 'push')]).status, 'green');
  assert.equal(ciStatus([run('CI', 'in_progress'), run('CI', 'completed', 'cancelled', 'push')]).status, 'pending');
  for (const other of [run('CI', 'completed', 'skipped'), run('CI', 'completed', 'cancelled'), run('Lint', 'completed', 'success')]) {
    assert.equal(ciStatus([other, run('CI', 'completed', 'cancelled', 'push')]).status, 'red', JSON.stringify(other));
  }
});

test('an open PR whose checks are green is merged, at the head that was checked', (t) => {
  const { head, resume } = shipped(t);
  const green = resume({ waiting: 'Add a map' });
  assert.deepEqual(green.asked, [['merge', 12, head]]);
  assert.match(green.text, /^PR #12 on `lab\/x` is merged\.\nA new task is waiting: "Add a map"\. .*\nSHIPPED https:\/\/github\.com\/o\/r\/pull\/12$/);
  assert.deepEqual([green.phase, green.merged], ['shipped', true]);
  // GitHub had merged it already: there is nothing left to ask for.
  const merged = resume({ prOverrides: { merged: true, state: 'closed' } });
  assert.match(merged.text, /SHIPPED https:\/\/github\.com\/o\/r\/pull\/12$/);
  assert.deepEqual([merged.phase, merged.asked], ['shipped', []]);
});

test('SHIPPED means merged: what keeps a green PR open is named', (t) => {
  const { repo, state, resume } = shipped(t);
  const refused = (text) => () => { throw Object.assign(new Error('Command failed'), { stderr: `gh: ${text} (HTTP 405)\n` }); };
  const held = resume({ merge: refused('Required status check "CI result" is expected.') });
  assert.match(held.text, /NEEDS CONNOR: CI is green, and GitHub does not merge the PR \(gh: Required status check "CI result" is expected\. \(HTTP 405\)\)\.\nThe PR: https:\/\/github\.com\/o\/r\/pull\/12$/);
  assert.deepEqual([held.phase, held.merged], [undefined, false]);
  // GitHub's own auto-merge was quicker than this one: it is merged all the same.
  const race = {};
  const quicker = resume({ prOverrides: race, merge: () => { race.merged = true; refused('Pull Request is not mergeable')(); } });
  assert.match(quicker.text, /SHIPPED/);
  // Without both lab checks at this head there is no merge, though everything else is done. A
  // skipped run, as a draft has, is none.
  for (const [runs, name] of [
    [[run('CI', 'completed', 'success'), run('lab-checks', 'completed', 'success')], 'lab-gate'],
    [[GREEN[0], run('lab-checks', 'completed', 'skipped')], 'lab-checks'],
  ]) {
    const missing = resume({ runs });
    assert.deepEqual([missing.asked, missing.phase], [[], 'ci']);
    assert.match(missing.text, new RegExp(`\\nThe PR is not merged yet: ${name} has not started at this commit\\. Type \`/lab-resume\` again when its checks have finished\\.$`));
  }
});

test('a PR that may not merge yet becomes a draft, whatever its checks say', (t) => {
  // A change he was never asked about, whose PR an earlier kit opened: he is asked now.
  const { repo, head, state, body, resume } = shipped(t, { lane: 'standard' });
  const unasked = resume();
  assert.deepEqual([unasked.asked, unasked.phase], [[['markDraft', 12]], 'receipt']);
  assert.match(unasked.text, /\nThe PR may not merge yet: it waits for Connor's word: the lab is on trial here .*\.\nIt is a draft now, so GitHub does not merge it\.\nRun `npm run lab -- next`: it asks him\.$/);
  const typed = (...kinds) => writeState(repo.root, 'lab/x', { ...state, approvals: kinds.map((kind) => ({ kind, value: kind, promptSha256: SHA256, at: ISO })) });
  typed('merge');
  assert.match(resume().text, /SHIPPED/);
  // He typed `stop` after the PR went out. Asked again, the draft stays one.
  typed('merge', 'stop');
  const stopped = resume({ runs: [] });
  assert.deepEqual([stopped.asked, stopped.phase], [[['markDraft', 12]], 'receipt']);
  assert.match(stopped.text, /it waits for Connor's word: he typed `stop`\.\n/);
  assert.deepEqual(resume({ prOverrides: { draft: true } }).asked, []);
  const refused = resume({ undo: () => { throw new Error('HTTP 422'); } });
  assert.match(refused.text, /\nGitHub does not make it a draft \(HTTP 422\), so it may still merge by itself\. Tell Connor: "Disable auto-merge" on https:\/\/github\.com\/o\/r\/pull\/12 stops that\.\n/);

  // A lane that was raised after the PR went out: its checks and seats were those of the old one.
  writeState(repo.root, 'lab/x', { ...state, approvals: [{ kind: 'merge', value: 'merge', promptSha256: SHA256, at: ISO }], lane: { ...state.lane, raised: 'critical', effective: 'critical' } });
  const raised = resume();
  assert.deepEqual([raised.asked, raised.phase], [[['markDraft', 12]], 'check']);
  assert.match(raised.text, /it is a critical change now, and was checked and reviewed as a standard one\.\n[^]*Run `npm run lab -- check`, then do what `npm run lab -- next` says\.$/);

  // Commits that went to the PR without `lab pr`: its receipt is for an earlier one.
  typed('merge');
  for (const other of [body.replaceAll(head, 'e'.repeat(40)), body.replace('lab-receipt:v1', 'something else')]) {
    const pushed = resume({ prOverrides: { body: other } });
    assert.deepEqual([pushed.asked, pushed.phase], [[['markDraft', 12]], 'check']);
    assert.match(pushed.text, /it has no receipt for its last commit: something was pushed without `lab pr`\./);
  }
});

test('a PR that conflicts with main goes back to the checks, compared with today\'s main', (t) => {
  const { state, resume } = shipped(t);
  const stuck = resume({ prOverrides: { conflicts: true }, runs: [GREEN[0]] });
  assert.match(stuck.text, /conflicts with main, so GitHub starts no checks for it\.\nRun `git merge origin\/main`, keep what both sides meant, and commit\. Then run `npm run lab -- check`\.$/);
  assert.deepEqual([stuck.phase, stuck.base, stuck.asked], ['check', state.base, []]);
});

test('a PR that is still a draft is taken out of draft, and its checks start', (t) => {
  const { resume } = shipped(t);
  const draft = resume({ prOverrides: { draft: true }, runs: [] });
  assert.deepEqual([draft.asked, draft.phase], [[['markReady', 12]], undefined]);
  assert.match(draft.text, /It is ready now, and its checks are starting\. Type `\/lab-resume` again when its checks have finished\.$/);
  const kept = resume({ prOverrides: { draft: true }, runs: [], ready: () => { throw new Error('HTTP 403'); } });
  assert.match(kept.text, /NEEDS CONNOR: GitHub does not take the PR out of draft \(HTTP 403\)\. He opens https:\/\/github\.com\/o\/r\/pull\/12 and clicks "Ready for review"\.$/);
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

test('a merged PR marks a change as done only when it is that change\'s own', (t) => {
  const { repo, state, resume } = shipped(t);
  const merged = { merged: true, state: 'closed' };
  const elsewhere = { ...merged, headSha: 'f'.repeat(40), endedAt: '2026-12-20T10:00:00Z' };
  // An earlier change's PR, by its number: nothing of the change in progress is touched.
  writeState(repo.root, 'lab/x', { ...state, phase: 'build', startedAt: '2026-12-21T09:00:00Z' });
  const old = resume({ number: 12, prOverrides: elsewhere });
  assert.equal(old.text, 'PR #12 is merged, but it was an earlier change. The one on `lab/x` now is at step build: run `npm run lab -- next`.');
  assert.equal(old.phase, undefined);
  // Merged by hand at another head, after this change began: its own, with or without a number.
  writeState(repo.root, 'lab/x', { ...state, phase: 'build', startedAt: '2026-12-20T09:00:00Z' });
  assert.deepEqual(validate(loadSchema('state'), readState(repo.root, 'lab/x')), []);
  assert.equal(resume({ number: 12, prOverrides: elsewhere }).phase, 'shipped');
  assert.equal(resume({ found: false, last: elsewhere }).phase, 'shipped');
  // What was committed here after the PR is not in main, and nobody would miss it.
  assert.doesNotMatch(resume({ found: false, last: merged }).text, /came after it/);
  repo.write('src/late.ts', 'export const late = 1;\n');
  repo.commit('One more thing');
  assert.match(resume({ found: false, last: { ...merged, endedAt: '2026-12-20T10:00:00Z' } }).text, /is merged\.\n1 commit here came after it and is not in main: tell Connor\.\n/);
});

test('pending CI says to come back; red CI sends the change back to the checks', (t) => {
  const { resume } = shipped(t);
  assert.match(resume({ runs: [run('lab-checks', 'queued')] }).text, /CI is still running, so the PR is not merged yet\. Type `\/lab-resume` again when its checks have finished\.$/);
  const red = resume({ runs: [run('lab-checks', 'completed', 'failure'), run('lab-gate', 'completed', 'success')] });
  assert.match(red.text, /\nCI failed: lab-checks\.\nRead why: `gh run view <id> --log-failed`\. Then fix the cause, commit, and run `npm run lab -- check`\.\nOnly when the change cannot have caused it \(.*\): `npm run lab -- resume --rerun` starts the failed jobs again, once\.$/);
  assert.deepEqual([red.phase, red.asked], ['check', []]);
});

test('failed CI jobs are started again once, at the same commit', (t) => {
  const { repo, head, state, resume } = shipped(t);
  const runs = (attempt, status = 'completed', conclusion = 'failure') => [{ ...run('CI', status, conclusion), id: 77, attempt }, { ...GREEN[0], id: 78, attempt: 1 }, { ...GREEN[1], id: 79, attempt: 1 }];
  // The first look at the red PR has sent the change back to its checks.
  assert.equal(resume({ runs: runs(1) }).phase, 'check');
  writeState(repo.root, 'lab/x', { ...state, phase: 'check' });
  const again = resume({ runs: runs(1), rerun: true });
  assert.match(again.text, /\nThe failed jobs are starting again, this once: CI\. Type `\/lab-resume` again when its checks have finished\.$/);
  assert.deepEqual([again.phase, again.asked], ['ci', [['rerunFailed', 77]]]);
  // While they run, and once they have passed.
  const running = resume({ runs: runs(2, 'in_progress', null), rerun: true });
  assert.deepEqual([running.phase, running.asked], ['ci', []]);
  assert.match(running.text, /CI is still running/);
  assert.deepEqual(resume({ runs: runs(2, 'completed', 'success'), rerun: true }).asked, [['merge', 12, head]]);
  // What fails twice is no chance: it is not started a third time, and nothing offers it.
  const twice = resume({ runs: runs(2), rerun: true });
  assert.match(twice.text, /\nCI failed: CI\. Its failed jobs were started again once already\.\nRead why: .* run `npm run lab -- check`\.$/);
  assert.deepEqual([twice.phase, twice.asked], ['check', []]);
  assert.match(resume({ runs: runs(1), rerun: true, start: () => { throw Object.assign(new Error('Command failed'), { stderr: 'gh: This workflow run cannot be retried (HTTP 403)\n' }); } }).text, /\nNEEDS CONNOR: CI failed, and GitHub does not start its failed jobs again \(.*cannot be retried.*\)\.\nThe PR: https:/);
  // A change that is somewhere else, or a fix that is not pushed yet: nothing is started.
  writeState(repo.root, 'lab/x', { ...state, phase: 'build' });
  assert.deepEqual(resume({ runs: runs(1), rerun: true }).asked, []);
  writeState(repo.root, 'lab/x', { ...state, phase: 'check' });
  repo.write('src/fix.ts', 'export const fix = 1;\n');
  repo.commit('Fix it');
  assert.deepEqual(resume({ runs: runs(1), rerun: true }).asked, [['markDraft', 12]]);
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
  assert.match(resume({ prOverrides: { headSha: 'f'.repeat(40) } }).text, /This folder is not at the PR head\. Run `git pull`/);
  // Pulling does not help where the folder is ahead: what is new here is not in the PR.
  const at = repo.git('rev-parse', 'HEAD~1');
  const ahead = resume({ prOverrides: { headSha: at } });
  assert.match(ahead.text, /\nThe PR may not merge yet: 1 commit here is not in it\.\nIt is a draft now, .*\.\nRun `npm run lab -- check`, then do what `npm run lab -- next` says\.$/);
  assert.deepEqual([ahead.phase, ahead.asked], ['check', [['markDraft', 12]]]);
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
  // That branch holds another kit: nothing of this one reads or writes there.
  repo.git('switch', '-q', 'main');
  const { otherKit, branch, lines } = resumeChange({ root: repo.root, number: 12, project, api: { getPrByNumber: () => ({ number: 12, headRef: 'lab/x', body: '', merged: false }) }, checkout: () => false });
  assert.deepEqual([otherKit, branch, lines], [true, 'lab/x', undefined]);
  assert.throws(() => resume({ number: 99 }), /there is no PR #99/);
  repo.git('switch', '-q', 'main');
  assert.throws(() => resume({ found: false }), /has no open PR and no change in progress/);
});

test('a lost container loses nothing: the state, the brief and the notes come back from the PR', (t) => {
  const { repo, state, briefText, resume } = shipped(t);
  const notes = readNotes(repo.root, 'lab/x');
  rmSync(path.join(repo.root, '.lab', 'work'), { recursive: true, force: true });
  assert.equal(readState(repo.root, 'lab/x'), null);
  const result = resume({ runs: [run('lab-checks', 'queued')] });
  assert.match(result.text, /^PR #12 on `lab\/x`, lane quick \(state rebuilt from the PR\)\.\nHandoff: .*\nCI is still running/);
  const rebuilt = readState(repo.root, 'lab/x');
  assert.deepEqual(validate(loadSchema('state'), rebuilt), []);
  assert.deepEqual(
    [rebuilt.phase, rebuilt.task.text, rebuilt.lane.effective, rebuilt.budget.prSpendUsd, rebuilt.budget.ceilingUsd],
    ['ci', state.task.text, 'quick', 1.25, 3],
  );
  assert.equal(rebuilt.base, state.base, "compared with GitHub's main, not with a local one that lags behind");
  assert.deepEqual(rebuilt.approvals, state.approvals);
  assert.deepEqual(rebuilt.checks, state.checks);
  assert.equal(readFileSync(briefPath(repo.root, 'lab/x'), 'utf8').trim(), briefText.trim());
  assert.equal(readNotes(repo.root, 'lab/x'), notes);
});

test('a bug fix that comes back from its PR keeps the tests that were seen failing', (t) => {
  const seen = [{ file: 'src/cart.test.ts', name: 'multiplies by quantity' }, { file: 'e2e/cart.spec.ts', name: '' }];
  const { repo, resume } = shipped(t, { receiptOverrides: { redTests: seen } });
  rmSync(path.join(repo.root, '.lab', 'work', 'lab'), { recursive: true });
  resume();
  const state = readState(repo.root, 'lab/x');
  assert.deepEqual(redTests(state.checks), seen);
  assert.deepEqual(validate(loadSchema('state'), state), []);
});

test('the spend that comes back from a PR is as sure as the PR says', (t) => {
  const { repo, body, resume } = shipped(t);
  const prices = JSON.parse(readFileSync(new URL('../files/.lab/prices.json', import.meta.url), 'utf8'));
  const transcript = path.join(repo.root, 'transcripts', 'a.jsonl');
  repo.write('transcripts/a.jsonl', '');
  const after = (text) => {
    rmSync(path.join(repo.root, '.lab', 'work'), { recursive: true, force: true });
    resume({ runs: [run('lab-checks', 'queued')], prOverrides: { body: text } });
    meterTranscript(repo.root, 'lab/x', transcript, 's', prices);
    const { meter } = readState(repo.root, 'lab/x');
    return [meter.reliable, meter.why];
  };
  assert.deepEqual(after(body), [true, undefined]);
  const doubtful = (usage) => body.replace(/"reliable":true/, usage);
  assert.notEqual(doubtful('"reliable":false'), body);
  assert.deepEqual(after(doubtful('"reliable":false,"why":"a response has no id"')), [false, 'a response has no id']);
  assert.deepEqual(after(doubtful('"reliable":false')), [false, 'the reason was not recorded'], 'a receipt from before 0.1.9');
  assert.deepEqual(after(body.replace(/<!-- lab-receipt:v1 [\s\S]*?-->/, '')), [false, 'the PR does not say what was spent before this session']);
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
  const bump = { body: 'Bumps lodash from 4.17.20 to 4.17.21.' };
  const refused = /PR #12 was not made by the lab: use `\/lab-review pr 12` for it/;
  assert.throws(() => resume({ prOverrides: bump }), refused);
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work', 'lab', 'x', 'state.json')), false);
  // By its number: refused before the folder is switched to its branch.
  repo.git('switch', '-q', 'main');
  assert.throws(() => resume({ number: 12, prOverrides: bump, checkout: () => assert.fail('nothing is switched') }), refused);
});

test('status: the branch, the lane, the step, the spend and what is waiting', (t) => {
  const { repo, state } = shipped(t);
  const lines = statusLines({ branch: 'lab/x', state: { ...state, pendingCard: { id: 'c', replies: ['go', 'stop'] }, budget: { ceilingUsd: 3, prSpendUsd: 1.25, raisesUsd: [5] } }, notes: readNotes(repo.root, 'lab/x') });
  assert.equal(lines[0], 'Branch `lab/x`, lane quick, step ci.');
  assert.equal(lines[1], 'Spend: PR $1.25 of a $8.00 ceiling.');
  assert.match(lines[3], /^Waiting for Connor: `go`, `stop`$/);
  assert.match(lines[4], /^Last handoff: \S+ \[handoff /);
  assert.match(statusLines({ branch: 'lab/x', state: { ...state, meter: { ...state.meter, reliable: false, why: 'a response has no id' } }, notes: '' })[1], /the meter is not reliable, compare with \/usage: a response has no id\)\.$/);
  assert.deepEqual(statusLines({ branch: 'main', state: null, notes: '' }), ['No change is in progress on `main`.']);
  // A task that waits: `/lab` starts it, but not while another change is in progress here.
  const waiting = (now) => statusLines({ branch: 'lab/x', state: now, notes: '', waiting: 'Add a map' }).at(-1);
  assert.equal(waiting({ ...state, phase: 'build' }), 'A new task waits until this change is merged: "Add a map".');
  for (const done of [null, { ...state, phase: 'shipped' }]) assert.match(waiting(done), /^A new task is waiting: "Add a map"\. Connor /);
  assert.equal(latestHandoff('- 2026 plain note\n'), null);
});
