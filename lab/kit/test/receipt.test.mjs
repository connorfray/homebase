import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { digestText, readRecord, renderRecord, upsertRecord } from '../files/.lab/lib/receipt.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';

const schema = (name) =>
  JSON.parse(readFileSync(new URL(`../files/.lab/schemas/${name}.schema.json`, import.meta.url), 'utf8'));
const SHA = 'a'.repeat(40);
const TREE = 'c'.repeat(40);
const SHA256 = 'b'.repeat(64);
const ISO = '2026-12-19T17:31:36Z';

const check = { name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0, testsRun: 12, skipped: 0, tree: TREE, flaky: false };
const seat = { round: 1, seat: 1, model: 'claude-opus-5-5', effort: 'high', via: 'handback', briefSha256: SHA256, reviewedTree: TREE, verdict: 'NO_FINDINGS' };
const approval = { kind: 'reply', value: 'go', promptSha256: SHA256, at: ISO };
const decision = { question: 'Which seam?', choice: 'HTTP handler', class: 'mechanical', by: 'lead' };
const changeReceipt = {
  kind: 'change',
  kitVersion: '0.1.0',
  lane: 'standard',
  head: SHA,
  tree: TREE,
  reviewMode: 'on',
  checks: [check],
  flaky: [],
  acceptance: [{ id: 'A1', verdict: 'VERIFIED', evidence: 'test' }],
  scope: { unpredicted: [], growth: 1.2 },
  reviews: [seat],
  findings: { open: 0, confirmed: 0, fixed: 0, refuted: 0, inconclusive: 0, deferred: 0, accepted: 0, ids: [] },
  redTests: [],
  approvals: [approval],
  decisions: [decision],
  hotfix: false,
  outsideReview: { status: 'none' },
  usage: { tokens: { input: 1200, output: 300 }, costUsdEst: 2.1, byRole: { lead: 1.6, reviewer: 0.5 }, session: 2.1, pr: 2.1, outside: 0, reliable: true },
  notVerified: [],
};
const kitReceipt = { kind: 'kit-install', kitVersion: '0.1.0', kitCommit: SHA, files: { '.lab/lanes.json': SHA256 } };
const gateComment = {
  mode: 'observe', head: SHA, ciLane: 'standard', receiptLane: 'standard', seatsOnHead: true,
  diffGuard: { fail: [], warn: ['.skip'], decided: ['.skip'] }, scope: { unpredicted: [], growth: 1 },
  riskPaths: [], kit: 'match', workflowsChanged: false, actionsPinned: true, verdict: 'PASS-WITH-WARNINGS',
};
const reviewRecord = { target: 'pr', head: SHA, tree: TREE, seats: 2, verdict: 'PASS', findings: { open: 0, confirmed: 0, fixed: 0, ids: [] } };
const finding = {
  id: 'R1-2-1', round: 1, seat: 2,
  reviewer: { family: 'anthropic', model: 'claude-opus-5-5', effort: 'high', where: 'session' },
  input_sha256: SHA256, reviewed_tree: TREE, severity: 'P1', category: 'correctness',
  file: 'src/cart.ts', line_start: 40, line_end: 52, claim: 'Total ignores quantity.', evidence: 'line 44 adds price once',
  repro: { kind: 'test', test_body: 'expect(total([{price: 2, qty: 3}])).toBe(6)' }, confidence: 0.8, status: 'unverified',
};

test('a change receipt, a kit receipt and the other records fit their schemas', () => {
  assert.deepEqual(validate(schema('receipt'), changeReceipt), []);
  assert.deepEqual(validate(schema('receipt'), kitReceipt), []);
  assert.deepEqual(validate(schema('receipt'), { ...kitReceipt, kind: 'kit-update' }), []);
  assert.deepEqual(validate(schema('gate-comment'), gateComment), []);
  assert.deepEqual(validate(schema('gate-comment'), { ...gateComment, receiptLane: null, verdict: 'NO-RECEIPT' }), []);
  assert.deepEqual(validate(schema('verdict-file'), { ...gateComment, receipt: changeReceipt }), []);
  assert.deepEqual(validate(schema('verdict-file'), gateComment), []);
  assert.deepEqual(validate(schema('review-record'), reviewRecord), []);
  assert.deepEqual(validate(schema('finding'), finding), []);
  assert.deepEqual(validate(schema('review'), { input_sha256: SHA256, reviewed_tree: TREE, verdict: 'FINDINGS', findings: [finding] }), []);
  assert.deepEqual(validate(schema('canary'), [{ event: 'PreToolUse', cliVersion: '2.1.314', permissionMode: 'auto', sessionId: 's1', at: ISO }]), []);
});

test('the verdict file holds a receipt exactly as the receipt\'s own schema describes it', () => {
  // A key in one and not in the other stops the gate before it has said anything.
  const { $defs, title: _title, $schema: _schema, $id: _id, ...receipt } = schema('receipt');
  const { receipt: copy, ...shared } = schema('verdict-file').$defs;
  assert.deepEqual(copy, receipt);
  assert.deepEqual(shared, $defs);
});

test('state.json fits its schema, with and without a pending card', () => {
  const state = {
    base: SHA,
    phase: 'build',
    lane: { predicted: 'quick', computed: null, labeled: null, raised: null, effective: 'quick', reasons: ['2 files'] },
    task: { text: 'add a dark mode switch', promptSha256: SHA256 },
    approvals: [approval],
    decisions: [decision],
    checks: [check],
    acceptance: [],
    reviews: [],
    meter: { reliable: false, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: 3, prSpendUsd: 0.4, raisesUsd: [] },
    canaries: { PreToolUse: ISO },
    outsideText: [],
  };
  assert.deepEqual(validate(schema('state'), state), []);
  const card = { ...state, pendingCard: { id: 'c1', replies: ['go', 'gate change'] } };
  assert.deepEqual(validate(schema('state'), card), []);
  const metered = { ...state, meter: { tokens: { input: 5 }, costUsdEst: 0.1, reliable: true, contextPeak: 900, transcripts: { 'a.jsonl': { sessionId: 's', offset: 10, costUsd: 0.1 } } } };
  assert.deepEqual(validate(schema('state'), metered), []);
  assert.ok(validate(schema('state'), { ...state, approvedBy: 'connor' }).length > 0);
  assert.ok(validate(schema('state'), { ...state, lane: { ...state.lane, effective: 'urgent' } }).length > 0);
});

test('receipts with unknown keys, wrong values or a mix of the two kinds are rejected', () => {
  const bad = (value) => validate(schema('receipt'), value).length > 0;
  assert.ok(bad({ ...changeReceipt, gateChange: true }));
  assert.ok(bad({ ...changeReceipt, lane: 'urgent' }));
  assert.ok(bad({ ...changeReceipt, head: 'abc' }));
  assert.ok(bad({ ...changeReceipt, reviews: [{ ...seat, verdict: 'PASS' }] }));
  assert.ok(bad({ ...changeReceipt, checks: [{ ...check, testsRun: -1 }] }));
  assert.ok(bad({ ...changeReceipt, outsideReview: { status: 'SKIPPED' } }));
  const { hotfix: _dropped, ...withoutHotfix } = changeReceipt;
  assert.ok(bad(withoutHotfix));
  // A kit receipt has exactly four keys: they are frozen within a major version.
  assert.ok(bad({ ...kitReceipt, lane: 'docs' }));
  assert.ok(bad({ ...kitReceipt, kind: 'change' }));
  assert.ok(bad({ ...kitReceipt, files: { a: 'short' } }));
  assert.ok(bad({ kind: 'kit-install', kitVersion: '0.1.0' }));
  assert.ok(bad({}));
  assert.ok(validate(schema('gate-comment'), { ...gateComment, verdict: 'PASS (observe)' }).length > 0);
  assert.ok(validate(schema('finding'), { ...finding, claim: 'x'.repeat(301) }).length > 0);
  assert.ok(validate(schema('finding'), { ...finding, severity: 'P3' }).length > 0);
  assert.ok(validate(schema('review-record'), { ...reviewRecord, verdict: 'NO_FINDINGS' }).length > 0);
});

test('a record survives a round trip through PR text', () => {
  const body = `## Brief\n\nGoal: dark mode.\n\n${renderRecord('receipt', changeReceipt)}\n\n## Notes\n- tried x\n`;
  assert.deepEqual(readRecord('receipt', body, schema('receipt')), { status: 'ok', value: changeReceipt });
  const crlf = body.replace(/\n/g, '\r\n');
  assert.deepEqual(readRecord('receipt', crlf, schema('receipt')), { status: 'ok', value: changeReceipt });
  assert.deepEqual(readRecord('gate', renderRecord('gate', gateComment), schema('gate-comment')).value, gateComment);
  assert.deepEqual(readRecord('review', renderRecord('review', reviewRecord), schema('review-record')).value, reviewRecord);
});

test('no value can end the comment early or forge a second record', () => {
  const tricky = {
    ...changeReceipt,
    notVerified: ['ends --> here', '<!-- lab-receipt:v1 {"kind":"kit-install"} -->', '<script>alert(1)</script>'],
  };
  const rendered = renderRecord('receipt', tricky);
  assert.equal(rendered.indexOf('-->'), rendered.length - 3);
  assert.equal(rendered.lastIndexOf('<!--'), 0);
  assert.doesNotMatch(rendered.slice(4, -3), /[<>]/);
  assert.deepEqual(readRecord('receipt', `text\n${rendered}`, schema('receipt')), { status: 'ok', value: tricky });
});

test('reading is strict: none, many and invalid are never ok', () => {
  const s = schema('receipt');
  assert.deepEqual(readRecord('receipt', 'no record here', s), { status: 'none' });
  assert.deepEqual(readRecord('receipt', null, s), { status: 'none' });
  assert.deepEqual(readRecord('receipt', renderRecord('gate', gateComment), s), { status: 'none' });
  const two = `${renderRecord('receipt', changeReceipt)}\n${renderRecord('receipt', kitReceipt)}`;
  assert.equal(readRecord('receipt', two, s).status, 'many');
  assert.equal(readRecord('receipt', '<!-- lab-receipt:v1 {not json} -->', s).status, 'invalid');
  assert.equal(readRecord('receipt', '<!-- lab-receipt:v1 {"kind":"change"} -->', s).status, 'invalid');
  const extra = renderRecord('receipt', { ...changeReceipt, surprise: 1 });
  const result = readRecord('receipt', extra, s);
  assert.equal(result.status, 'invalid');
  assert.match(result.errors.join('\n'), /matches none of the allowed forms/);
  // A later version marker is not read as v1.
  assert.equal(readRecord('receipt', '<!-- lab-receipt:v2 {} -->', s).status, 'none');
  assert.equal(readRecord('receipt', '<!-- lab-receipt:v10 {} -->', s).status, 'none');
  assert.throws(() => readRecord('verdict', '', s), /unknown record kind/);
});

test('upsertRecord replaces what is there, or appends', () => {
  const s = schema('receipt');
  const first = upsertRecord('receipt', '## Brief\n\nGoal.\n', kitReceipt);
  assert.equal(first, `## Brief\n\nGoal.\n\n${renderRecord('receipt', kitReceipt)}`);
  const second = upsertRecord('receipt', `${first}\n\n## Notes\n- kept`, changeReceipt);
  assert.deepEqual(readRecord('receipt', second, s), { status: 'ok', value: changeReceipt });
  assert.match(second, /^## Brief\n\nGoal\.\n\n<!-- lab-receipt:v1 .* -->\n\n## Notes\n- kept$/);
  // Two stale records collapse into the one new record.
  const doubled = `${renderRecord('receipt', kitReceipt)}\nmiddle\n${renderRecord('receipt', kitReceipt)}`;
  const fixed = upsertRecord('receipt', doubled, changeReceipt);
  assert.deepEqual(readRecord('receipt', fixed, s), { status: 'ok', value: changeReceipt });
  assert.match(fixed, /\nmiddle\n$/);
  assert.equal(upsertRecord('receipt', '', kitReceipt), renderRecord('receipt', kitReceipt));
  // Other kinds of record in the same text are left alone.
  const both = upsertRecord('receipt', renderRecord('gate', gateComment), kitReceipt);
  assert.equal(readRecord('gate', both, schema('gate-comment')).status, 'ok');
});

test('digests are of LF text, so a CRLF checkout matches the release', () => {
  const lf = '{\n  "a": 1\n}\n';
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.equal(digestText(lf), digestText(crlf));
  assert.equal(digestText(Buffer.from(crlf, 'utf8')), digestText(lf));
  assert.notEqual(digestText(lf), digestText(lf.replace('1', '2')));
  assert.notEqual(digestText('a\rb'), digestText('a\nb')); // a lone CR is content
  assert.equal(digestText(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.match(digestText('héllo ✓'), /^[0-9a-f]{64}$/);
});
