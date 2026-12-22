// Shared test helpers.

import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT_FILES = fileURLToPath(new URL('../files/', import.meta.url));

// A real git repository in a temp folder, removed when the test ends. Git runs without
// the machine's own config, so a signing or line-ending setting cannot change a test.
//   kit: true copies the kit's files in, as the installer would.
export function makeRepo(t, { kit = false } = {}) {
  // The native form expands Windows short names (RUNNER~1), as git itself does.
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'lab-kit-repo-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'repo');
  mkdirSync(root);
  const emptyConfig = path.join(base, 'gitconfig');
  writeFileSync(emptyConfig, '');
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Kit Test',
    GIT_AUTHOR_EMAIL: 'kit-test@example.invalid',
    GIT_COMMITTER_NAME: 'Kit Test',
    GIT_COMMITTER_EMAIL: 'kit-test@example.invalid',
  };
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  const write = (file, content) => {
    const full = path.join(root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  if (kit) cpSync(KIT_FILES, root, { recursive: true });
  write('README.md', '# Test repo\n');
  commit('first commit');
  return { root, env, git, write, commit };
}

// A path resolver for guard tests that touches no disk: a POSIX repo at /repo, the
// session in `cwd`, and the user's home at /home/u. Backslashes count as separators.
//   others  the top folders of other checkouts of the same repository
export function fakeResolver({ root = '/repo', cwd = '/repo', home = '/home/u', others = [] } = {}) {
  const expand = (raw) => {
    const p = String(raw).replace(/\\/g, '/');
    return p === '~' || p.startsWith('~/') ? home + p.slice(1) : p;
  };
  const inside = (folder, abs) => {
    const rel = posix.relative(folder, abs);
    return rel === '' || (!rel.startsWith('..') && !posix.isAbsolute(rel)) ? rel : null;
  };
  return (raw, dirs = []) => {
    const abs = posix.resolve(cwd, ...dirs.map(expand), expand(raw));
    const top = others.filter((folder) => inside(folder, abs) !== null).sort((a, b) => b.length - a.length)[0];
    return {
      repo: inside(root, abs),
      other: top === undefined ? null : { top, path: inside(top, abs) },
      userClaude: inside(`${home}/.claude`, abs) !== null,
    };
  };
}

// A time limit for commands that are meant to be stopped by it. They have to be up and
// running by then, on a slow Windows runner too.
export const STOP_AFTER_MS = process.platform === 'win32' ? 12_000 : 3000;

export const SHA256 = 'b'.repeat(64);
export const ISO = '2026-12-19T17:31:36Z';
// The state file of a lab change in progress on lab/x.
const SHA = 'a'.repeat(40);
export const newState = (overrides = {}) => ({
  base: SHA,
  phase: 'build',
  lane: { predicted: 'quick', computed: null, labeled: null, raised: null, effective: 'quick', reasons: [] },
  task: { text: 'add a dark mode switch', promptSha256: SHA256 },
  approvals: [],
  decisions: [],
  checks: [],
  acceptance: [],
  reviews: [],
  meter: { reliable: false, contextPeak: 0, transcripts: {} },
  budget: { ceilingUsd: 3, prSpendUsd: 0, raisesUsd: [] },
  canaries: {},
  outsideText: [],
  ...overrides,
});
