// Diff-guard (PROTOCOL.md section 5): finds the ways a change can weaken its own checks.
// "The control is the human disposition, not the detector": an item that needs a decision
// stays open until Connor types `diff-guard ok <rule> <reason>`.
//
// findItems looks at the lines of the diff alone, as the gate has to. compareTests looks at
// what a run of the tests did: there are too many ways to keep a test from running to know
// them all by the look of a line.

import { posix } from 'node:path';

import { firstFileMatch, firstPathMatch } from './glob.mjs';
import { testsIn } from './test-file.mjs';

// level: what the item is. `needs`: in which lanes it needs Connor's decision ("all", or
// "upper" for standard and critical only).
export const RULES = {
  only: { level: 'fail', needs: 'all', what: 'a focused test (.only)' },
  'conflict-marker': { level: 'fail', needs: 'all', what: 'a merge conflict marker' },
  'old-migration': { level: 'fail', needs: 'all', what: 'an edited or deleted old migration' },
  'no-verify': { level: 'fail', needs: 'all', what: '--no-verify' },
  'continue-on-error': { level: 'fail', needs: 'all', what: 'continue-on-error in a workflow' },
  'skip-ci': { level: 'fail', needs: 'all', what: 'a marker that makes GitHub skip CI' },
  skip: { level: 'warn', needs: 'all', what: 'a skipped test (.skip)' },
  fixme: { level: 'warn', needs: 'all', what: 'test.fixme' },
  todo: { level: 'warn', needs: 'all', what: 'test.todo' },
  'deleted-test': { level: 'warn', needs: 'all', what: 'deleted tests' },
  'fewer-expect': { level: 'warn', needs: 'all', what: 'fewer expect( calls' },
  'ts-ignore': { level: 'warn', needs: 'all', what: 'a new @ts-ignore' },
  'ts-expect-error': { level: 'warn', needs: 'all', what: 'a new @ts-expect-error' },
  'ts-nocheck': { level: 'warn', needs: 'all', what: 'a new @ts-nocheck' },
  'eslint-disable': { level: 'warn', needs: 'upper', what: 'a new eslint-disable' },
  'as-any': { level: 'warn', needs: 'upper', what: 'a new `as any`' },
  'config-edit': { level: 'warn', needs: 'upper', what: 'a build or test config edit' },
  'workflow-edit': { level: 'warn', needs: 'upper', what: 'a workflow edit' },
  'instruction-file': { level: 'warn', needs: 'upper', what: 'a nested CLAUDE.md or AGENTS.md edit' },
};

const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|((^|\/)(__tests__|e2e|tests?)\/)/i;
const CODE_FILE = /\.[cm]?[jt]sx?$/i;
const MARKDOWN = /\.mdx?$/i;
const callOf = (names) => new RegExp(String.raw`(^|[^\w.])(${names})(\.(each|concurrent|sequential|skip|only|fixme|todo|fails|runIf|skipIf)\b[^(]*)?\s*\(`);
const TEST_CALL = callOf('it|test|describe');
const ONE_TEST = callOf('it|test');
const EXPECT = /\bexpect\s*\(/;
// A line that is such a call with its name and its function: other code has functions
// called `test` too.
const NAMED_TEST = /^\s*(it|test|describe)(\.\w+(\([^()]*\))?)*\s*\(\s*['"`].*(=>|\bfunction\b)/;
// A line that is only a comment: a test in it does not run.
const COMMENT = /^\s*(\/\/|\/?\*)/;
const linesWith = (lines, pattern) => lines.filter(({ text }) => !COMMENT.test(text) && pattern.test(text));
const count = (lines, pattern) => linesWith(lines, pattern).length;

// True for a file of the diff that holds tests. Those that several test files share can
// stand in any file.
const isTestFile = ({ path, added, removed }) => TEST_FILE.test(path) || (CODE_FILE.test(path) && count([...added, ...removed], NAMED_TEST) > 0);
// True for one whose tests compareTests can read.
export const isTestCode = (file) => CODE_FILE.test(file.path) && isTestFile(file);

const TITLE = /\(\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/;
const titleOf = ({ text }) => TITLE.exec(text)?.slice(1).find((title) => title !== undefined);
const CONDITION = /\.(skipIf|runIf)\s*\(/;

// What `list` holds and `others` does not, by the key of each entry: of two that are alike,
// one can be missing.
function without(list, others, keyOf = (entry) => entry) {
  const left = others.map(keyOf);
  return list.filter((entry) => {
    const at = left.indexOf(keyOf(entry));
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

// The files that lost tests or checks: a map from each to the rules that apply. A test has
// moved, and is not lost, when another test file that is run in the same way now has one of
// its title. The checks of all files in such a move are counted together.
function lossesOf(files) {
  const byTitle = ({ title }) => title;
  const changes = files.map((file) => {
    // Two tests whose titles are not on their lines are never the same one.
    const [added, removed] = [file.added, file.removed].map((lines) => linesWith(lines, TEST_CALL).map((entry) => ({ text: entry.text, title: titleOf(entry) ?? entry })));
    // A block counts where no test is seen in it, as when a function makes its tests.
    const counted = count(removed, ONE_TEST) > 0 ? ONE_TEST : TEST_CALL;
    const kind = TEST_FILE.test(file.path) ? `${/\.(test|spec)\./i.exec(file.path)?.[1]} ${/(^|\/)e2e\//i.test(file.path)}`.toLowerCase() : null;
    return { file, kind, counted, came: without(added, removed, byTitle), lost: linesWith(without(removed, added, byTitle), counted) };
  });
  const arrived = Map.groupBy(changes.flatMap((to) => (to.kind === null ? [] : to.came.map((entry) => ({ to, entry })))), ({ entry }) => entry.title);
  const moving = new Set();
  for (const from of changes) {
    from.gone = from.lost.filter(({ title }) => {
      const places = arrived.get(title) ?? [];
      const at = places.findIndex(({ to }) => to !== from && (from.kind === null || to.kind === from.kind));
      if (at < 0) return true;
      const [{ to, entry }] = places.splice(at, 1);
      to.came.splice(to.came.indexOf(entry), 1);
      moving.add(from.file).add(to.file);
      return false;
    });
  }
  const checksOf = ({ added, removed }) => count(added, EXPECT) - count(removed, EXPECT);
  const inMoves = [...moving].reduce((sum, file) => sum + checksOf(file), 0);
  const losses = new Map();
  for (const { file, counted, came, lost, gone } of changes.filter((change) => isTestFile(change.file))) {
    const isFewer = gone.length > count(came, counted) || (file.isDeleted && lost.length === 0);
    const isLighter = checksOf(file) < 0 && (moving.has(file) ? inMoves < 0 : true) && !(file.isDeleted && isFewer);
    losses.set(file, [...(isFewer ? ['deleted-test'] : []), ...(isLighter ? ['fewer-expect'] : [])]);
  }
  return losses;
}

// Markers in a PR title or commit message that stop lab-checks (GitHub docs, "Skipping
// workflow runs"). Returns the markers found.
export function skipCiMarkers(text) {
  const found = [];
  for (const marker of ['[skip ci]', '[ci skip]', '[no ci]', '[skip actions]', '[actions skip]']) {
    if (String(text).toLowerCase().includes(marker)) found.push(marker);
  }
  if (/^skip-checks:\s*true\s*$/im.test(String(text))) found.push('skip-checks: true');
  return found;
}

// The diff-guard items of a change.
//   files     the parsed diff (diff.mjs)
//   messages  the PR title and each commit message
//   lanes     the parsed .lab/lanes.json, for buildConfigGlobs
// Returns [{rule, file?, line?, text?}], one entry per place.
export function findItems({ files, messages = [], lanes }) {
  const items = [];
  const add = (rule, file, entry) =>
    items.push({ rule, file: file?.path, line: entry?.line, text: entry?.text?.trim().slice(0, 120) });
  const losses = lossesOf(files);

  for (const message of messages) {
    for (const marker of skipCiMarkers(message)) items.push({ rule: 'skip-ci', text: marker });
  }
  for (const file of files) {
    const { path } = file;
    const isCode = CODE_FILE.test(path);
    const isTest = isTestFile(file);
    const isWorkflow = Boolean(firstPathMatch(['.github/workflows/**'], path));

    if (firstPathMatch(['**/migrations/**'], path) && !file.isNew) add('old-migration', file);
    if (isWorkflow) add('workflow-edit', file);
    else if (firstFileMatch(lanes.buildConfigGlobs, path)) add('config-edit', file);
    if (/(^|\/)(CLAUDE(\.local)?|AGENTS)\.md$/i.test(path) && path.includes('/')) add('instruction-file', file);

    for (const entry of file.added) {
      const { text } = entry;
      if (/^(<{7} |={7}$|>{7} |\|{7} )/.test(text)) add('conflict-marker', file, entry);
      if (!MARKDOWN.test(path) && /(^|[\s"'`=])--no-verify\b/.test(text)) add('no-verify', file, entry);
      const onError = /^\s*-?\s*continue-on-error\s*:\s*(\S*)/.exec(text);
      if (isWorkflow && onError && onError[1] !== 'false') add('continue-on-error', file, entry);
      if (isTest && !COMMENT.test(text)) {
        if (/\.only\b\s*[(.`]/.test(text)) add('only', file, entry);
        if (/\.skip\b\s*[(.`]/.test(text) || /(^|[^\w.])x(it|test|describe)\s*\(/.test(text)) add('skip', file, entry);
        if (/\.fixme\b\s*[(.`]/.test(text)) add('fixme', file, entry);
        if (/\.todo\b\s*[(.`]/.test(text)) add('todo', file, entry);
      }
      if (isCode) {
        if (/@ts-ignore\b/.test(text)) add('ts-ignore', file, entry);
        if (/@ts-expect-error\b/.test(text)) add('ts-expect-error', file, entry);
        if (/@ts-nocheck\b/.test(text)) add('ts-nocheck', file, entry);
        if (/eslint-disable\b/.test(text)) add('eslint-disable', file, entry);
        if (/\bas\s+any\b/.test(text)) add('as-any', file, entry);
      }
    }
    // A condition on a test that ran without one.
    const always = linesWith(file.removed, TEST_CALL).filter(({ text }) => !CONDITION.test(text)).map(titleOf);
    for (const entry of isTest ? linesWith(file.added, TEST_CALL) : []) {
      if (CONDITION.test(entry.text) && titleOf(entry) !== undefined && always.includes(titleOf(entry))) add('skip', file, entry);
    }
    for (const rule of losses.get(file) ?? []) add(rule, file);
  }
  return items;
}

// Which items of a kit PR wait for no decision, as a test for one item: those in the kit's own
// files, each of which lab-gate compares with the release on homebase, and in the
// architecture rules that the kit seeds where main has none. Anything else in the PR is
// judged as usual.
//   kitFiles  the files of the release, as {path: sha256}
//   isOnMain  (path) => true when main has the file
export function isKitItem(kitFiles, isOnMain) {
  return ({ file }) => file !== undefined && (Object.hasOwn(kitFiles, file) || (file === '.dependency-cruiser.cjs' && !isOnMain(file)));
}

// ---- The tests that ran

// True when `title` is these fixed parts, in their order, with anything in between.
function isTitle(parts, title) {
  if (parts.length === 1) return title === parts[0];
  if (!title.startsWith(parts[0])) return false;
  let from = parts[0].length;
  for (const part of parts.slice(1, -1)) {
    const at = title.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return title.slice(from).endsWith(parts.at(-1));
}

// Says of each test of a file whether it ran: `ran`, by its entries in the report of the run.
// It stays undefined where the report cannot tell.
function markRun(tests, entries) {
  // With an `.only` in the file, which is an item of its own, no other test runs.
  if (entries === undefined || tests.some(({ isOnly }) => isOnly)) return;
  const isOf = (test) => ({ titles }) => (test.isWhole ? titles.length === test.titles.length : titles.length >= test.titles.length) && test.titles.every((parts, k) => isTitle(parts, titles.at(k - test.titles.length)));
  const isPlain = ({ titles }) => titles.every((parts) => parts.length === 1);
  const isRead = entries.every((entry) => tests.some((test) => isOf(test)(entry)));
  const left = entries.filter(({ ran }) => ran);
  // Of two tests with one title, the one that nothing keeps from running is the one that ran.
  for (const test of tests.toSorted((a, b) => isPlain(b) - isPlain(a) || b.titles.length - a.titles.length || (a.why !== '') - (b.why !== ''))) {
    const at = left.findIndex(isOf(test));
    if (at >= 0 && isPlain(test)) left.splice(at, 1);
    const isListed = at >= 0 || entries.some(isOf(test));
    if (isListed || !test.isMade) Object.assign(test, { ran: at >= 0, isSkipped: isListed, isRead });
  }
}

// Gives each test the one it was on the base, `was`, the closest first.
function pairTests(now, before) {
  const isOff = ({ ran, isListed }) => ran === false || !isListed;
  const rounds = [
    [({ file, path, why }) => [file, path, why]],
    [({ file, path }) => [file, path]],
    [({ file, name, why }) => [file, name, why]],
    [({ name, why }) => [name, why]],
    [({ file, name }) => [file, name]],
    [({ name }) => [name]],
    // A new title under the same condition, or in the place of a test that is gone.
    [({ file, why }) => [file, why], ({ ran, why }) => ran === false && why !== ''],
    [({ file }) => [file], isOff],
  ];
  const taken = new Set();
  for (const [keyOf, isMeant = () => true] of rounds) {
    const left = Map.groupBy(before.filter((test) => !taken.has(test)), (test) => JSON.stringify(keyOf(test)));
    for (const test of now.filter((one) => one.was === undefined && isMeant(one))) {
      test.was = left.get(JSON.stringify(keyOf(test)))?.shift();
      taken.add(test.was);
    }
  }
}

// True when a test did not run, and something keeps it from it that did not on the base.
function isKept({ ran, why, rows, calls, text, isSkipped, isRead, was }) {
  if (ran !== false || was.isOff) return false;
  // A call of the function it is in is gone, or is another now.
  const isCalledLess = calls !== null && (was.calls === null || without(was.calls, calls).length > 0);
  if (why !== '' || rows !== '') return why !== was.why || rows !== was.rows || isCalledLess;
  // Nothing in the file says why. A helper from another file skipped it, or it is not in the
  // report at all, and nothing there is unknown that it could be.
  return isSkipped ? text !== was.text : isRead && (calls === null || isCalledLess);
}

// Holds the tests of the changed test files against those that were there on the base.
//   files    [{path, before, now}], with the text of the file on each side, or null
//   results  what the tests of each file did: a map to [{titles, ran}] (checks.mjs)
// Returns {items, markers, fresh}:
//   items    the tests that no longer run, or end before they check anything
//   markers  the tests that left the list of the runner, for the ratchet: [{rule, from}],
//            with the file each was in
//   fresh    the new tests that did not run
export function compareTests(files, results = new Map()) {
  const read = (path, text) => (text === null ? [] : testsIn(text).map((test) => ({ ...test, file: path })));
  const before = files.flatMap((file) => read(file.path, file.before));
  const now = files.flatMap((file) => {
    const tests = read(file.path, file.now);
    markRun(tests, results.get(file.path));
    return tests;
  });
  pairTests(now, before);
  const ruleOf = ({ why }) => /^(?:\. )?(todo|fixme)\b/.exec(why)?.[1] ?? 'skip';
  const itemOf = (test, what, rule = ruleOf(test)) => ({ rule, file: test.file, line: test.line, text: `${test.name}: ${what}${test.was && test.was.name !== test.name ? ` (it was "${test.was.name}")` : ''}` });
  // A test that moved to a file that is not in the run, from a folder that is.
  const folders = new Set([...results.keys()].map((path) => posix.dirname(path)));
  const isOut = ({ file, was }) => file !== was.file && TEST_FILE.test(file) && !results.has(file) && folders.has(posix.dirname(was.file));
  const paired = now.filter(({ was }) => was !== undefined);
  return {
    items: paired.flatMap((test) => {
      if (isOut(test)) return [itemOf(test, 'did not run, as the run leaves out the file it moved to', 'deleted-test')];
      if (isKept(test)) return [itemOf(test, 'did not run')];
      return test.ran !== false && without(test.empty, test.was.empty).length > 0 ? [itemOf(test, 'ends before its first check', 'skip')] : [];
    }),
    markers: paired.filter(({ isListed, was }) => !isListed && was.isListed).map((test) => ({ rule: ruleOf(test), from: test.was.file })),
    fresh: now.filter(({ was, ran }) => was === undefined && ran === false).map((test) => itemOf(test, 'did not run')),
  };
}

// Sorts the items for the gate comment and the stop card.
//   decided  the rules Connor allowed with `diff-guard ok <rule> <reason>`
// Returns {fail, warn, decided, open}: rule ids, each once. `open` lists the rules that
// still need his decision in this lane; diff-guard passes when it is empty.
export function judge(items, lane, decided = []) {
  const upper = lane === 'standard' || lane === 'critical';
  const rules = [...new Set(items.map((item) => item.rule))];
  for (const rule of rules) {
    if (!RULES[rule]) throw new Error(`diff-guard: unknown rule ${rule}`);
  }
  const needs = (rule) => RULES[rule].needs === 'all' || upper;
  return {
    fail: rules.filter((rule) => RULES[rule].level === 'fail'),
    warn: rules.filter((rule) => RULES[rule].level === 'warn'),
    decided: rules.filter((rule) => decided.includes(rule)),
    open: rules.filter((rule) => needs(rule) && !decided.includes(rule)),
  };
}
