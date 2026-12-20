#!/usr/bin/env node
// The prompt hook (PROTOCOL.md section 4). Claude Code runs it for each submitted prompt.
// It does two things, and never blocks a prompt:
//   - copies the task Connor typed with /lab, so the brief and the reviewers get his
//     words and not the lead's version of them
//   - records a reply, with its sha256 and time, when the whole message is a reply the
//     pending card offers
// It cannot tell who typed a prompt. The kit's settings close the other routes (scheduled
// tasks, background reports, messages from other sessions), and the guard's G8 keeps a
// session from running this script by hand.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { currentBranch } from '../lib/git.mjs';
import { fireCanary } from '../lib/hook-util.mjs';
import { maxLane } from '../lib/lanes.mjs';
import { judgeMessage, taskOf } from '../lib/replies.mjs';
import { assertValid } from '../lib/schema.mjs';
import { loadSchema, updateState, withLock, workDir } from '../lib/state.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const prompt = input.prompt;
  if (typeof prompt !== 'string') return;
  const at = new Date().toISOString();
  const sessionId = typeof input.session_id === 'string' ? input.session_id : 'unknown';
  fireCanary(ROOT, 'UserPromptSubmit', input, at);

  const task = taskOf(prompt);
  if (task !== null) {
    const pending = { text: task, promptSha256: sha256(prompt), sessionId, at };
    assertValid(loadSchema('pending-task'), pending, 'pending-task.json');
    withLock(ROOT, () => {
      const path = join(workDir(ROOT), 'pending-task.json');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, `${JSON.stringify(pending, null, 2)}\n`);
      renameSync(`${path}.tmp`, path);
    });
    return;
  }

  const branch = currentBranch(ROOT);
  if (branch === null) return;
  let recorded = null;
  updateState(ROOT, branch, (state) => {
    const verdict = judgeMessage(prompt, state.pendingCard);
    if (!verdict.record) return;
    const { reply } = verdict;
    state.approvals.push({ kind: reply.kind, value: reply.text, promptSha256: sha256(prompt), at });
    if (reply.kind === 'budget') state.budget.raisesUsd.push(Number(reply.usd));
    if (reply.kind === 'lane') {
      // `lane <x>` only raises: at or below the effective lane it records nothing more.
      state.lane.raised = maxLane(state.lane.raised, reply.lane);
      state.lane.effective = maxLane(state.lane.effective, reply.lane);
    }
    if (verdict.answersCard) delete state.pendingCard;
    recorded = reply;
  });
  // What a hook prints here is added to the lead's context.
  if (recorded !== null) console.log(`lab: recorded Connor's reply \`${recorded.text}\`.`);
}

try {
  main();
} catch (error) {
  // A broken prompt hook must not swallow what Connor typed. The reply is then simply not
  // recorded, and the script that needed it says so.
  process.stderr.write(`lab prompt hook: nothing recorded (${error.message})\n`);
}
