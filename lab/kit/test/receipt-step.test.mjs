// `lab receipt` and `lab pr`: the receipt built from the state, and the hand-over to
// GitHub through a stand-in API.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { ensureBrief } from '../files/.lab/lib/brief.mjs';
import { addNote } from '../files/.lab/lib/flow.mjs';
import { judgeGate } from '../files/.lab/lib/gate.mjs';
import { judge } from '../files/.lab/lib/diffguard.mjs';
import { readRecord } from '../files/.lab/lib/receipt.mjs';
import { autoMerge, buildReceipt, prTitle, shipPr } from '../files/.lab/lib/receipt-step.mjs';
import { readState, updateState, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const readJson = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const lanes = readJson('../files/.lab/lanes.json');
const receiptSchema = readJson('../files/.lab/schemas/receipt.schema.json');
const SHA256 = 'b'.repeat(64);
const ISO = '2026-12-19T17:31:36Z';
const projectWith = (overrides = {}) => ({
  commands: {}, extraRiskGlobs: [], oneWayDoorGlobs: [], trustBoundaryGlobs: [], contractGlobs: [], ignoreForSize: [],
  regressionDir: 'test/regression', githubPlan: 'pro', gateMode: 'enforce', reviews: 'on',
  outsideReview: { providers: [], tiers: [], mode: 'off', spotRate: 0 },
  budgets: {
    docs: { targetUsd: 0.4, ceilingUsd: 1.5 }, quick: { targetUsd: 0.85, ceilingUsd: 3 },
    standard: { targetUsd: 3.55, ceilingUsd: 10 }, critical: { targetUsd: 7.7, ceilingUsd: 22 },
  },
  deploy: { mode: 'none' },
  ...overrides,
});

// A change whose checks passed on the head tree, with a filled-in brief.
function ready(t, { lane = 'quick', project = projectWith(), files = { 'src/cart.ts': 'export const total = () => 6;\n' } } = {}) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n');
  repo.write('.lab/project.json', `${JSON.stringify(project)}\n`);
  const base = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  for (const [file, content] of Object.entries(files)) repo.write(file, content);
  repo.commit('Add the cart total');
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  const state = {
    base, phase: 'receipt',
    lane: { predicted: lane, computed: lane, labeled: null, raised: null, effective: lane, reasons: [] },
    task: { text: 'add a cart total [skip ci]\n\nMultiply by quantity.', promptSha256: SHA256 },
    approvals: [], decisions: [],
    checks: [
      { name: 'secrets', cmd: 'lab check secrets', failKind: 'none', exit: 0, testsRun: 0, skipped: 0, tree, flaky: false },
      { name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0, testsRun: 4, skipped: 0, tree, flaky: false },
    ],
    acceptance: [], reviews: [],
    meter: { tokens: { input: 10 }, costUsdEst: 0.6, reliable: true, contextPeak: 100, transcripts: {} },
    budget: { ceilingUsd: project.budgets[lane].ceilingUsd, prSpendUsd: 0.6, raisesUsd: [] },
    canaries: {}, outsideText: [],
  };
  writeState(repo.root, 'lab/x', state);
  const briefFile = ensureBrief(repo.root, 'lab/x', state);
  const briefText = readFileSync(briefFile, 'utf8').replace('Paths:\n- TODO', 'Paths:\n- src/cart.ts').replace('Counted lines: TODO', 'Counted lines: 1');
  const change = () => ({ root: repo.root, branch: 'lab/x', state: readState(repo.root, 'lab/x'), lanes, project });
  const build = () => buildReceipt({ ...change(), lock: null, briefText });
  // A stand-in for GitHub that records what was asked of it.
  const calls = [];
  const prs = new Map();
  const api = {
    findPr: (branch) => prs.get(branch) ?? null,
    createDraft: ({ title, body, head }) => {
      const pr = { number: 9, url: 'https://github.com/o/r/pull/9', draft: true };
      prs.set(head, pr);
      calls.push(['createDraft', title, body]);
      return pr;
    },
    updateBody: (number, body) => calls.push(['updateBody', number, body]),
    markReady: (number) => calls.push(['markReady', number]),
    enableAutoMerge: (number) => calls.push(['enableAutoMerge', number]),
  };
  const ship = (options = {}) => shipPr({ change: change(), lock: null, briefText, draft: false, hasHandoff: true, api, push: (branch) => calls.push(['push', branch]), ...options });
  return { repo, tree, base, change, build, briefText, ship, calls, project, api };
}
const seat = (tree, n, verdict = 'NO_FINDINGS') => ({ round: 1, seat: n, model: 'claude-opus-5-5', effort: 'high', via: 'handback', briefSha256: SHA256, reviewedTree: tree, verdict });

test('a receipt is built from the state for the head tree, and the gate accepts it', (t) => {
  const { repo, tree, build } = ready(t);
  const { receipt, problems } = build();
  assert.equal(problems, undefined);
  assert.deepEqual([receipt.kind, receipt.lane, receipt.head, receipt.tree], ['change', 'quick', repo.git('rev-parse', 'HEAD'), tree]);
  assert.deepEqual(receipt.checks.map((c) => c.name), ['secrets', 'unit']);
  assert.deepEqual(receipt.scope, { unpredicted: [], growth: 1 });
  assert.deepEqual([receipt.usage.pr, receipt.usage.reliable, receipt.hotfix, receipt.reviewMode], [0.6, true, false, 'on']);
  // The gate, given the same facts, passes it.
  const verdict = judgeGate({
    mode: 'enforce', reviews: 'on', prHead: receipt.head, headTree: tree, ciLane: 'quick', botAuthor: false,
    receipt: { status: 'ok', value: receipt }, reviewRecord: { status: 'none' }, diffGuard: (d) => judge([], 'quick', d),
    scope: receipt.scope, riskPaths: [], changedPaths: ['src/cart.ts'], kit: 'match', workflowsChanged: false, actionsPinned: true,
  });
  assert.equal(verdict.comment.verdict, 'PASS');
});

test('the receipt is refused while the state does not support it', (t) => {
  const { repo, tree, build } = ready(t, { lane: 'standard' });
  const problemsOf = () => (build().problems ?? []).join('\n');
  assert.match(problemsOf(), /0 of 1 review seats are on this tree/);
  updateState(repo.root, 'lab/x', (s) => { s.reviews.push(seat(tree, 1)); });
  assert.equal(problemsOf(), '');

  updateState(repo.root, 'lab/x', (s) => { s.checks[1].exit = 1; s.checks[1].failKind = 'assertion'; });
  assert.match(problemsOf(), /checks failed on this tree: unit/);
  updateState(repo.root, 'lab/x', (s) => { s.checks[1].flaky = true; });
  assert.equal(problemsOf(), '', 'a flaky check is reported, not blocking');
  assert.deepEqual(build().receipt.flaky, ['unit']);

  updateState(repo.root, 'lab/x', (s) => { s.pendingCard = { id: 'c', replies: ['go'] }; });
  assert.match(problemsOf(), /a card is waiting for Connor/);
  updateState(repo.root, 'lab/x', (s) => { delete s.pendingCard; s.budget.prSpendUsd = 10; });
  assert.match(problemsOf(), /at its spending ceiling/);
  updateState(repo.root, 'lab/x', (s) => { s.budget.raisesUsd.push(5); });
  assert.equal(problemsOf(), '');

  repo.write('src/more.ts', 'x\n');
  assert.match(problemsOf(), /uncommitted changes/);
  repo.commit('more');
  assert.match(problemsOf(), /no check has passed on this tree/);
});

test('a small change after the last review is recorded as an unreviewed delta; a large one is refused', (t) => {
  const { repo, tree, build } = ready(t, { lane: 'standard' });
  updateState(repo.root, 'lab/x', (s) => { s.reviews.push(seat(tree, 1)); });
  repo.write('src/cart.test.ts', "it('x', () => expect(1).toBe(1));\n");
  repo.commit('A test');
  const next = repo.git('rev-parse', 'HEAD^{tree}');
  updateState(repo.root, 'lab/x', (s) => { s.checks = s.checks.map((c) => ({ ...c, tree: next })); });
  const { receipt } = build();
  assert.deepEqual(receipt.unreviewedDelta, { files: ['src/cart.test.ts'], lines: 1 });
  repo.write('src/big.ts', 'export const x = 1;\n'.repeat(41));
  repo.commit('A lot more');
  const big = repo.git('rev-parse', 'HEAD^{tree}');
  updateState(repo.root, 'lab/x', (s) => { s.checks = s.checks.map((c) => ({ ...c, tree: big })); });
  assert.match(build().problems.join('\n'), /0 of 1 review seats are on this tree/);
});

test('scope: files the brief did not predict, and growth against its line count', (t) => {
  const { build } = ready(t, { files: { 'src/cart.ts': 'a\nb\nc\n', 'src/extra.ts': 'x\n', 'package-lock.json': '{}\n'.repeat(50) }, lane: 'standard', project: projectWith({ reviews: 'off' }) });
  const { receipt } = build();
  assert.deepEqual(receipt.scope.unpredicted.sort(), ['package-lock.json', 'src/extra.ts']);
  assert.equal(receipt.scope.growth, 4, '4 counted lines against 1 predicted; the lockfile is not counted');
});

test('pr --draft pushes the branch and opens the draft with the brief, the spend and the notes', (t) => {
  const { repo, ship, calls } = ready(t);
  addNote(repo.root, 'lab/x', 'tried reduce; switched to a loop');
  const first = ship({ draft: true });
  assert.deepEqual(first, { ok: true, lines: ['Draft PR: https://github.com/o/r/pull/9'] });
  assert.deepEqual(calls.map((c) => c[0]), ['push', 'createDraft']);
  const [, title, body] = calls[1];
  assert.equal(title, 'Add a cart total', 'the skip-ci marker is not carried into the title');
  assert.match(body, /^# Brief\n/);
  assert.match(body, /## Spend\n\nPR so far: \$0\.60 \(estimated list price\)\./);
  assert.match(body, /## Notes\n\nAppend-only\. What was tried, what failed and why\.\n\n- \S+ tried reduce; switched to a loop/);
  assert.equal(readRecord('receipt', body, receiptSchema).status, 'none', 'a draft has no receipt yet');
  // Again: the same PR is updated, not a second one opened.
  ship({ draft: true });
  assert.deepEqual(calls.slice(2).map((c) => c[0]), ['push', 'updateBody']);
});

test('pr writes the receipt into the body, marks the PR ready and turns on auto-merge for a quick change', (t) => {
  const { build, ship, calls } = ready(t);
  const result = ship();
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.deepEqual(calls.map((c) => c[0]), ['push', 'createDraft', 'markReady', 'enableAutoMerge']);
  assert.deepEqual(readRecord('receipt', calls[1][2], receiptSchema), { status: 'ok', value: build().receipt });
  assert.deepEqual(result.lines, [
    'PR ready: https://github.com/o/r/pull/9',
    'Auto-merge is on: GitHub merges it once the required checks pass.',
    'Type `/clear`. When CI finishes, type `/lab-resume`.',
  ]);
  assert.equal(result.phase, 'ci');
});

test('pr refuses without a receipt or without a handoff note, and touches nothing', (t) => {
  const { repo, ship, calls } = ready(t);
  const noNote = ship({ hasHandoff: false });
  assert.equal(noNote.ok, false);
  assert.match(noNote.lines.join('\n'), /Save a handoff note for this head first/);
  updateState(repo.root, 'lab/x', (s) => { s.checks = []; });
  const noReceipt = ship();
  assert.equal(noReceipt.ok, false);
  assert.match(noReceipt.lines.join('\n'), /^The receipt cannot be written yet:\n- no check has passed on this tree/);
  assert.deepEqual(calls, []);
});

test('auto-merge: who qualifies, and who waits for Connor\'s click', (t) => {
  const { build, change, project } = ready(t);
  const { receipt, files } = build();
  const decide = (overrides = {}, proj = project, changed = files, state = change().state) =>
    autoMerge({ state, project: proj, receipt: { ...receipt, ...overrides }, files: changed });
  assert.deepEqual(decide(), { auto: true });
  assert.match(decide({ hotfix: true }).why, /hotfix/);
  assert.match(decide({}, project, [{ path: '.lab/project.json' }]).why, /lab, CI or Claude settings files \(\.lab\/project\.json\)/);
  assert.match(decide({}, project, [{ path: '.github/workflows/ci.yml' }]).why, /settings files/);
  for (const kind of ['diff-guard ok', 'budget', 'gate change']) {
    assert.match(decide({ approvals: [{ kind, value: kind, promptSha256: SHA256, at: ISO }] }).why, /a stop Connor answered/);
  }
  assert.deepEqual(decide({ approvals: [{ kind: 'go', value: 'go', promptSha256: SHA256, at: ISO }] }), { auto: true });
  assert.match(decide({}, project, files, { ...change().state, pendingCard: { id: 'c', replies: ['go'] } }).why, /a card is waiting/);
  // Stage 1 (reviews off or the gate observing): only docs and quick changes.
  const stageOne = projectWith({ reviews: 'off', gateMode: 'observe' });
  assert.deepEqual(decide({ lane: 'docs' }, stageOne), { auto: true });
  assert.deepEqual(decide({ lane: 'quick' }, stageOne), { auto: true });
  assert.match(decide({ lane: 'standard' }, stageOne).why, /a standard change waits for Connor/);
  assert.match(decide({ lane: 'critical' }, projectWith({ gateMode: 'observe' })).why, /critical change waits/);
  // Stage 2 (reviews on, gate enforcing): every lane.
  assert.deepEqual(decide({ lane: 'critical' }), { auto: true });
});

test('a change that waits for Connor is marked ready without auto-merge, and says why', (t) => {
  const { ship, calls } = ready(t, { lane: 'standard', project: projectWith({ reviews: 'off', gateMode: 'observe' }) });
  const result = ship();
  assert.deepEqual(calls.map((c) => c[0]), ['push', 'createDraft', 'markReady']);
  assert.match(result.lines[1], /^This PR waits for Connor's merge click: with reviews off or the gate observing, a standard change waits for Connor\.$/);
});

// What `gh` throws when GitHub, or the cloud proxy in front of it, refuses a call.
const refused = (text) => () => {
  throw Object.assign(new Error('Command failed: gh pr ready 9 --repo o/r'), { stderr: Buffer.from(`\n${text}\nmore detail\n`) });
};

test('pr goes on when marking the PR ready is refused, as in a cloud session, and says what is left for Connor', (t) => {
  const { ship, calls, api } = ready(t);
  const result = ship({ api: { ...api, markReady: refused('GraphQL: blocked by the proxy'), enableAutoMerge: () => assert.fail('a draft cannot be set to auto-merge') } });
  assert.deepEqual(calls.map((c) => c[0]), ['push', 'createDraft'], 'the branch is pushed and the body has its receipt');
  assert.deepEqual([result.ok, result.phase], [true, 'ci'], 'the phase is still recorded');
  assert.deepEqual(result.lines, [
    'PR pushed with its receipt, still a draft: https://github.com/o/r/pull/9',
    'The script could not mark it ready (GraphQL: blocked by the proxy).',
    'Connor does it by hand: open the PR and click "Ready for review", then "Enable auto-merge" with squash.',
    'Type `/clear`. When CI finishes, type `/lab-resume`.',
  ]);
  // A change that waits for Connor's click anyway is told only about the first step.
  const waiting = ready(t, { lane: 'standard', project: projectWith({ reviews: 'off', gateMode: 'observe' }) });
  const lines = waiting.ship({ api: { ...waiting.api, markReady: refused('HTTP 403') } }).lines;
  assert.equal(lines[2], 'Connor does it by hand: open the PR and click "Ready for review".');
  assert.match(lines[3], /^This PR waits for Connor's merge click: /);
});

test('pr goes on when auto-merge is refused, on the laptop too', (t) => {
  const { ship, calls, api } = ready(t);
  const result = ship({ api: { ...api, enableAutoMerge: refused('GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)') } });
  assert.deepEqual(calls.map((c) => c[0]), ['push', 'createDraft', 'markReady']);
  assert.deepEqual([result.ok, result.phase], [true, 'ci']);
  assert.deepEqual(result.lines, [
    'PR ready: https://github.com/o/r/pull/9',
    'The script could not turn on auto-merge (GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)).',
    'Connor does it by hand: on the PR, click "Enable auto-merge" with squash, or merge it once the required checks pass.',
    'Type `/clear`. When CI finishes, type `/lab-resume`.',
  ]);
  // An error with no stderr still gives a reason.
  const bare = ship({ api: { ...api, enableAutoMerge: () => { throw new Error('spawnSync gh ENOENT'); } } });
  assert.match(bare.lines[1], /could not turn on auto-merge \(spawnSync gh ENOENT\)/);
});

test('prTitle: the first line of the task, capitalized, without skip-ci markers', () => {
  const title = (text) => prTitle({ task: { text } });
  assert.equal(title('fix the cart total\n\nmore'), 'Fix the cart total');
  assert.equal(title('update docs [ci skip] [skip actions]'), 'Update docs');
  assert.ok(title('x'.repeat(200)).length <= 70);
});

test('command line: next at the receipt step, `lab receipt`, and a repository that is not on GitHub', (t) => {
  const { repo } = ready(t);
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const lab = (...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], { cwd: repo.root, env, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const step = lab('next');
  assert.match(step.out, /^Step 8, receipt \(lane quick\)\. The checks are done\.\n1\. Save a handoff note: /);
  assert.match(step.out, /2\. Run `npm run lab -- pr`\./);
  assert.match(lab('receipt').out, /^Receipt for [0-9a-f]{12}: lane quick, 2 checks, 0 review seats, 0 findings\.\n/);
  const pr = lab('pr');
  assert.equal(pr.code, 1);
  assert.match(pr.err, /origin is not a GitHub repository/);
  updateState(repo.root, 'lab/x', (s) => { s.phase = 'ci'; });
  assert.equal(lab('next').out, 'The PR is ready and CI is running.\nType `/clear`. When CI finishes, type `/lab-resume`.\n');
});
