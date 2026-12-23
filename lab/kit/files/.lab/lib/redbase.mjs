// Two checks that compare against "before" (PROTOCOL.md section 5):
//   lab red       a bug fix's named test must fail an assertion on the old code first,
//                 so a test that proves nothing is noticed before the fix is written
//   lab baseline  today's lint failures on main are recorded, so only new ones fail

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { isAllowedRepro } from './findings.mjs';
import { runCommand } from './run.mjs';
import { assertValid } from './schema.mjs';
import { loadSchema } from './state.mjs';

const RED = 'red:';

// `lab red <command>`: runs the named test on the current tree and records it only if it
// fails on an assertion. A pass, a crash or a compile error proves nothing.
//   command  `npx vitest run <file> [-t <name>]` or `npx playwright test <file> [-g <name>]`
//   run      (command) => {exit, assertion, testsRun}
// Returns {ok, check?, lines}.
export function recordRed({ command, tree, run }) {
  if (!isAllowedRepro(command) || command.trim() === 'npx tsc -b') {
    return { ok: false, lines: ['Name the test as `npx vitest run <file> [-t <name>]` or `npx playwright test <file> [-g <name>]`.'] };
  }
  const result = run(command.trim());
  if (result.exit === 0) {
    return { ok: false, lines: ['The test passes on the code as it is, so it does not show the bug.', 'Write it so it fails for the reason Connor reported, before you write the fix.'] };
  }
  if (!result.assertion) {
    return { ok: false, lines: ['The test did not fail on an assertion (a crash, a timeout or a compile error).', 'That is not evidence of the bug: make it run, and fail on an `expect`.'] };
  }
  const check = { name: `${RED}${command.trim()}`, cmd: command.trim(), failKind: 'assertion', exit: 1, testsRun: result.testsRun ?? 1, skipped: 0, tree, flaky: false };
  return { ok: true, check, lines: ['Recorded: the test fails on an assertion on this tree.', 'Now write the fix. The same test must pass in `npm run lab -- check`.'] };
}

// The red tests of a change, for its receipt: [{file, name}].
export function redTests(checks) {
  return checks
    .filter((check) => check.name.startsWith(RED) && check.failKind === 'assertion')
    .map((check) => {
      const m = /^npx (?:vitest run|playwright test) (\S+)(?: -[tg] (.+))?$/.exec(check.cmd);
      return { file: m?.[1] ?? check.cmd, name: (m?.[2] ?? '').replace(/^["']|["']$/g, '') };
    });
}

// The other way round, for a change that is picked up from its PR: the checks that stand for
// the red tests of its receipt. They ran on a tree of their own, which the receipt leaves out.
export function redChecks(tests) {
  return tests.map(({ file, name }) => {
    const cmd = /\s/.test(file) ? file : `npx vitest run ${file}${name === '' ? '' : ` -t "${name}"`}`;
    return { name: `${RED}${cmd}`, cmd, failKind: 'assertion', exit: 1, testsRun: 1, skipped: 0, tree: '0'.repeat(40), flaky: false };
  });
}

// Counts problems per file and rule from ESLint's JSON output: [{check, file, rule, count}].
export function lintEntries(json, root) {
  const results = JSON.parse(json);
  if (!Array.isArray(results)) throw new Error('the lint output is not ESLint JSON');
  const counts = new Map();
  for (const result of results) {
    const file = relative(root, result.filePath).split(sep).join('/');
    for (const message of result.messages ?? []) {
      if (message.severity !== 2 && message.severity !== 1) continue;
      const key = `${file}\u0000${message.ruleId ?? 'parse-error'}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([key, count]) => {
      const [file, rule] = key.split('\u0000');
      return { check: 'lint', file, rule, count };
    })
    .sort((a, b) => (a.file + a.rule < b.file + b.rule ? -1 : 1));
}

// The problems that are new against the baseline: more of a rule in a file than before.
export function newProblems(entries, baseline) {
  const before = new Map((baseline?.entries ?? []).map((e) => [`${e.check}\u0000${e.file}\u0000${e.rule}`, e.count]));
  return entries
    .map((e) => ({ ...e, count: e.count - (before.get(`${e.check}\u0000${e.file}\u0000${e.rule}`) ?? 0) }))
    .filter((e) => e.count > 0);
}

export function readBaseline(root) {
  const path = join(root, '.lab', 'baseline.json');
  if (!existsSync(path)) return null;
  return assertValid(loadSchema('baseline'), JSON.parse(readFileSync(path, 'utf8')), '.lab/baseline.json');
}

// True for a lint command whose output the lab can count per file and rule.
export const isEslint = (command) => /(^|\s)(npx\s+)?eslint(\s|$)/.test(command ?? '');

// True for a Biome lint command: `npx biome lint|check|ci ...`.
export const isBiome = (command) => /(^|\s)(npx\s+)?(@biomejs\/biome|biome)\s+(lint|check|ci)(\s|$)/.test(command ?? '');

// Counts problems per file and rule from Biome's JSON reporter (read from Biome 2.6.11):
// {diagnostics: [{severity, category, location: {path}}]}. Errors and warnings count,
// as with ESLint; notes do not. The reporter is marked experimental by Biome, so a
// shape this does not know is an error, never an empty list.
export function biomeEntries(json, root) {
  const report = JSON.parse(json);
  if (!Array.isArray(report?.diagnostics)) throw new Error('the lint output is not Biome JSON');
  const base = `${String(root).replaceAll('\\', '/').replace(/\/+$/, '')}/`;
  const counts = new Map();
  for (const diagnostic of report.diagnostics) {
    if (diagnostic.severity !== 'error' && diagnostic.severity !== 'warning' && diagnostic.severity !== 'fatal') continue;
    let file = String(diagnostic.location?.path ?? '(no file)').replaceAll('\\', '/');
    if (file.toLowerCase().startsWith(base.toLowerCase())) file = file.slice(base.length);
    const key = `${file.replace(/^\.\//, '')}\u0000${diagnostic.category ?? 'parse-error'}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, count]) => {
      const [file, rule] = key.split('\u0000');
      return { check: 'lint', file, rule, count };
    })
    .sort((a, b) => (a.file + a.rule < b.file + b.rule ? -1 : 1));
}

// True for a lint command whose output the lab can count per file and rule.
export const isCountable = (command) => isEslint(command) || isBiome(command);

// The kit's own files, agents' working copies and the lab's repro tests are not the
// project's code. A linter that does not leave them out must not fail the project for them:
// a kit update could not pass its own check, nor a change whose review found something.
const NOT_THE_PROJECTS = /^(\.lab|\.claude\/worktrees|lab-repro)\//i;
export const ofTheProject = (entries) => entries.filter((entry) => !NOT_THE_PROJECTS.test(entry.file));

// Runs the mapped lint command with JSON output: {entries, why, stopped}. `entries` holds
// the project's problems. It is null when the run left none to read, which the caller
// treats as a failed run: `why` says what happened, and `stopped` that it was the limit.
export function runLint(root, command, limitMs) {
  const [flag, read] = isBiome(command) ? ['--reporter=json', biomeEntries] : ['--format json', lintEntries];
  const { stdout, stopped } = runCommand(`${command} ${flag}`, { cwd: root, limitMs });
  if (stopped !== null) return { entries: null, why: stopped, stopped: true };
  try {
    return { entries: ofTheProject(read(stdout, root)), why: '', stopped: false };
  } catch {
    return { entries: null, why: 'the linter left no JSON to read', stopped: false };
  }
}

// `lab baseline`: writes .lab/baseline.json from the lint problems on this commit.
export function writeBaseline({ root, mainSha, entries }) {
  const baseline = assertValid(loadSchema('baseline'), { mainSha, entries }, '.lab/baseline.json');
  writeFileSync(join(root, '.lab', 'baseline.json'), `${JSON.stringify(baseline, null, 2)}\n`);
  return baseline;
}
