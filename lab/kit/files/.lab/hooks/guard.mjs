#!/usr/bin/env node
// The guard hook (PROTOCOL.md section 12). Claude Code runs it before each matched tool
// call, with the call as JSON on stdin. Exit 0 lets the call go on to Claude Code's own
// permission rules; exit 2 blocks it and shows stderr to Claude as the reason.
//
// It fails closed: anything it cannot read or decide is a denial. The settings entry
// also sets `onFailure: "block"` and a timeout, for a crash or a hang.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { currentBranch, isIgnored, tryGit } from '../lib/git.mjs';
import { decide } from '../lib/guard.mjs';
import { createPathResolver } from '../lib/paths.mjs';
import { assertValid } from '../lib/schema.mjs';
import { approvalsOf, loadSchema, readState, recordCanary, updateState } from '../lib/state.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);
// A reply that lifts a denial, by rule. The denial writes the pending card, since the
// lead cannot write state itself.
const LIFTED_BY = { G7: 'gate change', G12: 'allow web', G13: 'budget +<N>' };

function block(reason) {
  process.stderr.write(`${reason}\n`);
  process.exit(2);
}

// The CLI version, from the transcript (its lines carry it). "unknown" when it cannot be
// read: the canary is still written, and `lab start` then refuses to count it.
function cliVersion(transcriptPath) {
  try {
    for (const line of readFileSync(transcriptPath, 'utf8').split('\n', 50)) {
      const version = line && JSON.parse(line).version;
      if (typeof version === 'string') return version;
    }
  } catch {
    // no transcript yet, or not readable
  }
  return 'unknown';
}

// The branch of the repository a git command names with `cd`, -C, --git-dir or
// --work-tree. Null means "not a branch" (detached); a throw means "cannot tell".
function repoAt(cwd, spec) {
  const dir = resolve(cwd, ...spec.dirs);
  const args = [];
  if (spec.gitDir !== undefined) args.push(`--git-dir=${resolve(dir, spec.gitDir)}`);
  if (spec.workTree !== undefined) args.push(`--work-tree=${resolve(dir, spec.workTree)}`);
  if (tryGit([...args, 'rev-parse', '--git-dir'], { cwd: dir }) === null) {
    throw new Error('not a git repository');
  }
  const branch = tryGit([...args, 'symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: dir });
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
  const state = branch === null ? null : readState(ROOT, branch);
  const context = {
    // With no change in progress there is no lane yet: rules for every lane still apply.
    lane: state?.lane.effective ?? 'standard',
    branch: branch ?? undefined,
    agentType,
    approvals: approvalsOf(state),
    budget: state?.budget,
    repoAt: (spec) => repoAt(cwd, spec),
    resolvePath: createPathResolver({ root: ROOT, cwd, home: homedir() }),
    isIgnored: (repoPath) => isIgnored(ROOT, repoPath),
  };
  const result = decide({ tool, input: input.tool_input }, context, rules);

  // The canary shows that this hook ran in this session; it is not part of the decision.
  try {
    recordCanary(ROOT, {
      event: 'PreToolUse',
      cliVersion: cliVersion(input.transcript_path),
      permissionMode: typeof input.permission_mode === 'string' ? input.permission_mode : 'unknown',
      sessionId: typeof input.session_id === 'string' ? input.session_id : 'unknown',
      at: new Date().toISOString(),
    });
  } catch {
    // `lab doctor` reports a missing canary
  }

  if (result.decision === 'allow') {
    if (result.log && branch !== null) {
      const what = input.tool_input?.url ?? input.tool_input?.query ?? '';
      updateState(ROOT, branch, (s) => {
        s.outsideText.push(`${tool} ${String(what).slice(0, 200)}`.trim());
      });
    }
    return;
  }
  const reply = LIFTED_BY[result.rule];
  let card = '';
  if (reply && branch !== null && state !== null && !/does not lift|not on the lab's list/.test(result.reason)) {
    updateState(ROOT, branch, (s) => {
      s.pendingCard = { id: `guard-${result.rule}`, replies: [reply, 'stop'] };
    });
    card = ` Connor can lift this by typing \`${reply}\` as his whole message.`;
  }
  block(`lab guard ${result.rule}: ${result.reason}${card}`);
}

try {
  main();
} catch (error) {
  block(`lab guard: denied, because the guard could not decide (${error.message}). See "When the guard breaks" in lab/PROTOCOL.md section 12.`);
}
