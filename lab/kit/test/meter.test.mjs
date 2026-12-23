import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { meterChunk, overCeiling, readUsage } from '../files/.lab/lib/meter.mjs';
import { costOf, highestPrice, priceFor } from '../files/.lab/lib/prices.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { fakeResolver } from './helpers.mjs';

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const prices = readJson('../files/.lab/prices.json');
const rules = readJson('../files/.lab/rules.json');
const OPUS = 'claude-opus-5-5';
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

// One transcript line, shaped like Claude Code's (checked against a v2.1 transcript).
const line = (id, usage, model = OPUS) =>
  `${JSON.stringify({ type: 'assistant', sessionId: 's1', message: { id, model, role: 'assistant', usage } })}\n`;
const usage = (input, output, cacheRead = 0, write5m = 0, write1h = 0) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: write5m + write1h,
  cache_creation: { ephemeral_5m_input_tokens: write5m, ephemeral_1h_input_tokens: write1h },
});

test('prices.json fits its schema and matches section 8', () => {
  assert.deepEqual(validate(readJson('../files/.lab/schemas/prices.schema.json'), prices), []);
  assert.deepEqual(prices.models[OPUS], { inPerM: 4, outPerM: 20, cacheRead: 0.05, cacheWrite5m: 1.25, cacheWrite1h: 2 });
  // Anthropic's price table, read 2026-12-21: dollars per million tokens for input,
  // output, a cache read, a 5-minute write and a 1-hour write.
  const listed = {
    'claude-fable-5-2': [8, 40, 0.2, 10, 16],
    'claude-opus-5-6': [4, 20, 0.2, 5, 8],
    'claude-opus-5-5': [4, 20, 0.2, 5, 8],
    'claude-sonnet-5-6': [2, 10, 0.1, 2.5, 4],
    'claude-sonnet-5-5': [2, 10, 0.1, 2.5, 4],
    'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125, 0.2],
  };
  assert.deepEqual(Object.keys(prices.models), Object.keys(listed));
  for (const [id, [input, output, read, write5m, write1h]] of Object.entries(listed)) {
    const none = { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
    const price = priceFor(prices, id);
    close(costOf({ ...none, input: 1e6 }, price), input);
    close(costOf({ ...none, output: 1e6 }, price), output);
    close(costOf({ ...none, cacheRead: 1e6 }, price), read);
    close(costOf({ ...none, cacheWrite5m: 1e6 }, price), write5m);
    close(costOf({ ...none, cacheWrite1h: 1e6 }, price), write1h);
  }
});

test('priceFor matches a model id or a dated form of it, nothing looser', () => {
  assert.equal(priceFor(prices, OPUS), prices.models[OPUS]);
  assert.equal(priceFor(prices, 'claude-opus-5-5-20261101'), prices.models[OPUS]);
  assert.equal(priceFor(prices, 'claude-opus-5-50'), null);
  assert.equal(priceFor(prices, 'claude-sonnet-4-6'), null);
  assert.equal(priceFor(prices, undefined), null);
  // An unknown model is priced as the dearest one listed.
  assert.equal(highestPrice(prices), prices.models['claude-fable-5-2']);
});

test('costOf prices each token type', () => {
  const million = { input: 1e6, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
  const opus = prices.models[OPUS];
  close(costOf(million, opus), 4);
  close(costOf({ ...million, input: 0, output: 1e6 }, opus), 20);
  close(costOf({ ...million, input: 0, cacheRead: 1e6 }, opus), 0.2);
  close(costOf({ ...million, input: 0, cacheWrite5m: 1e6 }, opus), 5);
  close(costOf({ ...million, input: 0, cacheWrite1h: 1e6 }, opus), 8);
  // Section 4: re-caching 231K at the 1-hour write price costs about $1.85.
  close(costOf({ ...million, input: 0, cacheWrite1h: 231_000 }, opus), 1.848);
});

test('a response written as several lines is counted once', () => {
  const u = usage(10, 200, 30_000, 0, 5_000);
  const text = line('msg_1', u) + line('msg_1', u) + line('msg_1', u) + line('msg_2', usage(5, 100));
  const result = meterChunk(text, prices);
  assert.equal(result.responses, 2);
  assert.deepEqual(result.tokens, { input: 15, output: 300, cacheRead: 30_000, cacheWrite5m: 0, cacheWrite1h: 5_000 });
  close(result.costUsd, (10 * 4 + 200 * 20 + 30_000 * 0.2 + 5_000 * 8 + 5 * 4 + 100 * 20) / 1e6);
  assert.equal(result.contextPeak, 35_010);
  assert.equal(result.reliable, true);
  assert.equal(result.lastMessageId, 'msg_2');
  assert.equal(result.offset, Buffer.byteLength(text));
});

test('reading in parts gives the same total as reading at once', () => {
  const lines = [
    line('msg_1', usage(10, 200, 1_000)),
    line('msg_1', usage(10, 200, 1_000)),
    line('msg_2', usage(20, 50, 2_000, 300)),
    line('msg_2', usage(20, 50, 2_000, 300)),
    line('msg_3', usage(1, 1)),
  ];
  const whole = meterChunk(lines.join(''), prices);
  // Stop in the middle of msg_2's lines, and in the middle of a line.
  const text = lines.join('');
  const cut = Buffer.byteLength(lines.slice(0, 3).join('')) + 25;
  const first = meterChunk(Buffer.from(text).subarray(0, cut), prices);
  assert.equal(first.offset, Buffer.byteLength(lines.slice(0, 3).join('')), 'only whole lines are consumed');
  assert.equal(first.lastMessageId, 'msg_2');
  const second = meterChunk(Buffer.from(text).subarray(first.offset), prices, first);
  assert.equal(second.responses, 1, 'msg_2 is not counted again');
  close(first.costUsd + second.costUsd, whole.costUsd);
  assert.equal(second.offset, Buffer.byteLength(text));
  assert.equal(second.lastMessageId, 'msg_3');
  // Nothing new: the cost is zero and the position is unchanged.
  const third = meterChunk('', prices, second);
  assert.deepEqual([third.costUsd, third.offset, third.lastMessageId, third.reliable], [0, second.offset, 'msg_3', true]);
});

test('other transcript lines are ignored', () => {
  const text =
    `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } })}\n` +
    `${JSON.stringify({ type: 'summary', summary: 'x' })}\n` +
    line('msg_s', usage(0, 0), '<synthetic>') +
    line('msg_1', usage(1, 1)) +
    '\n';
  const result = meterChunk(text, prices);
  assert.equal(result.responses, 1);
  assert.equal(result.reliable, true);
});

test('an unknown model is priced at the highest rate and marked unreliable', () => {
  const result = meterChunk(line('msg_1', usage(1e6, 0), 'claude-sonnet-4-6'), prices);
  close(result.costUsd, 8);
  assert.deepEqual([result.reliable, result.why], [false, 'prices.json has no price for claude-sonnet-4-6']);
});

test('a cache write without a usable split is priced at the 1-hour rate, unreliably', () => {
  const noSplit = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1e6 };
  const result = meterChunk(line('msg_1', noSplit), prices);
  close(result.costUsd, 8);
  assert.equal(result.reliable, false);
  const badSplit = { ...usage(0, 0, 0, 10, 10), cache_creation_input_tokens: 500 };
  assert.deepEqual(readUsage(badSplit).tokens, { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 500 });
  assert.equal(readUsage(usage(1, 1)).exact, true);
});

test('what cannot be read is never read as zero', () => {
  assert.throws(() => meterChunk('this is not a transcript\nat all\n', prices), /not readable/);
  // Some unreadable lines among good ones: counted, but marked unreliable.
  const mixed = meterChunk(`${line('msg_1', usage(1, 1))}{broken\n`, prices);
  assert.equal(mixed.responses, 1);
  assert.equal(mixed.reliable, false);
  // Usage in a shape the meter does not know: unreliable.
  for (const bad of [{ input_tokens: 'many', output_tokens: 1 }, { output_tokens: 1 }, { input_tokens: -1, output_tokens: 1 }, null]) {
    assert.equal(readUsage(bad), null);
  }
  const odd = meterChunk(line('msg_1', { tokens: 5 }) + line('msg_2', usage(1, 1)), prices);
  assert.equal(odd.responses, 1);
  assert.equal(odd.reliable, false);
  const noId = meterChunk(`${JSON.stringify({ message: { model: OPUS, usage: usage(1, 1) } })}\n`, prices);
  assert.equal(noId.reliable, false);
});

test('overCeiling: at or above the ceiling plus raises; unknown is not over', () => {
  assert.equal(overCeiling({ ceilingUsd: 10, prSpendUsd: 9.99, raisesUsd: [] }), false);
  assert.equal(overCeiling({ ceilingUsd: 10, prSpendUsd: 10, raisesUsd: [] }), true);
  assert.equal(overCeiling({ ceilingUsd: 10, prSpendUsd: 12, raisesUsd: [5] }), false);
  assert.equal(overCeiling({ ceilingUsd: 10, prSpendUsd: 15, raisesUsd: [3, 2] }), true);
  for (const unknown of [undefined, null, {}, { ceilingUsd: 10 }, { ceilingUsd: 10, prSpendUsd: Number.NaN }, { ceilingUsd: 10, prSpendUsd: 'lots' }]) {
    assert.equal(overCeiling(unknown), false);
  }
});

test('G13: over the ceiling, every guarded tool pauses except what only looks', () => {
  const context = (budget) => ({
    lane: 'standard',
    branch: 'lab/x',
    repoAt: () => ({ branch: 'lab/x' }),
    resolvePath: fakeResolver(),
    isIgnored: () => false,
    approvals: {},
    budget,
  });
  const over = context({ ceilingUsd: 10, prSpendUsd: 10.5, raisesUsd: [] });
  const calls = [
    { tool: 'Bash', input: { command: 'npm test' } },
    { tool: 'PowerShell', input: { command: 'git status' } },
    { tool: 'Monitor', input: { command: 'npm run dev' } },
    { tool: 'Edit', input: { file_path: 'src/a.ts' } },
    { tool: 'Write', input: { file_path: 'src/a.ts' } },
    { tool: 'NotebookEdit', input: { notebook_path: 'a.ipynb' } },
    { tool: 'Agent', input: { subagent_type: 'lab-scout', prompt: 'x' } },
    { tool: 'WebSearch', input: { query: 'x' } },
    { tool: 'WebFetch', input: { url: 'https://example.com' } },
    { tool: 'mcp__claude_ai_homebase_lab__lab_status', input: {} },
  ];
  for (const call of calls) {
    const result = decide(call, over, rules);
    assert.deepEqual(result, { decision: 'deny', rule: 'G13', reason: 'Budget pause: summarize the state for Connor.', reply: 'budget +<N>' }, call.tool);
  }
  for (const tool of ['Read', 'Grep', 'Glob']) {
    assert.equal(decide({ tool, input: { file_path: 'src/a.ts', pattern: 'x' } }, over, rules).decision, 'allow', tool);
  }
  // Connor asks where things stand, or comes back to the change: the lab still answers, and
  // the note that a pause needs can be written.
  const shell = (command, tool = 'Bash') => decide({ tool, input: { command } }, over, rules).decision;
  for (const command of [
    'npm run lab -- status', 'npm run lab -- next', 'npm run lab -- start', 'npm run lab -- resume', 'npm run lab -- resume 12', ' npm run lab -- status\n',
    'npm run lab -- doctor', 'npm run lab -- doctor --canaries', 'npm run --silent lab -- status',
    'npm run lab -- note --handoff "Done: the track; it isn\'t tested (spend $1.62 of $1.50; next: tests)"', "npm run lab -- note 'tried `x` & failed'",
    'npm run lab -- note "the folder is C:\\dev\\app, not D:\\app" --handoff',
  ]) {
    for (const tool of ['Bash', 'PowerShell']) assert.equal(shell(command, tool), 'allow', `${tool}: ${command}`);
  }
  // Nothing rides along, and what does the work waits.
  for (const command of [
    'npm run lab -- status && npm test', 'npm run lab -- next; npx vitest run', 'npm run lab -- status | tee out.txt', 'npm run lab -- resume 12 & sleep 9',
    'npm run lab -- note "$(npx vitest run)"', 'npm run lab -- note "${ npm test; }"', "npm run lab -- note 'a’ ; npm test ; ‘b'", 'npm run lab -- note "C:\\app\\" ; npm test; echo "b"', 'npm run lab -- note "`npm test`"', 'npm run lab -- note "a" && npm test', 'npm run lab -- note "a\\" ; npm test; echo "b"',
    'npm run lab -- next\nnpm test', 'npm run lab -- check', 'npm run lab -- start; npm test', 'npm run lab -- pr', 'npm run lab -- note "a” ; npm test ; “b"', 'npm run lab -- status --retro', 'npm test # npm run lab -- status',
  ]) assert.equal(shell(command), 'deny', command);
  assert.equal(shell('npm run lab -- status', 'Monitor'), 'deny');
  // A raise lifts the pause; an unknown budget never pauses.
  const raised = context({ ceilingUsd: 10, prSpendUsd: 10.5, raisesUsd: [5] });
  assert.equal(decide(calls[0], raised, rules).decision, 'allow');
  assert.equal(decide(calls[0], context(undefined), rules).decision, 'allow');
  assert.equal(decide(calls[0], context({ ceilingUsd: 10 }), rules).decision, 'allow');
});
