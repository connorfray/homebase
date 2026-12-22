#!/usr/bin/env node
// The managed copy of the guard (PROTOCOL.md Stage 5d). `lab.mjs install-managed` puts
// it in an admin-only folder, next to a copy of the kit's own files in `kit/`, and names
// it in the managed settings file. Managed hooks keep running when other settings turn
// hooks off, so a force push is still denied with `disableAllHooks` in a local file.
//
// It acts only in a repo that has the kit (`.lab/lock.json` at its root) and returns at
// once anywhere else: every Claude Code session on the laptop runs it.
//
// It decides with the admin copy of the rules, not the project's, and changes nothing:
// no state, no canary, no meter. The project's own guard hook does those when it runs.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);

function block(reason) {
  process.stderr.write(`${reason}\n`);
  process.exit(2);
}

// The nearest folder at or above `start` that holds .lab/lock.json, or null.
function kitRoot(start) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.lab', 'lock.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// The repository this call belongs to. `here` is the kit folder its cwd is in. That may
// be another checkout of the repository than the one the session was started in: an agent's
// own under .claude/worktrees/, or one beside the project. The session's lab change, and
// so Connor's approvals, are in the folder it was started in, as they are for the project's
// guard. Claude Code names that folder in CLAUDE_PROJECT_DIR.
async function sessionRoot(here) {
  const started = process.env.CLAUDE_PROJECT_DIR ? kitRoot(process.env.CLAUDE_PROJECT_DIR) : null;
  if (started !== null) {
    const { createPathResolver } = await import(new URL('./kit/lib/paths.mjs', import.meta.url));
    const { repo, other } = createPathResolver({ root: started, cwd: here, home: homedir() })(here);
    if (repo === '' || other?.path === '') return started;
  }
  // Without that name, an agent's checkout belongs to the main one around it.
  const worktrees = dirname(here);
  const claude = dirname(worktrees);
  if (basename(worktrees).toLowerCase() !== 'worktrees' || basename(claude).toLowerCase() !== '.claude') return here;
  return kitRoot(dirname(claude)) ?? here;
}

async function main(input, root) {
  const tool = input.tool_name;
  if (typeof tool !== 'string') throw new Error('the hook input names no tool');
  const agentType = typeof input.agent_type === 'string' ? input.agent_type : undefined;
  if (READ_TOOLS.has(tool) && agentType !== 'lab-reviewer') return;

  const lib = (name) => import(new URL(`./kit/lib/${name}.mjs`, import.meta.url));
  const [{ decide }, { currentBranch, isIgnored, tryGit }, { createPathResolver }, { assertValid }, { approvalsOf, loadSchema, projectExtras, readState }, { captureInputs }] = await Promise.all(
    ['guard', 'git', 'paths', 'schema', 'state', 'capture'].map(lib),
  );
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const rules = assertValid(loadSchema('rules'), JSON.parse(readFileSync(join(HERE, 'kit', 'rules.json'), 'utf8')), 'the managed rules.json');
  const branch = currentBranch(root);
  const state = branch === null ? null : readState(root, branch);
  const repoAt = (spec) => {
    const dir = resolve(cwd, ...spec.dirs);
    const args = [];
    if (spec.gitDir !== undefined) args.push(`--git-dir=${resolve(dir, spec.gitDir)}`);
    if (spec.workTree !== undefined) args.push(`--work-tree=${resolve(dir, spec.workTree)}`);
    if (tryGit([...args, 'rev-parse', '--git-dir'], { cwd: dir }) === null) throw new Error('not a git repository');
    const head = tryGit([...args, 'symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: dir });
    return { branch: head === null ? null : head.trim() };
  };
  const result = decide(
    { tool, input: input.tool_input },
    {
      lane: state?.lane.effective ?? 'standard',
      branch: branch ?? undefined,
      agentType,
      approvals: approvalsOf(state),
      changeOpen: state !== null,
      budget: state?.budget,
      repoAt,
      resolvePath: createPathResolver({ root, cwd, home: homedir() }),
      isIgnored: (repoPath) => isIgnored(root, repoPath),
      // The one thing read from the project: which of its own agents and MCP tools it
      // allows. This guard's own G7 keeps a session from editing that file.
      extras: () => projectExtras(root),
      capture: () => captureInputs(root, branch),
    },
    rules,
  );
  if (result.decision !== 'allow') block(`lab managed guard ${result.rule}: ${result.reason}`);
}

let input = null;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  // decided below
}
const here = kitRoot(typeof input?.cwd === 'string' ? input.cwd : process.cwd());
// Not a lab repo: this guard has no say. Return at once.
if (here !== null) {
  try {
    if (input === null) throw new Error('the hook input is not JSON');
    await main(input, await sessionRoot(here));
  } catch (error) {
    block(`lab managed guard: denied, because the guard could not decide (${error.message}). See "When the guard breaks" in lab/PROTOCOL.md section 12.`);
  }
}
