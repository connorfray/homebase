// Guard rules for protected files (PROTOCOL.md section 12):
//   G7  kit, workflow and Claude settings files, unless Connor typed `gate change`
//   G8  lab state under .lab/work/, except the brief
//   G9  .claude/settings.local.json and the user's ~/.claude folder; nothing lifts it
// classifyPath() is shared by the file tools here and by shell writes.

import { firstFileMatch } from './glob.mjs';
import { deny } from './guard-util.mjs';

export const FILE_TOOLS = { Edit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path' };

const G7_GLOBS = [
  '.lab/**',
  '**/.claude/**',
  '.github/**',
  '.mcp.json',
  '**/CLAUDE.md',
  '**/CLAUDE.local.md',
  '**/AGENTS.md',
];
const G9_GLOBS = ['**/.claude/settings.local.json'];

// True for a path that needs `gate change` (the G7 paths). The gate in CI uses the same
// list, so the session and CI agree on what is protected.
export function isGatePath(repoPath) {
  const lower = repoPath.toLowerCase();
  if (lower.startsWith('.lab/work/') || lower.startsWith('.lab/tmp/')) return false;
  return Boolean(firstFileMatch(G7_GLOBS, repoPath));
}
// An agent with `isolation: worktree` works in its own checkout of the repository, which
// Claude Code keeps under .claude/worktrees/<name>/. A file there is judged by its path
// inside that checkout: app code may change, and the checkout's own .lab/, .claude/ and
// CLAUDE.md files are protected like the main ones. The path resolver has followed ".."
// and links by then, so no path can climb out under cover of the prefix. The checkout's
// own folder is its root (""), as the repository's is.
const WORKTREE = /^\.claude\/worktrees\/[^/]+(\/|$)/i;
export function insideCheckout(repoPath) {
  let path = repoPath;
  while (WORKTREE.test(path)) path = path.replace(WORKTREE, '');
  return path;
}

// True for the folder itself and for everything in it.
const isUnder = (path, folder) => {
  const lower = path.toLowerCase();
  return lower === folder || lower.startsWith(`${folder}/`);
};

// Which rule protects a resolved path ({repo, userClaude} from the path resolver), given
// the rules that are active. Returns a denial or null.
export function classifyPath(resolved, shown, active, context) {
  const { userClaude } = resolved;
  if (userClaude && active.has('G9')) {
    return deny('G9', `${shown} is in your user .claude folder, which a session may not change`);
  }
  if (resolved.repo === null) return null;
  const repo = insideCheckout(resolved.repo);
  if (active.has('G9') && firstFileMatch(G9_GLOBS, repo)) {
    return deny('G9', `${shown} can switch the lab's hooks off, so a session may not change it`);
  }
  if (isUnder(repo, '.lab/work')) {
    const brief = repo.toLowerCase().endsWith('/brief.md');
    if (brief || !active.has('G8')) return null;
    return deny('G8', `${shown} is lab state: only the lab scripts write it`);
  }
  if (isUnder(repo, '.lab/tmp')) return null;
  if (active.has('G7') && firstFileMatch(G7_GLOBS, repo) && !context.approvals?.gateChange) {
    return deny(
      'G7',
      `${shown} is a kit, workflow or Claude settings file. Show Connor the card that offers \`gate change\` and stop`,
    );
  }
  return null;
}

// Edit, Write and NotebookEdit.
export function decideFileTool(call, active, context) {
  if (active.size === 0) return null;
  const raw = call.input?.[FILE_TOOLS[call.tool]];
  if (typeof raw !== 'string' || raw === '') {
    return deny('guard', `the ${call.tool} call names no file`);
  }
  let resolved;
  try {
    resolved = context.resolvePath(raw);
  } catch {
    return deny('guard', `cannot resolve the path ${raw}`);
  }
  return classifyPath(resolved, raw, active, context);
}
