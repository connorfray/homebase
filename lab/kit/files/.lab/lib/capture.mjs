// The file side of review capture and of the meter (PROTOCOL.md sections 8 and 9): what
// the hooks read from and write to .lab/work/<branch>/.

import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { status, treeOf } from './git.mjs';
import { meterChunk, TOKEN_TYPES } from './meter.mjs';
import { readBrief, toReviewFile } from './review.mjs';
import { assertValid } from './schema.mjs';
import { branchDir, listBriefs, loadSchema, updateState, withLock, workDir } from './state.mjs';

// The lab-reviewer agent file pins these (section 3).
export const REVIEWER = { family: 'anthropic', model: 'claude-opus-5-6', effort: 'high', where: 'session' };

export const reviewPath = (root, branch, round, seat) =>
  join(branchDir(root, branch), `review-${round}-${seat}.json`);

// What checkCapture() needs, from the real repository.
export function captureInputs(root, branch) {
  return {
    briefs: branch === null ? [] : listBriefs(root, branch),
    headTree: treeOf(root, 'HEAD'),
    clean: status(root).length === 0,
    schema: loadSchema('review-report'),
  };
}

// Writes the review file of an accepted report and notes the seat in the state.
//   via  "handback" or "subagent-stop": which hook captured it
export function recordReview(root, branch, capture, via) {
  const file = assertValid(loadSchema('review'), toReviewFile(capture, REVIEWER), 'the review file');
  const path = reviewPath(root, branch, capture.round, capture.seat);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(file, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
  noteSeat(root, branch, capture.round, capture.seat, {
    briefSha256: capture.inputSha,
    reviewedTree: capture.headTree,
    verdict: file.verdict,
    via,
  });
}

function noteSeat(root, branch, round, seat, entry) {
  updateState(root, branch, (state) => {
    state.reviews = state.reviews.filter((r) => !(r.round === round && r.seat === seat));
    state.reviews.push({ round, seat, model: REVIEWER.model, effort: REVIEWER.effort, ...entry });
  });
}

// The briefs written for the current tree that have no review file yet.
export function seatsWithoutReview(root, branch, headTree) {
  const missing = [];
  for (const brief of listBriefs(root, branch)) {
    let read;
    try {
      read = readBrief(brief.text);
    } catch {
      continue;
    }
    if (read.headTree === headTree && !existsSync(reviewPath(root, branch, brief.round, brief.seat))) {
      missing.push({ round: brief.round, seat: brief.seat, inputSha: read.inputSha });
    }
  }
  return missing;
}

// Marks a seat whose report could not be captured.
export function recordIncomplete(root, branch, seat, headTree) {
  noteSeat(root, branch, seat.round, seat.seat, {
    briefSha256: seat.inputSha,
    reviewedTree: headTree,
    verdict: 'INCOMPLETE',
    via: 'subagent-stop',
  });
}

export const MAX_READ_BYTES = 16 * 1024 * 1024;

// Reads a file from a byte offset, up to MAX_READ_BYTES.
function readFrom(path, offset) {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    // A transcript that shrank was replaced: start over.
    const from = offset > size ? 0 : offset;
    // At most 16 MB per call, so a hook that meters on every tool call stays fast. What
    // is left is read on the next call.
    const buffer = Buffer.alloc(Math.min(size - from, MAX_READ_BYTES));
    readSync(fd, buffer, 0, buffer.length, from);
    return { buffer, from };
  } finally {
    closeSync(fd);
  }
}

// The byte after the last whole line of a transcript as it is now, or 0 when there is none.
export function transcriptEnd(path) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const { size } = fstatSync(fd);
    const buffer = Buffer.alloc(64 * 1024);
    // From the end, block by block: the last line can be longer than one block.
    for (let end = size; end > 0; ) {
      const from = Math.max(0, end - buffer.length);
      const read = readSync(fd, buffer, 0, end - from, from);
      const at = buffer.subarray(0, read).lastIndexOf(0x0a);
      if (at !== -1) return from + at + 1;
      end = from;
    }
    return 0;
  } catch {
    return 0; // no transcript yet, or not readable: the meter then reads all of it
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The transcript of the subagent a hook fired in, or null. Claude Code names it only when
// the subagent stops (`agent_transcript_path`), and keeps it at
// <session transcript without .jsonl>/subagents/agent-<agent_id>.jsonl. That place is
// used first, in every hook, so one transcript is always metered under one name.
export function agentTranscript(input) {
  const { transcript_path: session, agent_id: id, agent_transcript_path: named } = input;
  if (typeof session === 'string' && typeof id === 'string' && /^[\w-]+$/.test(id)) {
    const path = join(session.replace(/\.jsonl$/, ''), 'subagents', `agent-${id}.jsonl`);
    if (existsSync(path)) return path;
  }
  return typeof named === 'string' ? named : null;
}

// How far each transcript has been paid for, by whichever change: {path: {offset,
// lastMessageId?}}. One session can work on two changes, and neither pays for the other.
const paidPath = (root) => join(workDir(root), 'metered.json');
const PAID_KEPT = 200;

function readPaid(root) {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(readFileSync(paidPath(root), 'utf8'))).filter(([, at]) => Number.isInteger(at?.offset) && at.offset >= 0));
  } catch {
    return {}; // nothing metered here yet
  }
}

// Only while the lab's lock is held.
function writePaid(root, path, position) {
  const { [path]: _before, ...others } = readPaid(root);
  const kept = Object.fromEntries([...Object.entries(others).slice(1 - PAID_KEPT), [path, position]]);
  writeFileSync(`${paidPath(root)}.tmp`, `${JSON.stringify(kept, null, 2)}\n`);
  renameSync(`${paidPath(root)}.tmp`, paidPath(root));
}

// Leaves what a transcript holds so far out of every change that comes next.
export function closeTranscript(root, path) {
  withLock(root, () => writePaid(root, path, { offset: transcriptEnd(path) }));
}

// Prices the new part of a transcript and adds it to the change's meter and PR spend.
// Returns the dollars added, or null when there is no change in progress. A transcript
// that cannot be read marks the meter unreliable: unknown, never zero. It is read from the
// same place next time, so one that was only not there yet leaves no doubt behind.
// A finished change is not charged for what the session does next.
export function meterTranscript(root, branch, transcriptPath, sessionId, prices) {
  let added = null;
  updateState(root, branch, (state) => {
    if (state.phase === 'shipped') return;
    const { meter } = state;
    const own = meter.transcripts[transcriptPath];
    const paid = readPaid(root)[transcriptPath];
    const prior = paid !== undefined && paid.offset > (own?.offset ?? 0) ? { costUsd: own?.costUsd, ...paid } : own;
    let result;
    try {
      const { buffer, from } = readFrom(transcriptPath, prior?.offset ?? 0);
      result = meterChunk(buffer, prices, from === 0 ? {} : { offset: from, lastMessageId: prior?.lastMessageId });
      // A full read without one whole line cannot be priced: step over it, and say so.
      if (result.offset === from && buffer.length === MAX_READ_BYTES) {
        result = { ...result, offset: from + buffer.length, reliable: false, why: 'a transcript line is too long to read' };
      }
    } catch (error) {
      meter.unread = { ...meter.unread, [transcriptPath]: `a transcript could not be read (${error.code ?? 'not JSON lines'})` };
      meter.reliable = false;
      return;
    }
    // Nothing was read before the first reading, so what was said of the meter then is over.
    // An unreliable reading since makes the total unreliable, and it stays so.
    if (meter.tokens === undefined) delete meter.why;
    else if (!meter.reliable && meter.unread === undefined) meter.why ??= 'the reason was not recorded';
    if (!result.reliable) meter.why ??= result.why;
    if (meter.unread !== undefined) {
      delete meter.unread[transcriptPath];
      if (Object.keys(meter.unread).length === 0) delete meter.unread;
    }
    meter.tokens ??= Object.fromEntries(TOKEN_TYPES.map((type) => [type, 0]));
    for (const type of TOKEN_TYPES) meter.tokens[type] = (meter.tokens[type] ?? 0) + result.tokens[type];
    meter.costUsdEst = (meter.costUsdEst ?? 0) + result.costUsd;
    meter.reliable = meter.why === undefined && meter.unread === undefined;
    meter.contextPeak = Math.max(meter.contextPeak, result.contextPeak);
    const entry = { sessionId, offset: result.offset, costUsd: (prior?.costUsd ?? 0) + result.costUsd };
    if (result.lastMessageId !== undefined) entry.lastMessageId = result.lastMessageId;
    meter.transcripts[transcriptPath] = entry;
    writePaid(root, transcriptPath, { offset: entry.offset, ...(entry.lastMessageId === undefined ? {} : { lastMessageId: entry.lastMessageId }) });
    state.budget.prSpendUsd += result.costUsd;
    added = result.costUsd;
  });
  return added;
}
