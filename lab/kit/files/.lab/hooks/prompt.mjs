#!/usr/bin/env node
// The prompt hook (PROTOCOL.md section 4). Claude Code runs it for each submitted prompt.
// It does three things, and never blocks a prompt:
//   - copies the task Connor typed with /lab, so the brief and the reviewers get his
//     words and not the lead's version of them
//   - records a reply, with its sha256 and time, when the whole message is a reply the
//     pending card offers, or raises a budget that is used up
//   - closes the books on the session when Connor types a lab command: what was said before
//     belongs to the change in progress, or to none, never to the change that comes next
// It cannot tell who typed a prompt. The kit's settings close the other routes (scheduled
// tasks, background reports, messages from other sessions), and the guard's G8 keeps a
// session from running this script by hand.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeTranscript, meterTranscript } from '../lib/capture.mjs';
import { currentBranch } from '../lib/git.mjs';
import { fireCanary } from '../lib/hook-util.mjs';
import { maxLane } from '../lib/lanes.mjs';
import { overCeiling } from '../lib/meter.mjs';
import { judgeMessage, taskOf } from '../lib/replies.mjs';
import { assertValid } from '../lib/schema.mjs';
import { pendingTask, savePendingTask, titleOf } from '../lib/start.mjs';
import { loadSchema, readState, updateState } from '../lib/state.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// The meter is an estimate: it never keeps a task or a reply from being recorded.
function closeBooks(path, sessionId) {
  try {
    const branch = currentBranch(ROOT);
    if (existsSync(path) && branch !== null && readState(ROOT, branch) !== null) {
      const prices = assertValid(loadSchema('prices'), JSON.parse(readFileSync(join(ROOT, '.lab', 'prices.json'), 'utf8')), '.lab/prices.json');
      meterTranscript(ROOT, branch, path, sessionId, prices);
    }
    closeTranscript(ROOT, path);
  } catch {
    // the spend stays as it was
  }
}

// The title of a task that waited and that this one replaces, or null.
function replacedBy(task) {
  try {
    const before = pendingTask(ROOT);
    return before === null || before.text === task ? null : titleOf(before.text);
  } catch {
    return null; // not readable, and overwritten now
  }
}

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const prompt = input.prompt;
  if (typeof prompt !== 'string') return;
  const at = new Date().toISOString();
  const sessionId = typeof input.session_id === 'string' ? input.session_id : 'unknown';
  fireCanary(ROOT, 'UserPromptSubmit', input, at);

  if (/^\/lab(?:-resume|-review)?(?:\s|$)/.test(prompt.trim()) && typeof input.transcript_path === 'string') {
    closeBooks(input.transcript_path, sessionId);
  }
  const task = taskOf(prompt);
  if (task !== null) {
    const replaces = replacedBy(task);
    savePendingTask(ROOT, { text: task, promptSha256: sha256(prompt), sessionId, at, ...(replaces === null ? {} : { replaces }) });
    return;
  }

  const branch = currentBranch(ROOT);
  if (branch === null) return;
  let recorded = null;
  let holdsPr = false;
  updateState(ROOT, branch, (state) => {
    const verdict = judgeMessage(prompt, state.pendingCard, overCeiling(state.budget));
    if (!verdict.record) return;
    const { reply } = verdict;
    state.approvals.push({ kind: reply.kind, value: reply.text, promptSha256: sha256(prompt), at });
    if (reply.kind === 'budget') state.budget.raisesUsd.push(Number(reply.usd));
    if (reply.kind === 'lane') {
      // `lane <x>` only raises: at or below the effective lane it records nothing more.
      const before = state.lane.effective;
      state.lane.raised = maxLane(state.lane.raised, reply.lane);
      state.lane.effective = maxLane(state.lane.effective, reply.lane);
      holdsPr = state.phase === 'ci' && state.lane.effective !== before;
    }
    if (reply.kind === 'stop') holdsPr = state.phase === 'ci';
    if (verdict.answersCard) delete state.pendingCard;
    recorded = reply;
  });
  // What a hook prints here is added to the lead's context.
  if (recorded !== null) console.log(`lab: recorded Connor's reply \`${recorded.text}\`.`);
  if (holdsPr) console.log('The PR is out, and GitHub merges it by itself once its checks are green. Run `npm run lab -- resume` now: it holds the PR.');
}

try {
  main();
} catch (error) {
  // A broken prompt hook must not swallow what Connor typed. The reply is then simply not
  // recorded, and the script that needed it says so.
  process.stderr.write(`lab prompt hook: nothing recorded (${error.message})\n`);
}
