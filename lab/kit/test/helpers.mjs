// Shared test helpers.

import { posix } from 'node:path';

// A path resolver for guard tests that touches no disk: a POSIX repo at /repo, the
// session in `cwd`, and the user's home at /home/u. Backslashes count as separators.
export function fakeResolver({ root = '/repo', cwd = '/repo', home = '/home/u' } = {}) {
  return (raw) => {
    let p = String(raw).replace(/\\/g, '/');
    if (p === '~' || p.startsWith('~/')) p = home + p.slice(1);
    const abs = posix.resolve(cwd, p);
    const rel = posix.relative(root, abs);
    const inRepo = rel === '' || (!rel.startsWith('..') && !posix.isAbsolute(rel));
    const claudeRel = posix.relative(`${home}/.claude`, abs);
    return {
      repo: inRepo ? rel : null,
      userClaude: claudeRel === '' || (!claudeRel.startsWith('..') && !posix.isAbsolute(claudeRel)),
    };
  };
}
