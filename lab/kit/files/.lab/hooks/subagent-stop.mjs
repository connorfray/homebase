#!/usr/bin/env node
// The SubagentStop hook (PROTOCOL.md sections 8 and 9). It runs for every subagent.
//   - It adds the subagent's usage, from its own transcript, to the change's meter.
//   - For a lab-reviewer outside auto mode, the report is the final message: it runs the
//     capture checks on it and writes the review file. After a handback the final
//     message is only closing text, and the review file is already there.
//   - A capture that fails blocks once, with the reason, so the reviewer can report
//     again. If it still fails, the seat is recorded INCOMPLETE.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { agentTranscript, captureInputs, meterTranscript, recordIncomplete, recordReview, seatsWithoutReview } from '../lib/capture.mjs';
import { currentBranch } from '../lib/git.mjs';
import { fireCanary } from '../lib/hook-util.mjs';
import { checkCapture } from '../lib/review.mjs';
import { assertValid } from '../lib/schema.mjs';
import { loadSchema } from '../lib/state.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  fireCanary(ROOT, 'SubagentStop', input);
  const branch = currentBranch(ROOT);
  if (branch === null) return null;

  // The meter fails open: a subagent whose usage cannot be read is not a reason to stop.
  try {
    const transcript = agentTranscript(input);
    if (transcript !== null) {
      const prices = assertValid(
        loadSchema('prices'),
        JSON.parse(readFileSync(join(ROOT, '.lab', 'prices.json'), 'utf8')),
        '.lab/prices.json',
      );
      const sessionId = typeof input.session_id === 'string' ? input.session_id : 'unknown';
      meterTranscript(ROOT, branch, transcript, sessionId, prices);
    }
  } catch {
    // `lab status` shows an unreliable meter
  }

  if (input.agent_type !== 'lab-reviewer') return null;
  const inputs = captureInputs(ROOT, branch);
  const capture = checkCapture({ message: input.last_assistant_message, ...inputs });
  if (capture.ok) {
    recordReview(ROOT, branch, capture, 'subagent-stop');
    return null;
  }
  const missing = seatsWithoutReview(ROOT, branch, inputs.headTree);
  if (missing.length === 0) return null; // the handback hook captured every seat
  if (input.stop_hook_active !== true) {
    return `${capture.reason}. End your reply with the first line of your brief, then the JSON object`;
  }
  // Second failure. With one seat open it is this one; with more, the receipt step
  // reports the seats that have no review.
  if (missing.length === 1) recordIncomplete(ROOT, branch, missing[0], inputs.headTree);
  return null;
}

let reason = null;
try {
  reason = main();
} catch (error) {
  process.stderr.write(`lab subagent-stop hook: nothing recorded (${error.message})\n`);
}
if (reason !== null) {
  process.stderr.write(`lab: your review was not captured: ${reason}.\n`);
  process.exit(2);
}
