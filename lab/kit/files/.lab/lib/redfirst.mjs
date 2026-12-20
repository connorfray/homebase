// Strict red-first (PROTOCOL.md section 5), run by lab-checks for a bug fix. The receipt
// names the tests that were red before the fix. CI does not take that on trust: it copies
// each named test file from the head onto the base tree, where the test must run and fail
// an assertion, and then runs it on the head, where it must pass. A test that passes on
// the base proves nothing about the fix.

import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { runRepro } from './checks.mjs';
import { git, tryGit } from './git.mjs';

// A test file path as a receipt may name it: inside the repo, with plain characters.
const SAFE_FILE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_@.\/-]+$/;
// A test name that can sit inside double quotes on a command line.
const SAFE_NAME = /^[^"`$\\\r\n]*$/;
const isSpec = (file) => /\.spec\.[cm]?[jt]sx?$/.test(file);

// The command that runs one named test: Playwright for a *.spec.* file, else Vitest.
export function redCommand({ file, name }) {
  if (!SAFE_FILE.test(file)) throw new Error(`the receipt names a test file the lab will not run: ${String(file).slice(0, 80)}`);
  if (!SAFE_NAME.test(name ?? '')) throw new Error(`the receipt names a test the lab cannot put on a command line: ${String(name).slice(0, 80)}`);
  const filter = name ? ` ${isSpec(file) ? '-g' : '-t'} "${name}"` : '';
  return `${isSpec(file) ? 'npx playwright test' : 'npx vitest run'} ${file}${filter}`;
}

// Runs strict red-first for the committed head against `base`.
//   tests  the receipt's redTests: [{file, name}]
//   run    (dir, command) => {exit, assertion, testsRun}
// Returns {ok, lines}.
export function runRedFirst({ root, base, tests, run = (dir, command) => runRepro(dir, { command }, null) }) {
  if (tests.length === 0) return { ok: true, lines: [] };
  const worktree = join(root, '.lab', 'tmp', 'red-base');
  const cleanup = () => {
    tryGit(['worktree', 'remove', '--force', worktree], { cwd: root });
    rmSync(worktree, { recursive: true, force: true });
    tryGit(['worktree', 'prune'], { cwd: root });
  };
  const problems = [];
  let passed = 0;
  cleanup();
  try {
    mkdirSync(dirname(worktree), { recursive: true });
    git(['worktree', 'add', '--detach', '--quiet', worktree, base], { cwd: root });
    for (const test of tests) {
      const label = `${test.file}${test.name ? ` "${test.name}"` : ''}`;
      let command;
      try {
        command = redCommand(test);
      } catch (error) {
        problems.push(error.message);
        continue;
      }
      if (!existsSync(join(root, test.file))) {
        problems.push(`${test.file} is named in the receipt and is not in this change`);
        continue;
      }
      // The head's test, on the base's code.
      mkdirSync(dirname(join(worktree, test.file)), { recursive: true });
      copyFileSync(join(root, test.file), join(worktree, test.file));
      const before = run(worktree, command);
      if (before.exit === 0) {
        problems.push(`${label} passes on the base, so it does not show the bug`);
        continue;
      }
      if (!before.assertion) {
        problems.push(`${label} did not fail on an assertion on the base (a crash or a compile error is not evidence)`);
        continue;
      }
      const after = run(root, command);
      if (after.exit !== 0) {
        problems.push(`${label} still fails on the head`);
        continue;
      }
      passed += 1;
    }
  } finally {
    cleanup();
  }
  return {
    ok: problems.length === 0,
    lines: problems.length === 0 ? [`- red-first: pass (${passed} tests fail on the base and pass on the head)`] : [`- red-first: FAIL (${problems.join('; ')})`],
  };
}
