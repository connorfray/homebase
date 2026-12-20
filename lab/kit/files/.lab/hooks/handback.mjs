#!/usr/bin/env node
// The handback hook (PROTOCOL.md section 9): PostToolUse on SubagentHandback. In auto
// mode a lab-reviewer delivers its report through that tool. The guard (G11) has already
// checked the report; this hook checks it once more and writes the review file.
// PostToolUse cannot block, so on a failure it writes nothing, and the receipt step
// finds the seat without a review.

import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { captureInputs, recordReview } from '../lib/capture.mjs';
import { currentBranch } from '../lib/git.mjs';
import { fireCanary } from '../lib/hook-util.mjs';
import { checkCapture } from '../lib/review.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  fireCanary(ROOT, 'PostToolUse', input);
  const branch = currentBranch(ROOT);
  if (input.agent_type === 'lab-reviewer' && branch !== null) {
    const capture = checkCapture({ message: input.tool_input?.message, ...captureInputs(ROOT, branch) });
    if (capture.ok) recordReview(ROOT, branch, capture, 'handback');
    else process.stderr.write(`lab: the review was not captured (${capture.reason}).\n`);
  }
} catch (error) {
  process.stderr.write(`lab handback hook: nothing recorded (${error.message})\n`);
}
