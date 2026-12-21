// The test ratchet (PROTOCOL.md section 5): a change may not leave fewer tests than its
// base, nor more skipped ones. The counts are static: they come from the runners' own
// lists (`npx vitest list --json=<file>` and `npx playwright test --list --reporter=json`),
// taken on the base and on the head, never from console text.
//
// What the lists hold was read from Vitest 5.1.2 and Playwright 1.66.1:
// - Vitest lists only tests that would run. A test turned into `test.skip` or `test.todo`
//   leaves the list, so it shows up here as a lower count. `test.each` is one entry.
// - Playwright lists every test for each project, with `expectedStatus: "skipped"` on a
//   `test.skip`, so its skips are counted as skips.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { git, tryGit } from './git.mjs';

const TIMEOUT_MS = 10 * 60 * 1000;

// Counts a `vitest list --json` file: {tests, skipped}.
export function countVitestList(text) {
  const list = JSON.parse(text);
  if (!Array.isArray(list) || list.some((entry) => typeof entry?.name !== 'string' || typeof entry?.file !== 'string')) throw new Error('not a Vitest list');
  return { tests: list.length, skipped: 0 };
}

// Counts a `playwright test --list --reporter=json` report: {tests, skipped}.
export function countPlaywrightList(text) {
  const report = JSON.parse(text);
  if (!Array.isArray(report?.suites)) throw new Error('not a Playwright list');
  const count = { tests: 0, skipped: 0 };
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        count.tests += 1;
        if (test.expectedStatus === 'skipped') count.skipped += 1;
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites) walk(suite);
  return count;
}

// What the ratchet holds against a change: a list of problems. Empty means it passes.
//   base, head  {unit?: {tests, skipped}, e2e?: {tests, skipped}}
export function ratchetProblems(base, head) {
  const problems = [];
  const total = Object.values(head).reduce((sum, count) => sum + count.tests - count.skipped, 0);
  if (total === 0) problems.push('no tests would run on this change');
  for (const [name, now] of Object.entries(head)) {
    const before = base[name];
    if (!before) continue; // new on this change: nothing to fall below
    if (now.tests < before.tests) problems.push(`${name}: ${now.tests} tests, down from ${before.tests} on the base`);
    if (now.skipped > before.skipped) problems.push(`${name}: ${now.skipped} skipped tests, up from ${before.skipped} on the base`);
  }
  for (const name of Object.keys(base)) {
    if (!head[name] && base[name].tests > 0) problems.push(`${name}: ${base[name].tests} tests on the base, and none listed on this change`);
  }
  return problems;
}

// The folders whose tests are not the project's: the lab's repro tests, and agents' own
// checkouts, each a whole copy of the project. The patterns are read from the folder the
// run starts in, so a run inside a checkout still finds its own tests.
export const NOT_PROJECT_TESTS = ' --exclude "**/lab-repro/**" --exclude "**/.claude/worktrees/**"';

// The list command for a mapped test command, or null when the lab cannot count it.
function listCommand(name, mapped, file) {
  if (name === 'unit' && /^npx vitest run\b/.test(mapped ?? '')) return { command: `npx vitest list --json="${file}"${NOT_PROJECT_TESTS}`, read: () => countVitestList(readFileSync(file, 'utf8')) };
  if (name === 'e2e' && /^npx playwright test\b/.test(mapped ?? '')) return { command: 'npx playwright test --list --reporter=json', env: { PLAYWRIGHT_JSON_OUTPUT_FILE: file }, read: () => countPlaywrightList(readFileSync(file, 'utf8')) };
  return null;
}

const shellExec = (command, { cwd, env }) => spawnSync(command, { cwd, shell: true, encoding: 'utf8', timeout: TIMEOUT_MS, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });

// Counts the tests of the tree in `dir`: {counts, errors}.
export function listCounts({ dir, commands, tmp, tag, exec = shellExec }) {
  const counts = {};
  const errors = [];
  mkdirSync(tmp, { recursive: true });
  for (const name of ['unit', 'e2e']) {
    const file = join(tmp, `list-${tag}-${name}.json`);
    const list = listCommand(name, commands[name], file);
    if (list === null) continue;
    rmSync(file, { force: true });
    exec(list.command, { cwd: dir, env: list.env ?? {} });
    try {
      if (!existsSync(file)) throw new Error('the runner left no list');
      counts[name] = list.read();
    } catch (error) {
      errors.push(`${name}: the tests could not be listed (${error.message})`);
    }
  }
  return { counts, errors };
}

// Runs the ratchet for the committed head against `base`. The base is checked out to
// a worktree under .lab/tmp/, where the runners still find the head's node_modules.
// Returns {ok, lines, head}.
//   commands  the mapped commands, from the base branch's project.json
export function runRatchet({ root, base, commands, exec = shellExec }) {
  const tmp = join(root, '.lab', 'tmp');
  const worktree = join(tmp, 'ratchet-base');
  const cleanup = () => {
    tryGit(['worktree', 'remove', '--force', worktree], { cwd: root });
    rmSync(worktree, { recursive: true, force: true });
    tryGit(['worktree', 'prune'], { cwd: root });
  };
  const head = listCounts({ dir: root, commands, tmp, tag: 'head', exec });
  if (Object.keys(head.counts).length === 0 && head.errors.length === 0) {
    return { ok: true, lines: ['- ratchet: no test command the lab can count is mapped'], head: {} };
  }
  let baseCounts;
  cleanup();
  try {
    git(['worktree', 'add', '--detach', '--quiet', worktree, base], { cwd: root });
    baseCounts = listCounts({ dir: worktree, commands, tmp, tag: 'base', exec });
  } finally {
    cleanup();
  }
  // A base whose tests cannot be listed has nothing to hold the head to; a head whose
  // tests cannot be listed fails.
  const problems = [...head.errors, ...ratchetProblems(baseCounts.counts, head.counts)];
  const shown = Object.entries(head.counts).map(([name, count]) => `${name} ${count.tests}${count.skipped > 0 ? ` (${count.skipped} skipped)` : ''}`).join(', ');
  const lines = problems.length === 0 ? [`- ratchet: pass (${shown})`] : [`- ratchet: FAIL (${problems.join('; ')})`];
  if (baseCounts.errors.length > 0) lines.push(`  The base's tests could not be listed, so the count was not compared: ${baseCounts.errors.join('; ')}`);
  return { ok: problems.length === 0, lines, head: head.counts };
}
