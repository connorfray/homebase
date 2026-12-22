// `lab status --retro` (PROTOCOL.md section 11, "Lessons"): what /lab-retro reads. It
// lists the recent changes on this machine with what went wrong in each: failed and
// flaky checks, review findings and what became of them, Connor's replies, and the
// lead's notes. It reads only the lab's own state under .lab/work/; no GitHub calls.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, loadFindings } from './findings.mjs';
import { readNotes } from './flow.mjs';
import { workDir } from './state.mjs';

// Every change that has state here: [{branch, state, changedAt}], newest first. A state
// file that cannot be read is listed with `state: null`, not skipped.
export function listChanges(root) {
  const base = workDir(root);
  if (!existsSync(base)) return [];
  const changes = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (entry.name === 'state.json') {
        const file = join(dir, entry.name);
        let state = null;
        try {
          state = JSON.parse(readFileSync(file, 'utf8'));
        } catch {
          // listed as unreadable
        }
        changes.push({ branch: relative(base, dir).split(sep).join('/'), state, changedAt: statSync(file).mtimeMs });
      }
    }
  };
  walk(base);
  return changes.sort((a, b) => b.changedAt - a.changedAt || (a.branch < b.branch ? -1 : 1));
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);
const WHY = { 'zero-tests': 'no test ran', 'no-report': 'no test report', assertion: 'a test failed', error: 'an error', timeout: "stopped at the lab's time limit", unmapped: 'unmapped', found: 'problems found' };

// The lines for one change.
function changeLines(root, { branch, state }) {
  if (state === null) return [`## ${branch}`, 'The state file could not be read.'];
  const lines = [`## ${branch} (lane ${state.lane?.effective ?? '?'}, step ${state.phase ?? '?'})`, `Task: ${clip(String(state.task?.text ?? '').replace(/\s+/g, ' '), 200)}`];
  // The red runs of `lab red` are failures on purpose: they are not listed as failed.
  const checks = (state.checks ?? []).filter((check) => !String(check.name).startsWith('red:'));
  const failed = checks.filter((check) => check.exit !== 0);
  if (failed.length > 0) lines.push(`Failed checks: ${failed.map((check) => `${check.name} (${WHY[check.failKind] ?? check.failKind})`).join(', ')}`);
  const flaky = checks.filter((check) => check.flaky);
  if (flaky.length > 0) lines.push(`Flaky: ${flaky.map((check) => check.name).join(', ')}`);
  let findings = [];
  try {
    findings = loadFindings(root, branch).map((entry) => entry.finding);
  } catch (error) {
    lines.push(`Findings could not be read (${error.message.split('\n')[0]}).`);
  }
  if (findings.length > 0) {
    lines.push(`Findings: ${findings.length}`);
    for (const finding of findings.slice(0, 8)) lines.push(`- ${describe(finding)}`);
    if (findings.length > 8) lines.push(`- and ${findings.length - 8} more`);
  }
  const lane = state.lane ?? {};
  if (lane.predicted && lane.effective && lane.predicted !== lane.effective) lines.push(`Lane: predicted ${lane.predicted}, ended ${lane.effective}.`);
  const replies = (state.approvals ?? []).map((approval) => approval.kind);
  if (replies.length > 0) lines.push(`Connor's replies: ${replies.join(', ')}`);
  for (const decision of state.decisions ?? []) lines.push(`Decision (${decision.by}): ${clip(`${decision.question} -> ${decision.choice}`, 160)}`);
  const budget = state.budget;
  if (budget) {
    const raised = (budget.raisesUsd ?? []).length;
    lines.push(`Spend: $${Number(budget.prSpendUsd ?? 0).toFixed(2)} of $${Number(budget.ceilingUsd ?? 0).toFixed(2)}${raised > 0 ? `, raised ${raised} times` : ''}.`);
  }
  const notes = readNotes(root, branch).split('\n').filter((line) => line.startsWith('- '));
  for (const note of notes.slice(-4)) lines.push(`Note: ${clip(note.slice(2), 200)}`);
  return lines;
}

// `lab status --retro`: the last `limit` changes.
export function retroLines({ root, limit = 10 }) {
  const changes = listChanges(root);
  if (changes.length === 0) return ['No lab changes are recorded on this machine yet.'];
  const shown = changes.slice(0, limit);
  const lines = [`Recent lab changes (${shown.length} of ${changes.length}), newest first:`];
  for (const change of shown) lines.push('', ...changeLines(root, change));
  lines.push('', 'This lists only changes whose state is still under .lab/work/ on this machine.');
  return lines;
}
