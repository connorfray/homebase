// The test ratchet (PROTOCOL.md section 5): a change may not leave fewer tests than its
// base, nor more skipped ones, unless Connor allowed it. The counts are static: they come
// from the runners' own lists (`npx vitest list --json=<file>` and `npx playwright test
// --list --reporter=json`), taken on the base and on the head, never from console text.
//
// What the lists hold was read from Vitest 4.1.11 and 5.1.2 and Playwright 1.66.1:
// - Vitest lists only tests that would run. A test turned into `test.skip` or `test.todo`
//   leaves the list, so it shows up here as a lower count. So does one turned into
//   `test.skipIf`, or named by a function that is not called `test` or `it`. `test.each` is
//   one entry.
// - Playwright lists every test for each project, with `expectedStatus: "skipped"` on a
//   `test.skip` or `test.fixme`, so its skips are counted as skips. When a spec does not
//   load, it lists no test at all and names the reason under `errors`. Vitest then leaves
//   no list.

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { git, tryGit } from './git.mjs';
import { firstLine, RAISE_LIMIT, runCommand } from './run.mjs';

// Counts a `vitest list --json` file: {tests, skipped, files}, with the file of each test.
export function countVitestList(text) {
  const list = JSON.parse(text);
  if (!Array.isArray(list) || list.some((entry) => typeof entry?.name !== 'string' || typeof entry?.file !== 'string')) throw new Error('not a Vitest list');
  return { tests: list.length, skipped: 0, files: list.map((entry) => entry.file.replaceAll('\\', '/')) };
}

// Counts a `playwright test --list --reporter=json` report: {tests, skipped}.
export function countPlaywrightList(text) {
  const report = JSON.parse(text);
  if (!Array.isArray(report?.suites)) throw new Error('not a Playwright list');
  const broken = (report.errors ?? []).map((error) => firstLine(error?.message) || 'a spec did not load').find((line) => !/^(Error: )?No tests found\b/.test(line));
  if (broken !== undefined) throw new Error(broken);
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

// What the ratchet holds against a change: [{rule, text}]. Empty means it passes.
//   base, head  {unit?: {tests, skipped, files?}, e2e?: {tests, skipped}}
//   markers     the skip, todo and fixme markers the change adds, as the diff-guard found
//               them: [{rule, file}]
//   rule        the diff-guard rule whose `diff-guard ok` lets it through, or null when
//               nothing does
// The decision on a marker covers what the marker does to the count too: Vitest leaves a
// skipped test out of its list, and Playwright lists a fixme as skipped.
export function ratchetProblems(base, head, markers = []) {
  const problems = [];
  const add = (rule, text) => problems.push({ rule, text });
  const marked = [...new Set(markers.map(({ file }) => file))];
  const inMarked = ({ files = [] }) => files.filter((listed) => marked.some((file) => listed.endsWith(`/${file}`))).length;
  const added = new Set(markers.map(({ rule }) => rule));
  const skipRule = added.has('fixme') && !added.has('skip') ? 'fixme' : 'skip';
  const total = Object.values(head).reduce((sum, count) => sum + count.tests - count.skipped, 0);
  if (total === 0) add(null, 'no tests would run on this change');
  for (const [name, now] of Object.entries(head)) {
    const before = base[name];
    if (!before) continue; // new on this change: nothing to fall below
    const fall = before.tests - now.tests;
    if (fall > 0) add(fall <= inMarked(before) - inMarked(now) ? markers[0].rule : 'deleted-test', `${name}: ${now.tests} tests, down from ${before.tests} on the base`);
    if (now.skipped > before.skipped) add(skipRule, `${name}: ${now.skipped} skipped tests, up from ${before.skipped} on the base`);
  }
  for (const name of Object.keys(base)) {
    if (!head[name] && base[name].tests > 0) add(null, `${name}: ${base[name].tests} tests on the base, and none listed on this change`);
  }
  return problems;
}

// The folders whose tests are not the project's: the lab's repro tests, the lab's own folder
// and agents' checkouts. The last two can hold whole copies of the project: a `lab check`
// that is killed leaves the base's checkout in .lab/tmp/. The patterns are read from the
// folder the run starts in, so a run inside a checkout still finds its own tests.
export const NOT_PROJECT_TESTS = ' --exclude "**/lab-repro/**" --exclude "**/.lab/**" --exclude "**/.claude/worktrees/**"';

// The option that has Vitest read the test files to list their tests. It takes seconds, and
// works in the base's checkout too, where loading them can fail. Vitest 5 reads them by
// itself; 4.1 loads every file unless it gets this option, which is an error before that.
function readOnlyOption(root) {
  try {
    const { version } = createRequire(join(root, 'package.json'))('vitest/package.json');
    return /^4\.[1-9]/.test(version) ? ' --static-parse' : '';
  } catch {
    return ''; // no Vitest is installed here, and the listing will say so
  }
}

// The list command for a mapped test command, or null when the lab cannot count it. The
// arguments of the mapped command go along, since `--config` and its like say which tests
// there are. None do when more than arguments follows, such as a second command.
function listCommand(name, mapped, file, readOnly) {
  const [, runner, rest] = /^npx (vitest run|playwright test)\b(.*)$/s.exec(mapped ?? '') ?? [];
  const args = /[&|;<>`$\n]/.test(rest) ? '' : rest;
  if (name === 'unit' && runner === 'vitest run') return { command: `npx vitest list${args} --json="${file}"${readOnly}${NOT_PROJECT_TESTS}`, read: () => countVitestList(readFileSync(file, 'utf8')) };
  if (name === 'e2e' && runner === 'playwright test') return { command: `npx playwright test${args} --list --reporter=json`, env: { PLAYWRIGHT_JSON_OUTPUT_FILE: file }, read: () => countPlaywrightList(readFileSync(file, 'utf8')) };
  return null;
}

// Counts the tests of the tree in `dir`: {counts, errors}.
function listCounts({ dir, commands, tmp, tag, readOnly, limitMs, exec }) {
  const counts = {};
  const errors = [];
  mkdirSync(tmp, { recursive: true });
  for (const name of ['unit', 'e2e']) {
    const file = join(tmp, `list-${tag}-${name}.json`);
    const list = listCommand(name, commands[name], file, readOnly);
    if (list === null) continue;
    rmSync(file, { force: true });
    const { stopped } = exec(list.command, { cwd: dir, env: list.env ?? {}, limitMs });
    try {
      if (!existsSync(file)) throw new Error(stopped ? `${stopped}; ${RAISE_LIMIT}` : 'the runner left no list');
      counts[name] = list.read();
    } catch (error) {
      errors.push(`${name}: the tests could not be listed (${error.message})`);
    }
  }
  return { counts, errors };
}

// Runs the ratchet for the committed head against `base`. The base is checked out to
// a worktree under .lab/tmp/, where the runners still find the head's node_modules.
//   commands    the mapped commands, from the base branch's project.json
//   markers     the skip, todo and fixme markers the change adds: [{rule, file}]
//   decided     the diff-guard rules Connor allowed for this change
//   reportOnly  true for the run after a merge, which cannot know what he allowed on the PR
//   limitMs     how long one listing may run
// Returns {ok, lines, head, open}: `head` its counts, `open` the rules that need his word.
export function runRatchet({ root, base, commands, markers = [], decided = [], reportOnly = false, limitMs, exec = runCommand }) {
  const tmp = join(root, '.lab', 'tmp');
  const worktree = join(tmp, 'ratchet-base');
  const cleanup = () => {
    tryGit(['worktree', 'remove', '--force', worktree], { cwd: root });
    rmSync(worktree, { recursive: true, force: true });
    tryGit(['worktree', 'prune'], { cwd: root });
  };
  // One option for both sides: the installed Vitest lists them both, in the same way.
  const shared = { commands, tmp, readOnly: readOnlyOption(root), limitMs, exec };
  cleanup(); // what a killed run left would be counted with the head
  const head = listCounts({ dir: root, tag: 'head', ...shared });
  if (Object.keys(head.counts).length === 0 && head.errors.length === 0) {
    return { ok: true, lines: ['- ratchet: no test command the lab can count is mapped'], head: {}, open: [] };
  }
  let baseCounts;
  try {
    git(['worktree', 'add', '--detach', '--quiet', worktree, base], { cwd: root });
    baseCounts = listCounts({ dir: worktree, tag: 'base', ...shared });
  } finally {
    cleanup();
  }
  // A base whose tests cannot be listed has nothing to hold the head to; a head whose
  // tests cannot be listed fails, whatever Connor allowed.
  const problems = [...head.errors.map((text) => ({ rule: null, text })), ...ratchetProblems(baseCounts.counts, head.counts, markers)];
  const passes = ({ rule }) => rule !== null && (reportOnly || decided.includes(rule));
  const failing = problems.filter((problem) => !passes(problem));
  const open = [...new Set(failing.map(({ rule }) => rule).filter((rule) => rule !== null))];
  const shown = Object.entries(head.counts).map(([name, count]) => `${name} ${count.tests}${count.skipped > 0 ? ` (${count.skipped} skipped)` : ''}`).join(', ');
  const why = [...failing.map(({ text }) => text), ...open.map((rule) => `${rule} needs Connor's decision`)];
  const lines = [failing.length === 0 ? `- ratchet: pass (${shown})` : `- ratchet: FAIL (${why.join('; ')})`];
  for (const { rule, text } of problems.filter(passes)) lines.push(`  ${reportOnly ? 'Not judged after a merge (decided on the PR)' : `Connor allowed ${rule}`}: ${text}`);
  if (baseCounts.errors.length > 0) lines.push(`  The base's tests could not be listed, so the count was not compared: ${baseCounts.errors.join('; ')}`);
  return { ok: failing.length === 0, lines, head: head.counts, open };
}
