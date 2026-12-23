#!/usr/bin/env node
// The Stop hook (PROTOCOL.md section 12). When the lead is about to stop with a change in
// progress whose checks have not passed on the current tree, it nudges once: exit 2 with
// the reason keeps the lead going for one more turn. It never nudges twice in a row, and
// it fails open: a nudge is a reminder, not a gate (the receipt and the gate are).

import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { currentBranch, status, treeOf } from '../lib/git.mjs';
import { fireCanary } from '../lib/hook-util.mjs';
import { pendingTask } from '../lib/start.mjs';
import { readState } from '../lib/state.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

// Why the lead should not stop yet, or null.
function reasonToContinue(input) {
  if (input.stop_hook_active === true) return null; // already nudged for this stop
  const branch = currentBranch(ROOT);
  const state = branch === null ? null : readState(ROOT, branch);
  if (state === null || state.phase === 'shipped') return null; // no change in progress
  if (state.pendingCard !== undefined) return null; // waiting for Connor's reply
  const task = pendingTask(ROOT);
  if (task !== null && task.waitsFor !== branch) return null; // he has yet to say which goes first
  // Uncommitted changes outside ignored paths mean no check has seen this tree.
  if (status(ROOT).length > 0) {
    return 'there are uncommitted changes, so the checks have not run on what is here now';
  }
  const tree = treeOf(ROOT, 'HEAD');
  if (tree === treeOf(ROOT, state.base)) return null; // nothing changed yet
  const here = state.checks.filter((check) => check.tree === tree);
  if (here.length === 0) return 'no check has run on the current tree';
  if (here.some((check) => check.exit !== 0 && !check.flaky)) return 'a check failed on the current tree';
  return null;
}

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  fireCanary(ROOT, 'Stop', input);
  const reason = reasonToContinue(input);
  if (reason !== null) {
    process.stderr.write(`lab: before you stop, ${reason}. Run \`npm run lab -- next\` and do what it prints.\n`);
    process.exit(2);
  }
} catch {
  // fail open
}
