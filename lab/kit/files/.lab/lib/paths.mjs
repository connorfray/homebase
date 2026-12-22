// Path resolution for the guard (PROTOCOL.md section 12): turns a path as a tool wrote it
// (absolute or relative, either slash, with "..", "~" or symbolic links) into the
// repo-relative POSIX path the rules are written in. A path in another checkout of the
// same repository (`git worktree add`) also gets its path inside that checkout.

import { readFileSync, realpathSync, statSync } from 'node:fs';
import nodePath from 'node:path';

// A path as the shell means it: `~` is the user's home folder, and Git Bash on Windows
// spells C:\Users as /c/Users.
function expand(raw, { home, path }) {
  let p = String(raw);
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(home, p.slice(1));
  return path.sep === '\\' ? p.replace(/^\/([A-Za-z])(\/|$)/, '$1:/') : p;
}

// Where a git command works: the folder it runs in, and the options that name another
// repository there.
//   spec  {dirs, gitDir?, workTree?}: the folders that `cd` and -C move to, in order, and
//         what --git-dir and --work-tree, or their variables, name
export function gitPlace({ dirs, gitDir, workTree }, { cwd, home, path = nodePath }) {
  const at = (...folders) => path.resolve(...folders.map((folder) => expand(folder, { home, path })));
  const dir = at(cwd, ...dirs);
  const options = [];
  if (gitDir !== undefined) options.push(`--git-dir=${at(dir, gitDir)}`);
  if (workTree !== undefined) options.push(`--work-tree=${at(dir, workTree)}`);
  return { dir, options };
}

// Resolves symbolic links and junctions in the part of `abs` that exists. Returns
// {start, real}: the real path of that part, and the whole path with the rest put back.
// A file that is about to be created has no real path of its own yet. `start` is null
// when no part of the path can be read.
function realpathNearest(abs, path, realpath) {
  const rest = [];
  let current = abs;
  for (;;) {
    try {
      const start = realpath(current);
      return { start, real: path.join(start, ...rest) };
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return { start: null, real: abs };
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isInside(path, parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Runs a file-system call, with null for a file that is not there. Any other error is
// thrown, and the guard then denies the call.
function ifThere(fn) {
  try {
    return fn();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

// The git folder that all checkouts of one repository share, for the checkout whose top
// folder is `top`, or null when `top` is not one. In the main checkout it is .git itself.
// In a linked one .git is a file that names the checkout's own part of that folder, and
// the `commondir` file there leads back to the whole.
function sharedGitDir(top, path, realpath) {
  const entry = path.join(top, '.git');
  const stat = ifThere(() => statSync(entry));
  if (stat === null) return null;
  if (stat.isDirectory()) return realpathNearest(entry, path, realpath).real;
  const own = /^gitdir: *(.+)$/m.exec(readFileSync(entry, 'utf8'))?.[1].trim();
  if (!own) return null;
  const ownDir = path.resolve(top, own);
  const common = ifThere(() => readFileSync(path.join(ownDir, 'commondir'), 'utf8'))?.trim() ?? '.';
  return realpathNearest(path.resolve(ownDir, common), path, realpath).real;
}

// Returns checkoutOf(start): the top folder of the checkout of root's repository that
// holds `start`, or null. The innermost one counts: git keeps a checkout that lies inside
// another one apart from it. Folders of other repositories in between do not end the
// search, so a new .git folder cannot hide what is above it.
function createCheckoutFinder(root, path, realpath) {
  let ours;
  return function checkoutOf(start) {
    for (let dir = start; ; dir = path.dirname(dir)) {
      const shared = sharedGitDir(dir, path, realpath);
      if (shared !== null) {
        ours ??= sharedGitDir(root, path, realpath);
        if (ours !== null && path.relative(ours, shared) === '') return dir;
      }
      if (path.dirname(dir) === dir) return null;
    }
  };
}

// Returns resolve(raw, dirs?) -> {repo, other, userClaude}:
//   repo        the repo-relative POSIX path ("" for the root), or null outside the repo
//   other       {top, path} when the path is in another checkout of this repository,
//               beside the root or inside it: that checkout's top folder and the POSIX
//               path inside it; null otherwise
//   userClaude  true when the path is in the user's ~/.claude folder
export function createPathResolver({ root, cwd, home, path = nodePath, realpath = realpathSync.native }) {
  const realRoot = realpathNearest(path.resolve(root), path, realpath).real;
  const realUserClaude = realpathNearest(path.resolve(home, '.claude'), path, realpath).real;
  const checkoutOf = createCheckoutFinder(realRoot, path, realpath);
  // `dirs` are folders that `cd` commands moved to, in order, before the path is read.
  return function resolve(raw, dirs = []) {
    const abs = path.resolve(...[cwd, ...dirs, raw].map((one) => expand(one, { home, path })));
    const { start, real } = realpathNearest(abs, path, realpath);
    const from = (folder) => path.relative(folder, real).split(path.sep).join('/');
    const top = start === null ? null : checkoutOf(start);
    return {
      repo: isInside(path, realRoot, real) ? from(realRoot) : null,
      other: top === null || path.relative(realRoot, top) === '' ? null : { top, path: from(top) },
      userClaude: isInside(path, realUserClaude, real),
    };
  };
}
