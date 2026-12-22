// Guard rules for protected files (PROTOCOL.md section 12):
//   G7  kit, workflow and Claude settings files, unless Connor typed `gate change`
//   G8  lab state under .lab/work/, except the brief
//   G9  .claude/settings.local.json and the user's ~/.claude folder; nothing lifts it
// They hold in every checkout of the repository, not only in the one the session's lab
// runs from. classifyPath() is shared by the file tools here and by shell writes.

import { firstFileMatch } from './glob.mjs';
import { deny, denyUntil, strictest } from './guard-util.mjs';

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
export const isUnder = (path, folder) => {
  const lower = path.toLowerCase();
  return lower === folder || lower.startsWith(`${folder}/`);
};

// Where a resolved path lies in the checkouts of this repository: [{path, folder}], with
// the path as it reads inside that checkout. `folder` is null for the session's own
// checkout, and for an agent's under .claude/worktrees/, which works on the same change.
// Any other checkout holds another branch, so it is named by its top folder.
export function placesOf({ repo, other }) {
  const places = repo === null ? [] : [{ path: insideCheckout(repo), folder: null }];
  const path = other ? insideCheckout(other.path) : null;
  // An agent's checkout is both, and its prefix is off already.
  if (path !== null && path !== places[0]?.path) places.push({ path, folder: other.top });
  return places;
}

// The G7 denial for a write that `gate change` lifts. The reply is recorded on the change
// in progress, so without one there is nothing it could lift.
export function denyGateFile(what, context) {
  if (context.changeOpen === false) {
    return deny('G7', `${what}. No lab change is in progress here, so typing \`gate change\` lifts nothing: tell Connor the edit needs a change started with /lab, or is his to make by hand, and stop`);
  }
  return denyUntil('G7', `${what}. Show Connor the card that offers \`gate change\` and stop`, 'gate change');
}

// Git's own record of a checkout: the .git at its top, and the folder in the shared .git
// that a linked one's .git file leads to. The path resolver finds a checkout by them, so
// moving one away would end the protection of every file in it.
const isCheckoutRecord = (path) => path.toLowerCase() === '.git' || isUnder(path, '.git/worktrees');

function classifyPlace({ path, folder }, shown, active, context) {
  if (active.has('G7') && isCheckoutRecord(path)) {
    return deny('G7', `${shown} is how git and the guard know a checkout, so a session may not change it by hand: \`git worktree\` adds, moves and removes checkouts`);
  }
  if (active.has('G9') && firstFileMatch(G9_GLOBS, path)) {
    return deny('G9', `${shown} can switch the lab's hooks off, so a session may not change it`);
  }
  if (isUnder(path, '.lab/work')) {
    const brief = path.toLowerCase().endsWith('/brief.md');
    if (brief || !active.has('G8')) return null;
    return deny('G8', `${shown} is lab state: only the lab scripts write it`);
  }
  if (isUnder(path, '.lab/tmp') || !active.has('G7') || !firstFileMatch(G7_GLOBS, path)) return null;
  const what = `${shown} is a kit, workflow or Claude settings file`;
  // An approval is for one PR, and another checkout is another branch.
  if (folder !== null) {
    return deny('G7', `${what} in another checkout of this repository, where typing \`gate change\` here lifts nothing: tell Connor the edit needs Claude started from a terminal in ${folder}, and stop`);
  }
  return context.approvals?.gateChange ? null : denyGateFile(what, context);
}

// Which rule protects a resolved path ({repo, other, userClaude} from the path resolver),
// given the rules that are active. Returns a denial or null.
//   context.approvals   Connor's recorded replies for the change in progress
//   context.changeOpen  false when no lab change is in progress
export function classifyPath(resolved, shown, active, context) {
  if (resolved.userClaude && active.has('G9')) {
    return deny('G9', `${shown} is in your user .claude folder, which a session may not change`);
  }
  return strictest(placesOf(resolved).map((place) => classifyPlace(place, shown, active, context)));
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
