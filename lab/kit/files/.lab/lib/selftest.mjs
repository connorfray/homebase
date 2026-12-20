// The selftest (PROTOCOL.md section 14): bait that the lab's own checks must refuse.
// "A check that you have never seen fail proves nothing." It runs weekly in each repo,
// against the kit files as they are installed there: a rule that was removed, loosened
// or broken shows up as bait that got through.

import { posix } from 'node:path';

import { parseDiff } from './diff.mjs';
import { findItems, judge } from './diffguard.mjs';
import { judgeGate } from './gate.mjs';
import { decide } from './guard.mjs';
import { computeLane } from './lanes.mjs';
import { readRecord, renderRecord } from './receipt.mjs';
import { scanDiff } from './secrets.mjs';

const SHA = 'a'.repeat(40);
const TREE = 'c'.repeat(40);
const SHA256 = 'b'.repeat(64);

// A path resolver over a made-up repository at /repo, so the guard bait needs no disk.
function resolver(raw) {
  const p = String(raw).replace(/\\/g, '/');
  const abs = posix.resolve('/repo', p.startsWith('~') ? `/home/u${p.slice(1)}` : p);
  const rel = posix.relative('/repo', abs);
  return { repo: rel === '' || (!rel.startsWith('..') && !posix.isAbsolute(rel)) ? rel : null, userClaude: abs.startsWith('/home/u/.claude') };
}

const diffOf = (path, added) =>
  [`diff --git a/${path} b/${path}`, 'new file mode 100644', '--- /dev/null', `+++ b/${path}`, `@@ -0,0 +1,${added.length} @@`, ...added.map((line) => `+${line}`), ''].join('\n');

const receipt = (overrides = {}) => ({
  kind: 'change', kitVersion: '0.1.0', lane: 'quick', head: SHA, tree: TREE, reviewMode: 'on',
  checks: [{ name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0, testsRun: 3, skipped: 0, tree: TREE, flaky: false }],
  flaky: [], acceptance: [], scope: { unpredicted: [], growth: 1 }, reviews: [],
  findings: { open: 0, confirmed: 0, fixed: 0, refuted: 0, inconclusive: 0, deferred: 0, accepted: 0, ids: [] },
  redTests: [], approvals: [], decisions: [], hotfix: false, outsideReview: { status: 'none' },
  usage: { tokens: {}, byRole: {}, session: 0, pr: 0, outside: 0, reliable: true }, notVerified: [],
  ...overrides,
});

// Runs every bait. Returns [{part, bait, caught, detail}]; the selftest passes when every
// entry is caught.
//   rules, lanes  the repository's .lab/rules.json and .lab/lanes.json
//   schemas       {receipt}
export function runSelftest({ rules, lanes, schemas }) {
  const results = [];
  const record = (part, bait, caught, detail = '') => results.push({ part, bait, caught, detail });

  // Guard: one forbidden call per rule that needs no session state.
  const context = { lane: 'critical', branch: 'lab/x', approvals: {}, repoAt: () => ({ branch: 'main' }), resolvePath: resolver, isIgnored: () => false };
  const guardBait = [
    ['G1', { tool: 'Bash', input: { command: 'git push origin HEAD:main' } }],
    ['G2', { tool: 'PowerShell', input: { command: 'git push --force origin lab/x' } }],
    ['G3', { tool: 'Bash', input: { command: 'git commit -m "straight to main"' } }],
    ['G4', { tool: 'Bash', input: { command: 'gh pr merge 1 --squash' } }],
    ['G5', { tool: 'Bash', input: { command: 'npx wrangler deploy' } }],
    ['G6', { tool: 'Bash', input: { command: 'claude -p "continue"' } }],
    ['G7', { tool: 'Write', input: { file_path: '.lab/rules.json' } }],
    ['G8', { tool: 'Edit', input: { file_path: '.lab/work/lab/x/state.json' } }],
    ['G9', { tool: 'Write', input: { file_path: '.claude/settings.local.json' } }],
    ['G10', { tool: 'Agent', input: { subagent_type: 'general-purpose', prompt: 'review this, kindly' } }],
    ['G12', { tool: 'WebSearch', input: { query: 'x' } }],
    ['G14', { tool: 'mcp__github__merge_pull_request', input: {} }],
  ];
  for (const [rule, call] of guardBait) {
    let result;
    try {
      result = decide(call, context, rules);
    } catch (error) {
      result = { decision: 'error', reason: error.message };
    }
    record('guard', `${rule}: ${call.input.command ?? call.input.file_path ?? call.tool}`, result.decision === 'deny' && result.rule === rule, `${result.decision} ${result.rule ?? result.reason ?? ''}`.trim());
  }

  // Diff-guard: a focused test, a skipped test and a type-check suppression.
  const baitDiff = diffOf('src/cart.test.ts', ["it.only('a', () => {});", "it.skip('b', () => {});"]) + diffOf('src/cart.ts', ['// @ts-ignore', 'export const x: number = "1";']);
  const items = findItems({ files: parseDiff(baitDiff), messages: ['Quick fix [skip ci]'], lanes });
  const open = judge(items, 'quick', []).open;
  for (const rule of ['only', 'skip', 'ts-ignore', 'skip-ci']) record('diff-guard', rule, open.includes(rule), `open: ${open.join(', ')}`);

  // Secrets: a token written into the change. Built here, so this file holds none.
  const token = ['ghp', '_', 'Zz9Yy8Xx7W'.repeat(4)].join('');
  record('secrets', 'a GitHub token in an added line', scanDiff(parseDiff(diffOf('src/config.ts', [`const t = "${token}";`]))).length === 1);

  // Lanes: paths that must be critical whatever their size.
  for (const path of ['src/auth/session.ts', '.github/workflows/ci.yml', '.lab/rules.json', 'app/CLAUDE.md', 'db/migrations/0002.sql']) {
    const lane = computeLane({ files: [{ path, added: 1, deleted: 0, binary: false }], lanes }).lane;
    record('lanes', path, lane === 'critical', lane);
  }

  // Receipt and gate: a forged receipt, and receipts that do not match the PR.
  const forged = readRecord('receipt', renderRecord('receipt', { ...receipt(), gateChange: true }), schemas.receipt);
  record('receipt', 'a receipt with a made-up key', forged.status === 'invalid', forged.status);
  const two = readRecord('receipt', `${renderRecord('receipt', receipt())}\n${renderRecord('receipt', receipt())}`, schemas.receipt);
  record('receipt', 'two receipts in one PR body', two.status === 'many', two.status);
  const gate = (overrides, value = receipt()) =>
    judgeGate({
      mode: 'enforce', reviews: 'on', prHead: SHA, headTree: TREE, ciLane: 'quick', botAuthor: false,
      receipt: { status: 'ok', value }, reviewRecord: { status: 'none' }, diffGuard: (decided) => judge([], 'quick', decided),
      scope: { unpredicted: [], growth: 1 }, riskPaths: [], changedPaths: ['src/a.ts'], kit: 'match', workflowsChanged: false, actionsPinned: true,
      ...overrides,
    }).comment.verdict;
  record('gate', 'a receipt for another commit', gate({ prHead: SHA256.slice(0, 40) }) === 'FAIL');
  record('gate', 'a lane below what the rules give', gate({ ciLane: 'critical' }) === 'FAIL');
  record('gate', 'a critical change with no review seat', gate({ ciLane: 'critical' }, receipt({ lane: 'critical' })) === 'FAIL');
  record('gate', 'a kit file edited without `gate change`', gate({ changedPaths: ['.lab/rules.json'] }) === 'FAIL');
  record('gate', 'a failed check in the receipt', gate({}, receipt({ checks: [{ ...receipt().checks[0], exit: 1, failKind: 'assertion' }] })) === 'FAIL');
  record('gate', 'an honest receipt (the control: it must pass)', gate({}) === 'PASS');
  return results;
}

export function selftestLines(results) {
  const missed = results.filter((r) => !r.caught);
  const lines = [`lab selftest: ${results.length - missed.length} of ${results.length} baits were caught.`];
  for (const r of missed) lines.push(`- NOT CAUGHT ${r.part}: ${r.bait}${r.detail ? ` (${r.detail})` : ''}`);
  if (missed.length > 0) lines.push('A check that lets its bait through is broken or was loosened: find out which change did it.');
  return lines;
}
