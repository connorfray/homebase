// The cost meter (PROTOCOL.md section 8): prices the new part of a Claude Code transcript.
//
// A transcript is JSON lines. One API response is written as several lines that repeat
// the same `message.id` and usage, so each response is counted once, by its id. The
// format is internal to Claude Code and may change: anything this code cannot read marks
// the result unreliable, and an unreadable transcript throws, so the caller records the
// meter as unknown. It is never read as zero.

import { costOf, highestPrice, priceFor } from './prices.mjs';

export const TOKEN_TYPES = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'];

const isCount = (value) => Number.isInteger(value) && value >= 0;

// Token counts by type from one response's `usage`, or null when it cannot be read.
export function readUsage(usage) {
  if (typeof usage !== 'object' || usage === null) return null;
  const input = usage.input_tokens;
  const output = usage.output_tokens;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const created = usage.cache_creation_input_tokens ?? 0;
  if (![input, output, cacheRead, created].every(isCount)) return null;
  const split = usage.cache_creation;
  let cacheWrite5m = split?.ephemeral_5m_input_tokens;
  let cacheWrite1h = split?.ephemeral_1h_input_tokens;
  let exact = true;
  if (!isCount(cacheWrite5m) || !isCount(cacheWrite1h) || cacheWrite5m + cacheWrite1h !== created) {
    // No usable split: price every write at the 1-hour rate, the higher one.
    cacheWrite5m = 0;
    cacheWrite1h = created;
    exact = created === 0;
  }
  return { tokens: { input, output, cacheRead, cacheWrite5m, cacheWrite1h }, exact };
}

// Prices transcript text that starts at byte `offset` of its file.
//   prior  {offset, lastMessageId?} from the last run, or undefined for a new transcript
// Returns {offset, lastMessageId, costUsd, tokens, responses, contextPeak, reliable, why?}:
// the new offset and last response id to remember, and what the new responses cost. `why`
// says what made the reading unreliable.
// Only whole lines are consumed, so a line still being written is read next time.
export function meterChunk(chunk, prices, prior = {}) {
  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
  const end = buffer.lastIndexOf(0x0a) + 1;
  const lines = buffer.subarray(0, end).toString('utf8').split('\n');
  const responses = new Map();
  let why;
  const doubt = (reason) => {
    why ??= reason;
  };
  let sawLine = false;
  let unreadable = 0;
  for (const line of lines) {
    if (line.trim() === '') continue;
    sawLine = true;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      unreadable += 1;
      continue;
    }
    const message = entry?.message;
    if (typeof message !== 'object' || message === null || message.usage === undefined) continue;
    if (message.model === '<synthetic>') continue; // written by Claude Code, not by a model
    if (typeof message.id !== 'string' || message.id === '') {
      doubt('a response has no id');
      continue;
    }
    const usage = readUsage(message.usage);
    if (usage === null) {
      doubt('the usage of a response could not be read');
      continue;
    }
    // Later lines of one response repeat or complete its usage: the last one stands.
    responses.set(message.id, { model: message.model, ...usage });
  }
  if (sawLine && unreadable > 0 && responses.size === 0) {
    throw new Error('meter: the transcript is not readable as JSON lines');
  }
  if (unreadable > 0) doubt(`${unreadable} transcript lines are not JSON`);
  // A response whose first lines were counted last time is not counted again.
  if (prior.lastMessageId !== undefined) responses.delete(prior.lastMessageId);

  const tokens = Object.fromEntries(TOKEN_TYPES.map((type) => [type, 0]));
  let costUsd = 0;
  let contextPeak = 0;
  let lastMessageId = prior.lastMessageId;
  for (const [id, response] of responses) {
    let price = priceFor(prices, response.model);
    if (price === null) {
      price = highestPrice(prices);
      doubt(`prices.json has no price for ${String(response.model).slice(0, 60)}`);
    }
    if (!response.exact) doubt('a response does not say how long its cache writes last');
    costUsd += costOf(response.tokens, price);
    for (const type of TOKEN_TYPES) tokens[type] += response.tokens[type];
    const context = response.tokens.input + response.tokens.cacheRead + response.tokens.cacheWrite5m + response.tokens.cacheWrite1h;
    contextPeak = Math.max(contextPeak, context);
    lastMessageId = id;
  }
  return {
    offset: (prior.offset ?? 0) + end,
    lastMessageId,
    costUsd,
    tokens,
    responses: responses.size,
    contextPeak,
    reliable: why === undefined,
    ...(why === undefined ? {} : { why }),
  };
}

// For a total that a kit before 0.1.9 called unreliable.
export const NOT_RECORDED = 'the reason was not recorded';

// Why a change's meter is unreliable, in a few words.
export const whyUnreliable = (meter) => meter.why ?? Object.values(meter.unread ?? {})[0] ?? (meter.tokens === undefined ? 'nothing was metered yet' : NOT_RECORDED);

// G13's test: true when the PR's spend has reached its ceiling plus Connor's raises.
// A budget the meter could not fill in is unknown, and the brake fails open.
export function overCeiling(budget) {
  if (typeof budget !== 'object' || budget === null) return false;
  const { ceilingUsd, prSpendUsd, raisesUsd = [] } = budget;
  if (![ceilingUsd, prSpendUsd, ...raisesUsd].every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return false;
  }
  return prSpendUsd >= ceilingUsd + raisesUsd.reduce((a, b) => a + b, 0);
}
