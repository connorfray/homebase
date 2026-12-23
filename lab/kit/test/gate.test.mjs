import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { judge } from '../files/.lab/lib/diffguard.mjs';
import { decidedRules, gateCommentText, headline, judgeGate } from '../files/.lab/lib/gate.mjs';
import { isGatePath } from '../files/.lab/lib/guard-files.mjs';
import { readRecord, renderRecord } from '../files/.lab/lib/receipt.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';

const schema = (name) =>
  JSON.parse(readFileSync(new URL(`../files/.lab/schemas/${name}.schema.json`, import.meta.url), 'utf8'));
const HEAD = 'a'.repeat(40);
const TREE = 'c'.repeat(40);
const OLD_TREE = 'd'.repeat(40);
const SHA256 = 'b'.repeat(64);
const ISO = '2026-12-19T17:31:36Z';

const check = (overrides = {}) => ({ name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0, testsRun: 12, skipped: 0, tree: TREE, flaky: false, ...overrides });
const seat = (n, overrides = {}) => ({ round: 1, seat: n, model: 'claude-opus-5-5', effort: 'high', via: 'handback', briefSha256: SHA256, reviewedTree: TREE, verdict: 'NO_FINDINGS', ...overrides });
const reply = (kind, value = kind) => ({ kind, value, promptSha256: SHA256, at: ISO });
const changeReceipt = (overrides = {}) => ({
  kind: 'change',
  kitVersion: '0.1.0',
  lane: 'standard',
  head: HEAD,
  tree: TREE,
  reviewMode: 'on',
  checks: [check()],
  flaky: [],
  acceptance: [{ id: 'A1', verdict: 'VERIFIED', evidence: 'test' }],
  scope: { unpredicted: [], growth: 1 },
  reviews: [seat(1)],
  findings: { open: 0, confirmed: 0, fixed: 0, refuted: 0, inconclusive: 0, deferred: 0, accepted: 0, ids: [] },
  redTests: [],
  approvals: [],
  decisions: [],
  hotfix: false,
  outsideReview: { status: 'none' },
  usage: { tokens: { input: 1 }, costUsdEst: 1, byRole: { lead: 1 }, session: 1, pr: 1, outside: 0, reliable: true },
  notVerified: [],
  ...overrides,
});
const ok = (value) => ({ status: 'ok', value });
const facts = (overrides = {}) => ({
  mode: 'enforce',
  reviews: 'on',
  prHead: HEAD,
  headTree: TREE,
  ciLane: 'standard',
  botAuthor: false,
  receipt: ok(changeReceipt()),
  reviewRecord: { status: 'none' },
  diffGuard: (decided) => judge([], 'standard', decided),
  scope: { unpredicted: [], growth: 1 },
  riskPaths: [],
  changedPaths: ['src/cart.ts', 'src/cart.test.ts'],
  kit: 'match',
  workflowsChanged: false,
  actionsPinned: true,
  ...overrides,
});
const verdictOf = (overrides) => judgeGate(facts(overrides)).comment.verdict;
const failsOf = (overrides) => judgeGate(facts(overrides)).fails.join('\n');

test('a clean standard change passes, and the comment fits its schema', () => {
  const result = judgeGate(facts());
  assert.deepEqual([result.comment.verdict, result.fails, result.warnings, result.exitCode], ['PASS', [], [], 0]);
  assert.deepEqual(validate(schema('gate-comment'), result.comment), []);
  assert.deepEqual([result.comment.seatsOnHead, result.comment.receiptLane, result.comment.ciLane], [true, 'standard', 'standard']);
  assert.deepEqual(validate(schema('verdict-file'), { ...result.comment, receipt: changeReceipt() }), []);
});

test('the receipt must be for the PR head and its tree', () => {
  assert.match(failsOf({ prHead: 'e'.repeat(40) }), /another commit than the PR head/);
  assert.match(failsOf({ headTree: OLD_TREE }), /not the tree of the PR head/);
  assert.match(failsOf({ receipt: ok(changeReceipt({ checks: [check({ tree: OLD_TREE })] })) }), /ran on another tree/);
  assert.match(failsOf({ receipt: ok(changeReceipt({ checks: [check({ exit: 1, failKind: 'assertion' })] })) }), /failed checks: unit/);
  assert.equal(verdictOf({ receipt: ok(changeReceipt({ checks: [check(), check({ name: 'e2e', exit: 1, flaky: true })], flaky: ['cart > adds'] })) }), 'PASS-WITH-WARNINGS');
});

test("main's lane may not be above the receipt's", () => {
  assert.match(failsOf({ ciLane: 'critical' }), /main's rules make this a critical change, above the receipt's standard/);
  // A receipt that claims a higher lane than needed is fine.
  assert.equal(verdictOf({ ciLane: 'quick', diffGuard: (d) => judge([], 'quick', d) }), 'PASS');
  const critical = changeReceipt({ lane: 'critical', reviews: [seat(1), seat(2)] });
  assert.equal(verdictOf({ ciLane: 'critical', receipt: ok(critical) }), 'PASS');
});

test('seats: every required seat must have reviewed the head tree', () => {
  const critical = (reviews, extra = {}) => ({ ciLane: 'critical', receipt: ok(changeReceipt({ lane: 'critical', reviews, ...extra })) });
  assert.match(failsOf(critical([seat(1)])), /1 of 2 review seats are on the head tree/);
  assert.match(failsOf(critical([seat(1), seat(2, { reviewedTree: OLD_TREE })])), /1 of 2/);
  assert.match(failsOf(critical([seat(1), seat(2, { verdict: 'INCOMPLETE' })])), /1 of 2/);
  assert.match(failsOf({ receipt: ok(changeReceipt({ reviews: [] })) }), /0 of 1/);
  assert.equal(judgeGate(facts(critical([seat(1), seat(2)]))).comment.seatsOnHead, true);
  // Docs and quick changes need none.
  const quick = judgeGate(facts({ ciLane: 'quick', receipt: ok(changeReceipt({ lane: 'quick', reviews: [] })), diffGuard: (d) => judge([], 'quick', d) }));
  assert.deepEqual([quick.comment.verdict, quick.comment.seatsOnHead], ['PASS', false]);
});

test('seats: a lane that Connor raised above main\'s needs its own number', () => {
  const raised = (reviews) => ok(changeReceipt({ lane: 'critical', reviews }));
  assert.match(failsOf({ receipt: raised([seat(1)]) }), /1 of 2 review seats are on the head tree/);
  assert.equal(verdictOf({ receipt: raised([seat(1), seat(2)]) }), 'PASS');
});

test('seats: a small change after the last review is shown, a large one fails', () => {
  const after = (lines) => ok(changeReceipt({ reviews: [seat(1, { reviewedTree: OLD_TREE })], unreviewedDelta: { files: ['src/cart.test.ts'], lines } }));
  const small = judgeGate(facts({ receipt: after(40) }));
  assert.equal(small.comment.verdict, 'PASS-WITH-WARNINGS');
  assert.deepEqual(small.comment.unreviewedDelta, { files: ['src/cart.test.ts'], lines: 40 });
  assert.match(small.warnings.join('\n'), /40 lines in 1 files changed after the last review/);
  assert.match(failsOf({ receipt: after(41) }), /0 of 1 review seats/);
  // A delta does not stand in for a seat that never reviewed anything.
  const none = ok(changeReceipt({ reviews: [], unreviewedDelta: { files: [], lines: 1 } }));
  assert.match(failsOf({ receipt: none }), /0 of 1 review seats/);
  // Nor do seats of an earlier round, or one that ended without a report.
  const unreviewedDelta = { files: ['src/cart.ts'], lines: 2 };
  const last = (...reviews) => ({ ciLane: 'critical', receipt: ok(changeReceipt({ lane: 'critical', reviews, unreviewedDelta })) });
  const [before, after2] = ['e'.repeat(40), OLD_TREE];
  assert.match(failsOf(last(seat(1, { reviewedTree: before }), seat(1, { round: 2, reviewedTree: after2 }))), /0 of 2 review seats/);
  assert.match(failsOf(last(seat(1, { reviewedTree: after2 }), seat(2, { reviewedTree: after2, verdict: 'INCOMPLETE' }))), /0 of 2 review seats/);
  assert.equal(verdictOf(last(seat(1, { reviewedTree: after2 }), seat(2, { reviewedTree: after2 }))), 'PASS-WITH-WARNINGS');
});

test('with reviews off, or for a hotfix, missing seats warn instead of failing', () => {
  const noSeats = ok(changeReceipt({ reviews: [], reviewMode: 'off' }));
  const off = judgeGate(facts({ reviews: 'off', receipt: noSeats }));
  assert.equal(off.comment.verdict, 'PASS-WITH-WARNINGS');
  assert.match(off.warnings.join('\n'), /reviews are off: 0 of 1/);
  // The receipt cannot switch reviews off by itself: main decides.
  assert.match(failsOf({ reviews: 'on', receipt: ok(changeReceipt({ reviews: [], reviewMode: 'on' })) }), /0 of 1/);
  assert.match(failsOf({ reviews: 'on', receipt: noSeats }), /0 of 1 review seats/, 'a receipt claiming reviews are off');
  const hotfix = judgeGate(facts({ receipt: ok(changeReceipt({ reviews: [], hotfix: true })) }));
  assert.equal(hotfix.comment.verdict, 'PASS-WITH-WARNINGS');
  assert.match(hotfix.warnings.join('\n'), /hotfix: 0 of 1.*due within 48 hours/);
});

test('lab, CI and Claude settings files need a recorded `gate change`', () => {
  const changedPaths = ['.lab/project.json', 'src/a.ts'];
  assert.match(failsOf({ changedPaths }), /changed without `gate change`: \.lab\/project\.json/);
  assert.equal(verdictOf({ changedPaths, receipt: ok(changeReceipt({ approvals: [reply('gate change')] })) }), 'PASS');
  // Another reply, or a look-alike, does not count.
  assert.match(failsOf({ changedPaths, receipt: ok(changeReceipt({ approvals: [reply('go'), reply('stop', 'gate change')] })) }), /without `gate change`/);
  for (const path of ['.github/workflows/ci.yml', '.claude/settings.json', 'app/.claude/skills/x/SKILL.md', '.mcp.json', 'CLAUDE.md', 'app/AGENTS.md', '.LAB/rules.json']) {
    assert.equal(isGatePath(path), true, path);
  }
  for (const path of ['.lab/work/lab/x/state.json', '.lab/tmp/x', 'src/claude.ts', 'docs/lab/pitfalls.md']) {
    assert.equal(isGatePath(path), false, path);
  }
});

test('diff-guard items stay open until Connor decides them', () => {
  const items = [{ rule: 'only' }, { rule: 'skip' }, { rule: 'as-any' }];
  const diffGuard = (decided) => judge(items, 'standard', decided);
  assert.match(failsOf({ diffGuard }), /diff-guard items need Connor's `diff-guard ok`: only, skip, as-any/);
  const some = ok(changeReceipt({ approvals: [reply('diff-guard ok', 'diff-guard ok only,skip the suite is being rewritten')] }));
  assert.match(failsOf({ diffGuard, receipt: some }), /`diff-guard ok`: as-any$/);
  const all = ok(changeReceipt({ approvals: [reply('diff-guard ok', 'diff-guard ok only,skip rewriting'), reply('diff-guard ok', 'diff-guard ok as-any typed later in #9')] }));
  const result = judgeGate(facts({ diffGuard, receipt: all }));
  assert.equal(result.comment.verdict, 'PASS-WITH-WARNINGS');
  assert.deepEqual(result.comment.diffGuard, { fail: ['only'], warn: ['skip', 'as-any'], decided: ['only', 'skip', 'as-any'] });
  assert.deepEqual(decidedRules([reply('go', 'diff-guard ok only x'), reply('diff-guard ok', 'diff-guard ok only')]), [], 'the reply needs its kind and a reason');
});

test('open findings, kit changes and unpinned actions fail', () => {
  const findings = { ...changeReceipt().findings, open: 1, ids: ['R1-1-1'] };
  assert.match(failsOf({ receipt: ok(changeReceipt({ findings })) }), /findings are still open/);
  assert.match(failsOf({ receipt: ok(changeReceipt({ findings: { ...findings, open: 0, confirmed: 1 } })) }), /findings are still open or confirmed/);
  assert.equal(verdictOf({ receipt: ok(changeReceipt({ findings: { ...findings, open: 0, fixed: 1 } })) }), 'PASS');
  assert.match(failsOf({ kit: 'modified' }), /kit files differ from the release/);
  assert.equal(verdictOf({ kit: 'drift' }), 'PASS-WITH-WARNINGS');
  assert.match(failsOf({ actionsPinned: false }), /not pinned to a full commit SHA/);
});

test('warnings are shown and do not fail', () => {
  const result = judgeGate(facts({
    workflowsChanged: true,
    scope: { unpredicted: ['src/extra.ts'], growth: 2.5 },
    receipt: ok(changeReceipt({ notVerified: ['A2'], outsideReview: { status: 'UNVERIFIED' }, usage: { ...changeReceipt().usage, reliable: false } })),
  }));
  assert.equal(result.comment.verdict, 'PASS-WITH-WARNINGS');
  const text = result.warnings.join('\n');
  for (const part of [/workflow files changed/, /did not predict: src\/extra\.ts/, /2\.5 times the predicted size/, /not verified: A2/, /outside review is UNVERIFIED/, /cost meter was unreliable/]) {
    assert.match(text, part);
  }
});

test('a receipt that cannot be read is never a pass', () => {
  assert.match(failsOf({ receipt: { status: 'many', errors: ['2 lab-receipt:v1 records'] } }), /cannot be trusted \(2 lab-receipt:v1 records\)/);
  assert.match(failsOf({ receipt: { status: 'invalid', errors: ['/: unknown key "gateChange"'] } }), /cannot be trusted/);
  // End to end with the record reader: a forged extra key makes the whole receipt invalid.
  const body = renderRecord('receipt', { ...changeReceipt(), gateChange: true });
  assert.equal(judgeGate(facts({ receipt: readRecord('receipt', body, schema('receipt')) })).comment.verdict, 'FAIL');
});

test('a PR without a receipt: NO-RECEIPT for light lanes and bots, a review for the rest', () => {
  const none = { receipt: { status: 'none' } };
  const laneFacts = (ciLane, extra = {}) => ({ ...none, ciLane, diffGuard: (d) => judge([], ciLane, d), ...extra });
  for (const lane of ['docs', 'quick']) {
    const result = judgeGate(facts(laneFacts(lane)));
    assert.deepEqual([result.comment.verdict, result.comment.receiptLane, result.exitCode], ['NO-RECEIPT', null, 0]);
  }
  assert.equal(verdictOf(laneFacts('standard', { botAuthor: true })), 'NO-RECEIPT');
  assert.match(failsOf(laneFacts('standard')), /no receipt and its lane needs a review: type `\/lab-review pr <number>`/);
  assert.match(failsOf(laneFacts('critical', { botAuthor: true })), /needs a review/);
  // A review record for this head with PASS is accepted; another head or FINDINGS is not.
  const record = (overrides = {}) => ok({ target: 'pr', head: HEAD, tree: TREE, seats: 2, verdict: 'PASS', findings: { open: 0, confirmed: 0, fixed: 0, ids: [] }, ...overrides });
  const reviewed = judgeGate(facts(laneFacts('critical', { reviewRecord: record() })));
  assert.deepEqual([reviewed.comment.verdict, reviewed.comment.seatsOnHead], ['NO-RECEIPT', true]);
  assert.match(failsOf(laneFacts('critical', { reviewRecord: record({ head: 'e'.repeat(40) }) })), /needs a review/);
  assert.match(failsOf(laneFacts('critical', { reviewRecord: record({ verdict: 'FINDINGS' }) })), /needs a review/);
  assert.match(failsOf(laneFacts('critical', { reviewRecord: { status: 'many' } })), /needs a review/);
  // Diff-guard still applies to it.
  const guarded = laneFacts('quick', { diffGuard: (d) => judge([{ rule: 'only' }], 'quick', d) });
  assert.match(failsOf(guarded), /diff-guard items need Connor/);
});

test('a PR without a receipt may not change lab, CI or Claude settings files, reviewed or not', () => {
  const record = ok({ target: 'pr', head: HEAD, tree: TREE, seats: 2, verdict: 'PASS', findings: { open: 0, confirmed: 0, fixed: 0, ids: [] } });
  const none = (ciLane, extra = {}) => facts({ receipt: { status: 'none' }, ciLane, diffGuard: (d) => judge([], ciLane, d), ...extra });
  for (const path of ['.github/workflows/lab-gate.yml', '.lab/rules.json', '.claude/settings.json', 'CLAUDE.md']) {
    // With a PASS review record for this head, in enforce mode.
    const reviewed = judgeGate(none('critical', { reviewRecord: record, changedPaths: [path, 'src/a.ts'] }));
    assert.deepEqual([reviewed.comment.verdict, reviewed.exitCode], ['FAIL', 1], path);
    assert.match(reviewed.fails.join('\n'), /changed in a PR with no receipt: \S+\. Make this change through the lab, where Connor can type `gate change`/);
    // In a light lane, which needs no review, and from a bot.
    assert.equal(judgeGate(none('quick', { changedPaths: [path] })).comment.verdict, 'FAIL', path);
    assert.equal(judgeGate(none('standard', { botAuthor: true, changedPaths: [path] })).comment.verdict, 'FAIL', path);
  }
  // A kit file is caught by the kit check as well.
  const kitFile = judgeGate(none('critical', { reviewRecord: record, changedPaths: ['.lab/lib/guard.mjs'], kit: 'modified' }));
  assert.match(kitFile.fails.join('\n'), /kit files differ from the release/);
  // Other files are as before: NO-RECEIPT, and green.
  const plain = judgeGate(none('critical', { reviewRecord: record, changedPaths: ['src/a.ts', '.lab/work/lab/x/notes.md'] }));
  assert.deepEqual([plain.comment.verdict, plain.exitCode, plain.fails], ['NO-RECEIPT', 0, []]);
});

test('a kit PR passes on its kit receipt alone, and fails when the check does not hold', () => {
  const kit = ok({ kind: 'kit-update', kitVersion: '0.1.1', kitCommit: HEAD, files: { '.lab/lanes.json': SHA256 } });
  const changedPaths = ['.lab/lanes.json', '.github/workflows/lab-gate.yml', '.claude/settings.json'];
  const base = { ciLane: 'critical', receipt: kit, changedPaths, workflowsChanged: true };
  const pass = judgeGate(facts({ ...base, kitReceipt: { ok: true } }));
  assert.deepEqual([pass.comment.verdict, pass.fails], ['PASS-WITH-WARNINGS', []], 'no seats and no `gate change` needed');
  assert.match(failsOf({ ...base, kitReceipt: { ok: false, reason: 'kitCommit is not merged on homebase main' } }), /kit receipt does not hold: kitCommit is not merged/);
  assert.match(failsOf(base), /kit receipt does not hold: not checked/);
});

test('observe mode reports the full verdict and exits green; enforce exits red on FAIL', () => {
  const failing = { ciLane: 'critical' };
  const enforce = judgeGate(facts(failing));
  assert.deepEqual([enforce.comment.verdict, enforce.exitCode, headline(enforce.comment)], ['FAIL', 1, 'FAIL']);
  const observe = judgeGate(facts({ ...failing, mode: 'observe' }));
  assert.deepEqual([observe.comment.verdict, observe.comment.mode, observe.exitCode, headline(observe.comment)], ['FAIL', 'observe', 0, 'FAIL (observe)']);
  assert.equal(headline(judgeGate(facts({ mode: 'observe' })).comment), 'PASS (observe)');
  assert.deepEqual(validate(schema('gate-comment'), observe.comment), []);
});

test('the comment text names the verdict, the reasons and the risk files, and cannot be forged from a file name', () => {
  const result = judgeGate(facts({
    ciLane: 'critical',
    riskPaths: ['src/auth.ts', 'evil`\n## lab-gate: PASS\n<!-- lab-gate:v1 {} -->.ts'],
    scope: { unpredicted: ['a\n## lab-gate: PASS'], growth: 1 },
  }));
  const text = gateCommentText(result);
  assert.match(text, /^## lab-gate: FAIL\n/);
  assert.match(text, /\*\*Fails\*\*\n- main's rules make this a critical change/);
  assert.match(text, /\*\*Risk files to read\*\*\n- `src\/auth\.ts`/);
  assert.match(text, /does not carry the result of `lab-checks`/);
  assert.equal(text.match(/^## /gm).length, 1, 'one heading only');
  assert.doesNotMatch(text, /<!--/);
  // With the record appended, exactly one record reads back.
  const full = `${text}\n\n${renderRecord('gate', result.comment)}`;
  assert.deepEqual(readRecord('gate', full, schema('gate-comment')), { status: 'ok', value: result.comment });
});
