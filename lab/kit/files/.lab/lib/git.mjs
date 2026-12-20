// The lab's git calls (PROTOCOL.md section 2). Every call runs with GIT_ATTR_SOURCE set to
// the empty tree, so a .gitattributes file in the change cannot mark code as binary and
// hide it from line counts and patch checks.

import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';

import { parseNumstat } from './lanes.mjs';
import { pitfallCites } from './notebook.mjs';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const INSTRUCTION_FILE = /(^|\/)(CLAUDE(\.local)?|AGENTS)\.md$/i;
const MAX_IMPORT_DEPTH = 5; // as deep as Claude Code follows imports

// Runs git and returns its output as text. Throws when git fails.
export function git(args, { cwd, input, env = process.env } = {}) {
  return execFileSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...env, GIT_ATTR_SOURCE: EMPTY_TREE, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  });
}

// Like git(), but returns null when git exits with an error.
export function tryGit(args, options) {
  try {
    return git(args, options);
  } catch {
    return null;
  }
}

const line = (text) => (text === null ? null : text.trim());

export const repoRoot = (cwd) => line(git(['rev-parse', '--show-toplevel'], { cwd }));
// The branch name, or null when HEAD is detached.
export const currentBranch = (cwd) => line(tryGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd }));
export const resolveCommit = (cwd, ref) => line(git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd }));
export const treeOf = (cwd, ref) => line(git(['rev-parse', '--verify', '--quiet', `${ref}^{tree}`], { cwd }));
export const mergeBase = (cwd, a, b) => line(git(['merge-base', a, b], { cwd }));

// "owner/name" of the GitHub repository behind `origin`, or null.
export function repoSlug(cwd) {
  const url = line(tryGit(['remote', 'get-url', 'origin'], { cwd }));
  const m = url === null ? null : /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
}

// The text of a file at a commit, or null when it is not there.
export function showFile(cwd, ref, path) {
  return tryGit(['show', `${ref}:${path}`], { cwd });
}

// Every file in a commit.
export function listFiles(cwd, ref) {
  return git(['ls-tree', '-r', '-z', '--name-only', ref], { cwd }).split('\0').filter(Boolean);
}

// Files changed between the merge base of `base` and `head`, and `head`, as
// [{path, added, deleted, binary}]. A moved file appears at both paths.
export function changedFiles(cwd, base, head) {
  return parseNumstat(git(['diff', '--numstat', '-z', '--no-renames', `${base}...${head}`], { cwd }));
}

export function diffText(cwd, base, head) {
  return git(['diff', '--no-renames', '--no-color', '--no-ext-diff', `${base}...${head}`], { cwd });
}

// Uncommitted and untracked files, as git status prints them.
export function status(cwd) {
  return git(['status', '--porcelain', '-z', '--untracked-files=all'], { cwd }).split('\0').filter(Boolean);
}

// True when git ignores the path.
export function isIgnored(cwd, path) {
  return tryGit(['check-ignore', '-q', '--', path], { cwd }) !== null;
}

// The files a CLAUDE.md or AGENTS.md text imports with @path. Code spans and code blocks
// are not instructions, so imports inside them do not count.
export function importsIn(text) {
  const prose = String(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
  const found = [];
  for (const m of prose.matchAll(/(?:^|\s)@((?:\.{1,2}\/|~\/|\/)?[\w.-]+(?:\/[\w.-]+)*)/g)) {
    if (/[./]/.test(m[1])) found.push(m[1].replace(/[.,;:!?]+$/, ''));
  }
  return [...new Set(found)];
}

// Every file that a CLAUDE.md or AGENTS.md at `ref` imports, directly or through another
// imported file. Imports that leave the repo (~/..., /abs) are not repo files.
export function importedPaths(cwd, ref) {
  const all = new Set(listFiles(cwd, ref));
  const imported = new Set();
  const visit = (path, depth) => {
    if (depth > MAX_IMPORT_DEPTH) return;
    const text = showFile(cwd, ref, path);
    if (text === null) return;
    for (const target of importsIn(text)) {
      if (target.startsWith('~') || target.startsWith('/')) continue;
      const resolved = posix.normalize(posix.join(posix.dirname(path), target));
      if (resolved.startsWith('..') || !all.has(resolved) || imported.has(resolved)) continue;
      imported.add(resolved);
      visit(resolved, depth + 1);
    }
  };
  for (const path of all) {
    if (INSTRUCTION_FILE.test(path)) visit(path, 1);
  }
  return [...imported].sort();
}

// Everything computeLane() needs for the change from `base` to `head`. A file counts as
// imported if either side's instruction files import it, so a PR cannot drop the import
// and edit the file in one go.
export function laneInputs(cwd, base, head) {
  const from = mergeBase(cwd, base, head);
  const files = changedFiles(cwd, base, head);
  const packageJsons = files
    .filter((file) => posix.basename(file.path).toLowerCase() === 'package.json')
    .map((file) => ({
      path: file.path,
      before: showFile(cwd, from, file.path),
      after: showFile(cwd, head, file.path),
    }));
  const imports = [...new Set([...importedPaths(cwd, from), ...importedPaths(cwd, head)])];
  // Files a pitfall cites, as the pitfalls page stood before this change.
  const pitfallPaths = pitfallCites(showFile(cwd, from, 'docs/lab/pitfalls.md'));
  return { files, packageJsons, importedPaths: imports, pitfallPaths };
}
