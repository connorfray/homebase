// Shared test helpers.

import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  // Windows keeps a folder for as long as a program that is just ending still uses it.
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = path.join(base, 'repo');
  mkdirSync(root);
  const emptyConfig = path.join(base, 'gitconfig');
  writeFileSync(emptyConfig, '');
  // On GitHub the kit's own run has an event, such as the push after a merge, and the lab
  // would take it for this repository's.
  const { GITHUB_EVENT_NAME: _event, ...own } = process.env;
  const env = {
    ...own,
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

// A stand-in for the homebase clone the installer runs from: on main, with nothing changed,
// and with a repository in GitHub's place that has the same main.
//   files  what the clone holds, as {path: text}
// `publish` puts a commit on GitHub's main that the clone does not have yet.
export function homebaseClone(t, files = {}) {
  const repo = makeRepo(t);
  for (const [file, text] of Object.entries(files)) repo.write(file, text);
  repo.commit('the kit');
  const github = path.join(path.dirname(repo.root), 'github.git');
  repo.git('clone', '--quiet', '--bare', repo.root, github);
  repo.git('remote', 'add', 'origin', github);
  repo.git('fetch', '--quiet', 'origin');
  repo.git('branch', '--quiet', '--set-upstream-to', 'origin/main');
  const publish = (message) => {
    const commit = repo.git('-C', github, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', message);
    repo.git('-C', github, 'update-ref', 'refs/heads/main', commit);
  };
  return { ...repo, github, publish };
}

// True for a hook group of code-widget, Connor's monitor of running sessions. The kit's
// settings hold its block next to the lab's own hooks.
export const isWidgetGroup = (group) => JSON.stringify(group).includes('CODE_WIDGET_');

// A stand-in for the project's own Vitest, where `npx vitest` finds it. Its tests are the
// lines of tests.txt in the folder it runs in, and they all pass, as tests of src/a.test.ts.
// Those that ran.txt names, where there is one, are the only ones that run. It lists them as
// the real one does: 5.0 and later read the files, 4.1 does when asked to, and any other listing loads
// them, which fails in the base's checkout, as it does in the pilot app. Reading does not
// find a test that a function makes, whose name starts with "made" here: a file with no
// other tests is named, and no list is left. Listing takes 20 seconds where slow.txt is.
const VITEST_CLI = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const [major, minor] = version.split('.').map(Number);
const [verb, ...args] = process.argv.slice(2);
const valueOf = (name) => args.find((arg) => arg.startsWith(name + '='))?.slice(name.length + 1);
const linesOf = (file) => readFileSync(file, 'utf8').split('\\n').filter(Boolean);
const names = linesOf('tests.txt');
const file = process.cwd().replaceAll('\\\\', '/') + '/src/a.test.ts';
if (verb === 'run') {
  const ran = existsSync('ran.txt') ? linesOf('ran.txt') : names;
  const assertionResults = ran.map((title) => ({ ancestorTitles: [], title, status: 'passed' }));
  writeFileSync(valueOf('--outputFile.json'), JSON.stringify({ numTotalTests: names.length, numPassedTests: ran.length, numFailedTests: 0, numPendingTests: names.length - ran.length, testResults: [{ name: file, assertionResults }] }));
} else {
  const asked = args.includes('--static-parse');
  if (asked && (major < 4 || (major === 4 && minor < 1))) throw new Error('Unknown option \`--staticParse\`');
  if (!asked && major < 5 && basename(process.cwd()) === 'ratchet-base') throw new Error('Denied ID');
  const listed = names.filter((name) => !name.startsWith('made '));
  const left = args.some((arg, i) => args[i - 1] === '--exclude' && arg === file);
  if (existsSync('slow.txt')) await new Promise((done) => setTimeout(done, 20_000));
  if (listed.length === 0 && names.length > 0 && !left) console.error('\\u001b[31mError\\u001b[39m: No test suite found in file ' + file);
  else writeFileSync(valueOf('--json'), JSON.stringify(left ? [] : listed.map((name) => ({ name, file }))));
}
`;
export function fakeVitest(repo, version) {
  repo.write('.git/info/exclude', 'node_modules/\n');
  repo.write('node_modules/vitest/package.json', JSON.stringify({ name: 'vitest', version }));
  repo.write('node_modules/vitest/cli.mjs', VITEST_CLI);
  // As npm writes it: npm 11 calls it by its name in quotes, and then `%~dp0` is this file's
  // folder only in a part that is called.
  repo.write('node_modules/.bin/vitest.cmd', ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', 'node "%dp0%\\..\\vitest\\cli.mjs" %*', ''].join('\r\n'));
  repo.write('node_modules/.bin/vitest', '#!/bin/sh\nexec node "$(dirname "$0")/../vitest/cli.mjs" "$@"\n');
  chmodSync(path.join(repo.root, 'node_modules', '.bin', 'vitest'), 0o755);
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
