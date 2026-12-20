// Shared test helpers.

import { posix } from 'node:path';

// A path resolver for guard tests that touches no disk: a POSIX repo at /repo, the
// session in `cwd`, and the user's home at /home/u. Backslashes count as separators.
export function fakeResolver({ root = '/repo', cwd = '/repo', home = '/home/u' } = {}) {
  const expand = (raw) => {
    const p = String(raw).replace(/\\/g, '/');
    return p === '~' || p.startsWith('~/') ? home + p.slice(1) : p;
  };
  return (raw, dirs = []) => {
    const abs = posix.resolve(cwd, ...dirs.map(expand), expand(raw));
    const rel = posix.relative(root, abs);
    const inRepo = rel === '' || (!rel.startsWith('..') && !posix.isAbsolute(rel));
    const claudeRel = posix.relative(`${home}/.claude`, abs);
    return {
      repo: inRepo ? rel : null,
      userClaude: claudeRel === '' || (!claudeRel.startsWith('..') && !posix.isAbsolute(claudeRel)),
    };
  };
}
