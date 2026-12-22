// The test ratchet (PROTOCOL.md section 5): a change may not leave fewer tests than its
// base, nor more skipped ones, unless Connor allowed it. The counts are static: they come
// from the runners' own lists (`npx vitest list --json=<file>` and `npx playwright test
// --list --reporter=json`), taken on the base and on the head, never from console text.
//
// What the lists hold was read from Vitest 4.1.11 and 5.1.2 and Playwright 1.66.1:
// - Vitest, when it only reads the files, lists the calls of `test` and `it`. A test turned
//   into `test.skip`, `test.todo` or `test.skipIf` leaves the list, so it shows up here as a
//   lower count. `test.each` is one entry. A test that a condition keeps from running stays
//   on the list: the diff-guard looks for those.
// - A test file in which it finds no test, since a function makes them all, leaves it with
//   no list at all. So does one that it cannot read.
// - Playwright lists every test for each project, with `expectedStatus: "skipped"` on a
//   `test.skip` or `test.fixme`, so its skips are counted as skips. When a spec does not
//   load, it lists no test at all and names the reason under `errors`.

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';

import { git, tryGit } from './git.mjs';
import { firstLine, plain, RAISE_LIMIT, runCommand } from './run.mjs';
import { readTokens } from './script-parser.mjs';

// True for a listed call that is no test. Vitest takes any name that starts with `test` or
// ends in `Test` for one, so a helper such as `testEnv({ DB })` is on its list. A test is
// given a function after its name.
//   lines  the lines of the file, and `location` where in it the call stands
function isHelper(lines, location) {
  if (location === undefined) return false;
  const text = lines.slice(location.line - 1, location.line + 40).join('\n');
  // Vitest 4.1 counts columns from 0, and Vitest 5 from 1.
  const from = /[\w$]/.test(text[location.column - 1] ?? '') ? location.column - 1 : location.column;
  const name = /^[\w$]*/.exec(text.slice(from))[0];
  if (name === 'test' || !/^test|Test$/.test(name)) return false;
  const tokens = readTokens(text.slice(from), false);
  const open = tokens.findIndex(({ type, value }) => type === 'sign' && value === '(');
  const given = tokens.filter(({ up }) => up === open).map(({ value }) => value);
  return !given.includes(',') || !given.slice(given.indexOf(',')).some((value) => value === '=>' || value === 'function');
}

// Counts a `vitest list --json` file: {tests, skipped, files}, with the file of each test.
//   linesOf(file)  the lines of a test file, to tell a test from a helper
export function countVitestList(text, linesOf = () => []) {
  const list = JSON.parse(text);
  if (!Array.isArray(list) || list.some((entry) => typeof entry?.name !== 'string' || typeof entry?.file !== 'string')) throw new Error('not a Vitest list');
  const tests = list.filter(({ file, location }) => !isHelper(linesOf(file), location));
  return { tests: tests.length, skipped: 0, files: tests.map(({ file }) => file.replaceAll('\\', '/')) };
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
//               them: [{rule, file, text}]
//   ran         true when a test command ran at least one test on this change
//   rule        the diff-guard rule whose `diff-guard ok` lets it through, or null when
//               nothing does
// The decision on a marker covers what the marker does to the count too: Vitest leaves a
// skipped test out of its list, and Playwright lists a fixme as skipped. A marker on one
// test takes one off the list, and one on a block of them any number.
export function ratchetProblems(base, head, markers = [], ran = false) {
  const problems = [];
  const add = (rule, text) => problems.push({ rule, text });
  const reach = new Map();
  for (const { file, text = '' } of markers) reach.set(file, (reach.get(file) ?? 0) + (/(^|[^\w.])x?(it|test)\b(?!\.describe\b)/.test(text) ? 1 : Infinity));
  const fallIn = (file, before, now) => [before, now].map(({ files = [] }) => files.filter((listed) => listed.endsWith(`/${file}`)).length).reduce((a, b) => a - b);
  const added = new Set(markers.map(({ rule }) => rule));
  const skipRule = added.has('fixme') && !added.has('skip') ? 'fixme' : 'skip';
  const counts = Object.values(head);
  if (!ran && counts.every(({ tests, skipped, left = [] }) => tests === skipped && left.length === 0)) add(null, 'no tests would run on this change');
  for (const [name, now] of Object.entries(head)) {
    const before = base[name];
    if (!before) continue; // new on this change: nothing to fall below
    const fall = before.tests - now.tests;
    const marked = [...reach].reduce((sum, [file, most]) => sum + Math.min(most, fallIn(file, before, now)), 0);
    if (fall > 0) add(fall <= marked ? markers.find(({ file }) => fallIn(file, before, now) > 0).rule : 'deleted-test', `${name}: ${now.tests} tests, down from ${before.tests} on the base`);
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

// The test files that Vitest names when it finds no test in them. A function makes their
// tests, as in `storeContract('memory', …)`, or `itDb(…)` with `const itDb = DB ? it : it.skip`.
const testless = (output) => [...new Set([...output.matchAll(/^Error: No test suite found in file (.+)$/gm)].map(([, file]) => file.trim()))];
// The options that leave them out. A pattern says `?` for what a shell reads inside quotes,
// and the signs of a pattern are escaped as Vitest escapes those of the project's folder.
const leaveOut = (files) => files.map((file) => ` --exclude "${file.replace(/["$%`\\]/g, '?').replace(/[()[\]{}*|]|[!+@](?=\()/g, '\\$&')}"`).join('');

// Why there is no list, in the runner's own words: its first error, with the two lines
// after it, which name the place.
function failure(output) {
  const lines = output.replace(/[\u2500-\u257f\u276f]+/g, ' ').split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const at = lines.findIndex((line) => /^\w*Error: /.test(line));
  return at < 0 ? '' : lines.slice(at, at + 3).join(' ').slice(0, 240);
}

// The lines of a file, or none when it cannot be read. Each file is read once.
function lineReader() {
  const read = new Map();
  return (file) => {
    if (!read.has(file)) {
      try {
        read.set(file, readFileSync(file, 'utf8').split('\n'));
      } catch {
        read.set(file, []);
      }
    }
    return read.get(file);
  };
}

// The list command for a mapped test command, or null when the lab cannot count it. The
// arguments of the mapped command go along, since `--config` and its like say which tests
// there are. None do when more than arguments follows, such as a second command.
function listCommand(name, mapped, file, readOnly) {
  const [, runner, rest] = /^npx (vitest run|playwright test)\b(.*)$/s.exec(mapped ?? '') ?? [];
  const args = /[&|;<>`$\n]/.test(rest) ? '' : rest;
  if (name === 'unit' && runner === 'vitest run') return { command: `npx vitest list${args} --json="${file}"${readOnly}${NOT_PROJECT_TESTS}`, read: () => countVitestList(readFileSync(file, 'utf8'), lineReader()) };
  if (name === 'e2e' && runner === 'playwright test') return { command: `npx playwright test${args} --list --reporter=json`, env: { PLAYWRIGHT_JSON_OUTPUT_FILE: file }, read: () => countPlaywrightList(readFileSync(file, 'utf8')) };
  return null;
}

// Counts the tests of the tree in `dir`: {counts, errors}. A count's `left` names the test
// files that were left out of it.
function listCounts({ dir, commands, tmp, tag, readOnly, limitMs, exec }) {
  const counts = {};
  const errors = [];
  mkdirSync(tmp, { recursive: true });
  for (const name of ['unit', 'e2e']) {
    const file = join(tmp, `list-${tag}-${name}.json`);
    const list = listCommand(name, commands[name], file, readOnly);
    if (list === null) continue;
    const take = (more) => {
      rmSync(file, { force: true });
      const { stopped, stdout, stderr } = exec(`${list.command}${more}`, { cwd: dir, env: list.env ?? {}, limitMs });
      return { stopped, output: plain(`${stdout ?? ''}\n${stderr ?? ''}`) };
    };
    let { stopped, output } = take('');
    const left = existsSync(file) ? [] : testless(output);
    if (left.length > 0) ({ stopped, output } = take(leaveOut(left)));
    try {
      if (!existsSync(file)) {
        const why = failure(output);
        throw new Error(stopped ? `${stopped}; ${RAISE_LIMIT}` : `the runner left no list${why && `: ${why}`}`);
      }
      counts[name] = { ...list.read(), left: left.map((path) => relative(dir, path).replaceAll('\\', '/')) };
    } catch (error) {
      errors.push(`${name}: the tests could not be listed (${error.message})`);
    }
  }
  return { counts, errors };
}

// Runs the ratchet for the committed head against `base`. The base is checked out to
// a worktree under .lab/tmp/, where the runners still find the head's node_modules.
//   commands    the mapped commands, from the base branch's project.json
//   markers     the skip, todo and fixme markers the change adds: [{rule, file, text}]
//   ran         true when a test command ran at least one test on the head
//   decided     the diff-guard rules Connor allowed for this change
//   reportOnly  true for the run after a merge, which cannot know what he allowed on the PR
//   limitMs     how long one listing may run
// Returns {ok, lines, head, open}: `head` its counts, `open` the rules that need his word.
export function runRatchet({ root, base, commands, markers = [], ran = false, decided = [], reportOnly = false, limitMs, exec = runCommand }) {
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
  const problems = [...head.errors.map((text) => ({ rule: null, text })), ...ratchetProblems(baseCounts.counts, head.counts, markers, ran)];
  const passes = ({ rule }) => rule !== null && (reportOnly || decided.includes(rule));
  const failing = problems.filter((problem) => !passes(problem));
  const open = [...new Set(failing.map(({ rule }) => rule).filter((rule) => rule !== null))];
  const shown = Object.entries(head.counts).map(([name, count]) => `${name} ${count.tests}${count.skipped > 0 ? ` (${count.skipped} skipped)` : ''}`).join(', ');
  const why = [...failing.map(({ text }) => text), ...open.map((rule) => `${rule} needs Connor's decision`)];
  const lines = [failing.length === 0 ? `- ratchet: pass (${shown})` : `- ratchet: FAIL (${why.join('; ')})`];
  for (const { rule, text } of problems.filter(passes)) lines.push(`  ${reportOnly ? 'Not judged after a merge (decided on the PR)' : `Connor allowed ${rule}`}: ${text}`);
  const left = Object.values(head.counts).flatMap((count) => count.left);
  if (left.length > 0) lines.push(`  Not counted, since a function makes their tests: ${left.slice(0, 5).join(', ')}${left.length > 5 ? ` and ${left.length - 5} more` : ''}`);
  if (baseCounts.errors.length > 0) lines.push(`  The base's tests could not be listed, so the count was not compared: ${baseCounts.errors.join('; ')}`);
  return { ok: failing.length === 0, lines, head: head.counts, open };
}
