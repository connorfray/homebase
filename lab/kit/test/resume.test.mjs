// `lab resume` and `lab status`.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { briefPath, ensureBrief } from '../files/.lab/lib/brief.mjs';
import { addNote, readNotes } from '../files/.lab/lib/flow.mjs';
import { prBody } from '../files/.lab/lib/receipt-step.mjs';
import { ciStatus, latestHandoff, resumeChange, splitBody, statusLines } from '../files/.lab/lib/resume.mjs';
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
  const resume = ({ runs = [run('lab-checks', 'completed', 'success')], prOverrides = {}, number, found = true } = {}) => {
    const switched = [];
    const result = resumeChange({
      root: repo.root,
      number,
      project,
      api: { getPrByNumber: (n) => (n === 12 ? pr(prOverrides) : null), findPr: () => (found ? pr(prOverrides) : null), mainRuns: () => runs },
      checkout: (branch) => {
        switched.push(branch);
        repo.git('switch', '-q', branch);
      },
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

test('pending CI says to come back; red CI sends the change back to the checks', (t) => {
  const { resume } = shipped(t);
  assert.match(resume({ runs: [run('lab-checks', 'queued')] }).text, /CI is still running\. Type `\/lab-resume` again when it has finished\.$/);
  const red = resume({ runs: [run('lab-checks', 'completed', 'failure'), run('lab-gate', 'completed', 'success')] });
  assert.match(red.text, /CI failed: lab-checks\.\nRead the failing run/);
  assert.equal(red.phase, 'check');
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
