// Path resolution for the guard (PROTOCOL.md section 12): turns a path as a tool wrote it
// (absolute or relative, either slash, with "..", "~" or symbolic links) into the
// repo-relative POSIX path the rules are written in.

import { realpathSync } from 'node:fs';
import nodePath from 'node:path';

// Resolves symbolic links and junctions in the part of `abs` that exists, then puts the
// rest back. A file that is about to be created has no real path of its own yet.
function realpathNearest(abs, path, realpath) {
  const rest = [];
  let current = abs;
  for (;;) {
    try {
      return path.join(realpath(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return abs;
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isInside(path, parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Returns resolve(raw, dirs?) -> {repo, userClaude}:
//   repo        the repo-relative POSIX path ("" for the root), or null outside the repo
//   userClaude  true when the path is in the user's ~/.claude folder
export function createPathResolver({ root, cwd, home, path = nodePath, realpath = realpathSync.native }) {
  const realRoot = realpathNearest(path.resolve(root), path, realpath);
  const realUserClaude = realpathNearest(path.resolve(home, '.claude'), path, realpath);
  const windows = path.sep === '\\';
  const expand = (raw) => {
    let p = String(raw);
    if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(home, p.slice(1));
    // Git Bash spells C:\Users as /c/Users.
    return windows ? p.replace(/^\/([A-Za-z])(\/|$)/, '$1:/') : p;
  };
  // `dirs` are folders that `cd` commands moved to, in order, before the path is read.
  return function resolve(raw, dirs = []) {
    const real = realpathNearest(path.resolve(cwd, ...dirs.map(expand), expand(raw)), path, realpath);
    const inRepo = isInside(path, realRoot, real);
    return {
      repo: inRepo ? path.relative(realRoot, real).split(path.sep).join('/') : null,
      userClaude: isInside(path, realUserClaude, real),
    };
  };
}
