#!/usr/bin/env node
// The guard hook (PROTOCOL.md section 12). Claude Code runs it before each matched tool
// call, with the call as JSON on stdin. Exit 0 lets the call go on to Claude Code's own
// permission rules; exit 2 blocks it and shows stderr to Claude as the reason.
//
// It fails closed: anything it cannot read or decide is a denial. The settings entry
// also sets `onFailure: "block"` and a timeout, for a crash or a hang.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { agentTranscript, captureInputs, meterTranscript } from '../lib/capture.mjs';
import { currentBranch, isIgnored, tryGit } from '../lib/git.mjs';
import { decide } from '../lib/guard.mjs';
import { fireCanary } from '../lib/hook-util.mjs';
import { createPathResolver, gitPlace } from '../lib/paths.mjs';
import { assertValid } from '../lib/schema.mjs';
import { approvalsOf, loadSchema, projectExtras, readState, updateState } from '../lib/state.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);

function block(reason) {
  process.stderr.write(`${reason}\n`);
  process.exit(2);
}

// The branch of the repository a git command names with `cd`, -C, --git-dir or
// --work-tree. Null means "not a branch" (detached); a throw means "cannot tell".
function repoAt(cwd, spec) {
  const { dir, options } = gitPlace(spec, { cwd });
  if (tryGit([...options, 'rev-parse', '--git-dir'], { cwd: dir }) === null) {
    throw new Error('not a git repository');
  }
  const branch = tryGit([...options, 'symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: dir });
  return { branch: branch === null ? null : branch.trim() };
}

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const tool = input.tool_name;
  if (typeof tool !== 'string') throw new Error('the hook input names no tool');
  const agentType = typeof input.agent_type === 'string' ? input.agent_type : undefined;
  // Reads by anyone but a reviewer are never restricted: return at once.
  if (READ_TOOLS.has(tool) && agentType !== 'lab-reviewer') return;

  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const rules = assertValid(
    loadSchema('rules'),
    JSON.parse(readFileSync(join(ROOT, '.lab', 'rules.json'), 'utf8')),
    '.lab/rules.json',
  );
  const branch = currentBranch(ROOT);
  // A change that is merged is over: no lane, no budget and no card of its own.
  const inProgress = () => {
    const found = branch === null ? null : readState(ROOT, branch);
    return found?.phase === 'shipped' ? null : found;
  };
  let state = inProgress();
  // The budget brake (G13) needs the PR's spend: price the new part of the caller's own
  // transcript, the lead's or a subagent's. A project's own agents have no turn limit of
  // the lab's, so waiting until one stops would let it run far past the ceiling. This
  // fails open: a meter that cannot run never blocks a call by itself. A new session's
  // transcript may not be written yet: nothing is lost, the next call reads it.
  const transcript = agentType === undefined ? input.transcript_path : agentTranscript(input);
  if (state !== null && typeof transcript === 'string' && existsSync(transcript)) {
    try {
      const prices = assertValid(loadSchema('prices'), JSON.parse(readFileSync(join(ROOT, '.lab', 'prices.json'), 'utf8')), '.lab/prices.json');
      meterTranscript(ROOT, branch, transcript, typeof input.session_id === 'string' ? input.session_id : 'unknown', prices);
      state = inProgress();
    } catch {
      // the spend stays as it was
    }
  }
  const context = {
    // With no change in progress there is no lane yet: rules for every lane still apply.
    lane: state?.lane.effective ?? 'standard',
    branch: branch ?? undefined,
    agentType,
    approvals: approvalsOf(state),
    changeOpen: state !== null,
    budget: state?.budget,
    repoAt: (spec) => repoAt(cwd, spec),
    resolvePath: createPathResolver({ root: ROOT, cwd, home: homedir() }),
    isIgnored: (repoPath) => isIgnored(ROOT, repoPath),
    // The project's own agents and MCP tools, for G10 and G12.
    extras: () => projectExtras(ROOT),
    // What G11 checks a reviewer's report against.
    capture: () => captureInputs(ROOT, branch),
  };
  const result = decide({ tool, input: input.tool_input }, context, rules);

  // The canary shows that this hook ran in this session; it is not part of the decision.
  fireCanary(ROOT, 'PreToolUse', input);

  if (result.decision === 'allow') {
    if (result.log && branch !== null) {
      const what = input.tool_input?.url ?? input.tool_input?.query ?? '';
      updateState(ROOT, branch, (s) => {
        s.outsideText.push(`${tool} ${String(what).slice(0, 200)}`.trim());
      });
    }
    return;
  }
  let card = '';
  if (result.reply && state !== null) {
    // The denial writes the pending card, since the lead cannot write state itself.
    // `budget +<N>` is recorded in a pause whatever card waits, so that one is left alone.
    updateState(ROOT, branch, (s) => {
      if (result.rule === 'G13' && s.pendingCard !== undefined) return;
      s.pendingCard = { id: `guard-${result.rule}`, replies: [result.reply, 'stop'] };
    });
    card = ` Connor can lift this by typing \`${result.reply}\` as his whole message.`;
  }
  block(`lab guard ${result.rule}: ${result.reason}${card}`);
}

try {
  main();
} catch (error) {
  block(`lab guard: denied, because the guard could not decide (${error.message}). See "When the guard breaks" in lab/PROTOCOL.md section 12.`);
}
