// The Dependencies check's lockfile part (PROTOCOL.md section 5). Every package in a
// package-lock.json must come from the npm registry, and the name and version in its
// `resolved` URL must be the entry's own: an edited lockfile can otherwise point one
// package at another package's tarball, or at another host.

const REGISTRY = 'https://registry.npmjs.org/';

// The package name of a lockfile entry: its `name` when it has one (an alias), or else
// the part of its path after the last node_modules/.
export function entryName(path, entry) {
  if (typeof entry.name === 'string' && entry.name !== '') return entry.name;
  const at = path.lastIndexOf('node_modules/');
  return at < 0 ? null : path.slice(at + 'node_modules/'.length);
}

// The one registry URL a package of this name and version may resolve to.
export function expectedUrl(name, version) {
  const base = name.startsWith('@') ? name.slice(name.indexOf('/') + 1) : name;
  // A version's build metadata (after "+") is not part of the tarball's file name.
  return `${REGISTRY}${name}/-/${base}-${String(version).split('+')[0]}.tgz`;
}

// What is wrong with a lockfile: a list of problems. Empty means it passes.
export function lockfileProblems(text, file = 'package-lock.json') {
  let lock;
  try {
    lock = JSON.parse(text);
  } catch {
    return [`${file} is not JSON`];
  }
  if (lock === null || typeof lock.packages !== 'object' || lock.packages === null) {
    return [`${file} has no "packages" map: lockfile version 2 or 3 is needed (npm 7 or later writes it)`];
  }
  const problems = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '' || entry === null || typeof entry !== 'object') continue;
    // A workspace link, or a workspace's own folder: no tarball.
    if (entry.link === true || !path.includes('node_modules/')) continue;
    const where = `${file}: ${path}`;
    if (typeof entry.resolved !== 'string') {
      // A bundled package ships inside its parent's tarball.
      if (entry.inBundle !== true) problems.push(`${where} has no \`resolved\` URL`);
      continue;
    }
    if (!entry.resolved.startsWith(REGISTRY)) {
      problems.push(`${where} resolves outside the npm registry (${entry.resolved.slice(0, 80)})`);
      continue;
    }
    const name = entryName(path, entry);
    if (name === null || typeof entry.version !== 'string') {
      problems.push(`${where} has no name or version to check its URL against`);
      continue;
    }
    if (entry.resolved !== expectedUrl(name, entry.version)) {
      problems.push(`${where} is ${name}@${entry.version}, and its URL names another tarball (${entry.resolved.slice(REGISTRY.length, REGISTRY.length + 80)})`);
    }
    if (typeof entry.integrity !== 'string' || entry.integrity === '') problems.push(`${where} has no integrity hash`);
  }
  return problems;
}

export const isLockfile = (path) => /(^|\/)package-lock\.json$/.test(path);
