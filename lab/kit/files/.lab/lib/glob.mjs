// Glob matching for lab rules (PROTOCOL.md section 2).
// Paths are repo-relative with "/" separators and are compared without regard to case.
// Supported syntax: "*" (within one segment), "?" (one character), and "**" as a whole
// segment (any number of segments). Anything else throws, so a rule the matcher cannot
// read is never silently treated as "no match".

const cache = new Map();

export function globToRegExp(glob) {
  if (typeof glob !== 'string' || glob === '') {
    throw new TypeError('glob must be a non-empty string');
  }
  const cached = cache.get(glob);
  if (cached) return cached;
  if (/[{}[\]!\\]/.test(glob) || glob.startsWith('/')) {
    throw new Error(`unsupported glob syntax: ${glob}`);
  }
  let re = '';
  let i = 0;
  while (i < glob.length) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const atSegmentStart = i === 0 || glob[i - 1] === '/';
      const next = glob[i + 2];
      if (atSegmentStart && next === '/') {
        re += '(?:[^/]+/)*';
        i += 3;
      } else if (atSegmentStart && next === undefined) {
        // "a/**" matches "a" and everything under it.
        re = re.endsWith('/') ? `${re.slice(0, -1)}(?:/.*)?` : `${re}.*`;
        i += 2;
      } else {
        throw new Error(`"**" must be a whole path segment: ${glob}`);
      }
    } else if (c === '*') {
      re += '[^/]*';
      i += 1;
    } else if (c === '?') {
      re += '[^/]';
      i += 1;
    } else {
      re += c.replace(/[.+^$()|]/g, '\\$&');
      i += 1;
    }
  }
  const compiled = new RegExp(`^${re}$`, 'i');
  cache.set(glob, compiled);
  return compiled;
}

// Turns a path into the repo-relative POSIX form the rules are written in.
// Absolute paths and paths that climb out of the repo throw.
export function normalizePath(path) {
  if (typeof path !== 'string' || path === '') {
    throw new TypeError('path must be a non-empty string');
  }
  let p = path.replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) {
    throw new Error(`path is not repo-relative: ${path}`);
  }
  const segments = p.split('/');
  if (segments.some((s) => s === '..' || s === '.' || s === '')) {
    throw new Error(`path is not normalized: ${path}`);
  }
  return p;
}

// The first glob that matches the file itself, or undefined.
export function firstFileMatch(globs, path) {
  return globs.find((glob) => globToRegExp(glob).test(path));
}

// The first glob that matches the file or any folder above it. Risk rules use this form:
// "a pattern that matches a folder also matches every file under it".
export function firstPathMatch(globs, path) {
  const segments = path.split('/');
  for (const glob of globs) {
    const re = globToRegExp(glob);
    for (let n = segments.length; n >= 1; n -= 1) {
      if (re.test(segments.slice(0, n).join('/'))) return glob;
    }
  }
  return undefined;
}
