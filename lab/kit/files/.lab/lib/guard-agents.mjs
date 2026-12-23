// Guard rules for subagents, outside text and MCP tools (PROTOCOL.md sections 9 and 12):
//   G10  the Agent tool starts only lab-reviewer, with the exact brief prompt and no
//        model, lab-scout, or an agent the project lists under `extraAgents`
//   G11  a lab-reviewer's report must match its brief, the current tree and the schema
//   G12  WebFetch, WebSearch and MCP tools: outside text is logged, denied on critical
//        changes unless Connor typed `allow web`; an MCP tool that is not on the read-only
//        allowlist or the project's `extraMcpTools` is denied in every lane. The lab's own
//        tools and two of the desktop app's are neither outside text nor denied
//   G14  MCP tools that merge, delete, or write files or branches on GitHub
//   GC5  a lab-reviewer may not read lab state, ignored files, .git/ or another working
//        copy of the repository, so nothing left there can coach it

import { deny, denyUntil } from './guard-util.mjs';
import { checkCapture } from './review.mjs';

export const AGENT_TOOL = 'Agent';
export const WEB_TOOLS = new Set(['WebFetch', 'WebSearch']);
export const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);
export const isMcpTool = (tool) => tool.startsWith('mcp__');

const REVIEW_PROMPT = /^Read \.lab\/work\/(.+)\/review-brief-([1-9]\d*)-([1-9]\d*)\.md and follow it\.$/;
// homebase-lab's own tools, under whatever name the connector gives the server.
const LAB_TOOL = /^mcp__[A-Za-z0-9_-]*homebase[_-]lab__lab_[a-z_]+$/;
// Two tools of the Claude desktop app, which asks its sessions to call them: the plan pane
// and the box under a closing message. They only draw in the app. They are named one by
// one, since others of the app start sessions and tasks.
const APP_TOOLS = new Set(['mcp__ccd_turn__update_plan', 'mcp__ccd_turn__wrap_up']);
// The action an MCP tool name ends in, after the server part.
const GITHUB_WRITE =
  /^(merge_|delete_|push_|create_or_update_file|create_branch|create_repository|fork_repository|update_ref|update_pull_request_branch|enable_.*auto_?merge)/i;

const mcpAction = (tool) => tool.slice(tool.lastIndexOf('__') + 2);

function onAllowlist(tool, allowlist) {
  return allowlist.some((entry) =>
    entry.endsWith('*') ? tool.startsWith(entry.slice(0, -1)) : entry === tool,
  );
}

// What the project lets its sessions use beyond the lab's own (state.mjs, projectExtras).
// Without that function in the context, nothing.
const extrasOf = (context) => context.extras?.() ?? { agents: [], mcpTools: [] };
const unread = (extras) => (extras.problem ? ` (.lab/project.json could not be read: ${extras.problem})` : '');

// True for an agent the project lists. A listed name never stands in for the lab's own
// agents, whose dispatch is checked word for word, or for a fork, which would carry the
// lead's whole conversation with it.
const isExtraAgent = (type, listed) => typeof type === 'string' && type !== 'fork' && !type.startsWith('lab-') && listed.includes(type);

export function decideAgent(call, active, context) {
  if (!active.has('G10')) return null;
  const input = call.input ?? {};
  const type = input.subagent_type;
  if (input.run_in_background === true) {
    return deny('G10', 'lab subagents run in the foreground, so their report is captured');
  }
  if (type === 'lab-scout') return null;
  if (type !== 'lab-reviewer') {
    const extras = extrasOf(context);
    if (isExtraAgent(type, extras.agents)) return null;
    return deny(
      'G10',
      `only lab-reviewer, lab-scout and the agents listed under extraAgents in .lab/project.json may be started, not ${type ?? 'an agent with no name'}${unread(extras)}`,
    );
  }
  if (input.model !== undefined) {
    return deny('G10', 'a lab-reviewer dispatch may not set a model: the agent file pins it');
  }
  const m = REVIEW_PROMPT.exec(typeof input.prompt === 'string' ? input.prompt : '');
  if (!m || typeof context.branch !== 'string' || m[1] !== context.branch) {
    return deny(
      'G10',
      'a lab-reviewer prompt must be exactly the line `npm run lab -- review-brief` printed, for this branch',
    );
  }
  return null;
}

export function decideOutside(call, active, context, rules) {
  const { tool } = call;
  const mcp = isMcpTool(tool);
  if (mcp && (LAB_TOOL.test(tool) || APP_TOOLS.has(tool))) return null;
  if (mcp && GITHUB_WRITE.test(mcpAction(tool))) {
    // G12 leaves these to G14, so removing G14 is what lets them through.
    return active.has('G14')
      ? deny('G14', `${tool} merges, deletes or writes on GitHub: the lab scripts do that, never the session`)
      : null;
  }
  if (!active.has('G12')) return null;
  if (mcp && !onAllowlist(tool, rules.mcpReadOnly)) {
    const extras = extrasOf(context);
    if (!onAllowlist(tool, extras.mcpTools)) {
      return deny('G12', `${tool} is not on the lab's list of read-only MCP tools, or under extraMcpTools in .lab/project.json${unread(extras)}`);
    }
  }
  if (context.lane === 'critical' && !context.approvals?.allowWeb) {
    return denyUntil(
      'G12',
      'outside text is not read during a critical change. Show Connor the card that offers `allow web` and stop',
      'allow web',
    );
  }
  // Allowed, and the hook records it as outside text.
  return { decision: 'allow', log: 'G12' };
}

// G11: a lab-reviewer's report, delivered through SubagentHandback, must pass the capture
// checks of section 9. A denial names the reason, and Claude Code asks the reviewer to
// call again. Reports from other agents are not the lab's to judge.
//   context.capture()  returns {briefs, headTree, clean, schema} for the current branch
export function decideHandback(call, active, context) {
  if (!active.has('G11') || context.agentType !== 'lab-reviewer') return null;
  let inputs;
  try {
    inputs = context.capture();
  } catch (error) {
    return deny('G11', `the report cannot be checked (${error.message})`);
  }
  const result = checkCapture({ message: call.input?.message, ...inputs });
  return result.ok ? null : deny('G11', `${result.reason}. Call SubagentHandback again with the corrected report`);
}

const NODE_MODULES = /(^|\/)node_modules(\/|$)/i;
const HIDDEN_NAME = /(^|[/\\*])\.(lab[/\\]+work|git|claude[/\\]+worktrees)([/\\*]|$)/i;

// Read, Grep and Glob. Only a lab-reviewer is restricted; every other agent returns at
// once, and no other rule applies to these tools.
export function decideRead(call, active, context) {
  if (!active.has('GC5') || context.agentType !== 'lab-reviewer') return null;
  const input = call.input ?? {};
  const why = 'a reviewer reads only the repository as committed, its brief and its diff';
  for (const pattern of [input.glob, input.pattern].filter((p) => typeof p === 'string')) {
    // Grep's `pattern` is a search expression, not a path: only Glob's is checked.
    if (pattern === input.pattern && call.tool !== 'Glob') continue;
    if (HIDDEN_NAME.test(pattern)) return deny('GC5', `${pattern}: ${why}`);
  }
  const raw = input.file_path ?? input.path;
  if (raw === undefined) {
    return call.tool === 'Read' ? deny('GC5', 'the Read call names no file') : null;
  }
  let resolved;
  try {
    resolved = context.resolvePath(raw);
  } catch {
    return deny('GC5', `cannot resolve the path ${raw}`);
  }
  const { repo, other } = resolved;
  if (repo === null) return deny('GC5', `${raw} is outside the repository: ${why}`);
  const lower = repo.toLowerCase();
  if (lower === '.git' || lower.startsWith('.git/')) return deny('GC5', `${raw} is in .git/: ${why}`);
  if (other || lower === '.claude/worktrees' || lower.startsWith('.claude/worktrees/')) return deny('GC5', `${raw} is in another working copy: ${why}`);
  if (lower === '.lab/work' || lower.startsWith('.lab/work/')) {
    const folder = `.lab/work/${context.branch}/`.toLowerCase();
    const own =
      typeof context.branch === 'string' &&
      lower.startsWith(folder) &&
      /^(review-brief-\d+-\d+\.md|review-diff-\d+\.patch)$/.test(lower.slice(folder.length));
    return own ? null : deny('GC5', `${raw} is lab state: ${why}`);
  }
  if (NODE_MODULES.test(repo)) return null;
  let ignored;
  try {
    ignored = context.isIgnored(repo);
  } catch {
    ignored = true;
  }
  return ignored ? deny('GC5', `${raw} is an ignored file: ${why}`) : null;
}
