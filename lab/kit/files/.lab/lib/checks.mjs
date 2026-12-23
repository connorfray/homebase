// `lab check` (PROTOCOL.md section 5): runs the checks of the change's lane on the
// committed tree and records each result with that tree.
//
// Only commands mapped in .lab/project.json run. A check the lane needs that is not
// mapped is UNMAPPED, which is never green. Test counts come from the runner's JSON
// report, never from an exit code or console text: a test command that leaves no report,
// or whose report shows zero tests, fails.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isLockfile, lockfileProblems, runAudits } from './deps.mjs';
import { parseDiff } from './diff.mjs';
import { compareTests, findItems, isTestCode, judge } from './diffguard.mjs';
import { decidedRules } from './gate.mjs';
import { runGitleaks } from './gitleaks.mjs';
import { diffText, git, laneInputs, listFiles, mergeBase, showFile, status, treeOf } from './git.mjs';
import { computeLane, laneRank, maxLane } from './lanes.mjs';
import { isMigration, migrationProblems } from './migrations.mjs';
import { NOT_PROJECT_TESTS, runRatchet } from './ratchet.mjs';
import { isCountable, newProblems, readBaseline, runLint } from './redbase.mjs';
import { firstLine, LIMIT_MS, RAISE_LIMIT, runCommand } from './run.mjs';
import { scanDiff } from './secrets.mjs';

// The mapped commands each lane runs, in order, and which of them the lane needs.
// "docs" runs only the built-in checks.
const LANE_COMMANDS = {
  docs: [],
  quick: ['typecheck', 'lint', 'depcruise', 'unit'],
  standard: ['typecheck', 'lint', 'depcruise', 'unit', 'build'],
  critical: ['typecheck', 'lint', 'depcruise', 'unit', 'build', 'migrations', 'e2e'],
};
const NEEDED = { docs: [], quick: ['typecheck', 'unit'], standard: ['typecheck', 'unit', 'build'], critical: ['typecheck', 'unit', 'build'] };
const TEST_COMMANDS = new Set(['unit', 'e2e']);
// How long one mapped command may run: 20 minutes, or `checkTimeoutMinutes` from the
// project file for a project whose own test run takes longer.
export const commandTimeoutMs = (project) => (Number.isInteger(project?.checkTimeoutMinutes) ? project.checkTimeoutMinutes * 60 * 1000 : LIMIT_MS);

// The Vitest config a reviewer's repro test runs with (findings.mjs names it on the
// command line). It runs only the tests in lab-repro/, and with `globals` on, since a
// reviewer writes a bare test body with `it` and `expect` and no imports of them. The
// project's own Vitest config is not used: it leaves lab-repro/ out.
export const REPRO_CONFIG_PATH = 'lab-repro/vitest.config.ts';
export const REPRO_CONFIG = [
  '// Written by the lab for review repro tests. Do not edit: it is rewritten on each run.',
  "import { defineConfig } from 'vitest/config';",
  '',
  'export default defineConfig({',
  "  test: { include: ['lab-repro/**/*.test.ts'], globals: true },",
  '});',
  '',
].join('\n');

// A reviewer's test body as a whole test file. A body with no test in it is put into one,
// below its imports: at the top of a file, a failed assertion counts as a crash.
export function testFileOf(body) {
  if (/(?<![.\w$])(?:it|test)(?:\.\w+)*\s*\(/.test(body)) return body;
  const imports = [];
  const rest = body.replace(/^[ \t]*import\s(?:[^;'"]*?\sfrom\s*)?(['"])[^'"\n]+\1[ \t]*;?[ \t]*$/gm, (line) => {
    imports.push(line.trim());
    return '';
  });
  return [...imports, ...(imports.length > 0 ? [''] : []), "it('fails because of the defect', async () => {", rest.trim(), '});', ''].join('\n');
}

// The browser install of section 5, "End to end": Chromium only, with its system packages.
export const BROWSER_INSTALL = 'npx playwright install --with-deps chromium';
// True when the mapped end-to-end command is Playwright and the environment asks for the
// install (lab-checks sets LAB_INSTALL_BROWSERS).
export const needsBrowser = (mapped, env) => /^npx playwright test\b/.test(mapped ?? '') && env.LAB_INSTALL_BROWSERS === '1';

// Reads a Vitest or Playwright JSON report: {testsRun, skipped, failed, assertion}.
// `assertion` is true when every failure is an assertion error. Null when unreadable.
export function readReport(path) {
  let report;
  try {
    report = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (Number.isInteger(report?.numTotalTests)) {
    const failures = (report.testResults ?? []).flatMap((file) => file.assertionResults ?? []).filter((r) => r.status === 'failed');
    const failed = report.numFailedTests ?? failures.length;
    return {
      testsRun: (report.numPassedTests ?? 0) + failed,
      skipped: (report.numPendingTests ?? 0) + (report.numTodoTests ?? 0),
      failed,
      assertion: failures.length > 0 && failures.every((r) => (r.failureMessages ?? []).some((m) => /AssertionError|expected/i.test(m))),
    };
  }
  if (report?.stats && Number.isInteger(report.stats.expected)) {
    const { expected, unexpected = 0, flaky = 0, skipped = 0 } = report.stats;
    // Read from Playwright 1.66.1: a failed test's last result has status "failed" and an
    // error whose message starts "Error: expect(" when an assertion failed. A crash is
    // another error (a TypeError, say) and a timeout has status "timedOut".
    const failures = [];
    const walk = (suite) => {
      for (const spec of suite.specs ?? []) {
        for (const test of spec.tests ?? []) {
          if (test.status === 'unexpected') failures.push(test.results?.at(-1) ?? {});
        }
      }
      for (const child of suite.suites ?? []) walk(child);
    };
    for (const suite of report.suites ?? []) walk(suite);
    const isAssertion = (result) => result.status === 'failed' && /^Error: expect\(/.test(String(result.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, ''));
    return { testsRun: expected + unexpected + flaky, skipped, failed: unexpected, assertion: failures.length > 0 && failures.every(isAssertion) };
  }
  return null;
}

// The path in the repository of a file that a report names by its full path, or null for one
// that is elsewhere. Windows paths compare without regard to case in the part before it (a
// drive letter may be c: or C:).
const slashed = (text) => String(text).replaceAll('\\', '/');
function pathIn(root, path) {
  const folder = `${slashed(root).replace(/\/+$/, '')}/`;
  return slashed(path).slice(0, folder.length).toLowerCase() === folder.toLowerCase() ? slashed(path).slice(folder.length) : null;
}

// What the tests of each file did, by the JSON report of a Vitest run: a map from its path
// to [{titles, ran}], where the titles of the blocks around a test stand before its own.
export function readResults(reportFile, root) {
  const results = new Map();
  let report;
  try {
    report = JSON.parse(readFileSync(reportFile, 'utf8'));
  } catch {
    return results;
  }
  for (const { name, assertionResults = [] } of report?.testResults ?? []) {
    const path = pathIn(root, name);
    const tests = assertionResults.map(({ ancestorTitles = [], title, status: end }) => ({ titles: [...ancestorTitles, title], ran: end === 'passed' || end === 'failed' }));
    // Two projects of one Vitest config can each run the file.
    if (path !== null) results.set(path, [...(results.get(path) ?? []), ...tests]);
  }
  return results;
}

// Diff-guard items to look at, each with its file and line: the first few of each rule.
const SHOWN = 3;
const itemLines = (items) =>
  [...Map.groupBy(items, ({ rule }) => rule)].flatMap(([rule, all]) => [
    ...all.slice(0, SHOWN).map(({ file, line, text }) => `    ${[`${rule}:`, line === undefined ? file : `${file}:${line}`, text].filter(Boolean).join(' ')}`.slice(0, 160)),
    ...(all.length > SHOWN ? [`    ${rule}: and ${all.length - SHOWN} more`] : []),
  ]);

// The command as it is run: for the two runners the lab knows, flags are added so the
// run leaves a JSON report and skips the lab's repro folder.
function withReport(command, reportFile) {
  const env = { LAB_REPORT_FILE: reportFile };
  if (/^npx vitest run\b/.test(command)) {
    // A repro run names a file in lab-repro/ itself; every other run leaves that folder out.
    const exclude = command.includes('lab-repro/') ? '' : NOT_PROJECT_TESTS;
    return { command: `${command} --reporter=default --reporter=json --outputFile.json="${reportFile}"${exclude}`, env };
  }
  if (/^npx playwright test\b/.test(command)) {
    return { command: `${command} --reporter=json`, env: { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile } };
  }
  return { command, env };
}

// Runs one command as the check `name`: {check, tail, failed, stopped}.
function runOnce(root, name, mapped, tree, limitMs) {
  const tmp = join(root, '.lab', 'tmp');
  mkdirSync(tmp, { recursive: true });
  const reportFile = join(tmp, `report-${name}.json`);
  rmSync(reportFile, { force: true });
  const isTest = TEST_COMMANDS.has(name);
  const { command, env } = isTest ? withReport(mapped, reportFile) : { command: mapped, env: {} };
  const { exit, stdout, stderr, stopped } = runCommand(command, { cwd: root, env, limitMs });
  const check = { name, cmd: mapped, failKind: exit === 0 ? 'none' : 'error', exit, testsRun: 0, skipped: 0, tree, flaky: false };
  // The failed tests the report counts, or null without a report. Not part of `check`,
  // which is stored as it is.
  let failed = null;
  if (isTest) {
    const report = existsSync(reportFile) ? readReport(reportFile) : null;
    if (report === null) {
      check.exit = exit === 0 ? 1 : exit;
      check.failKind = 'no-report';
    } else {
      check.testsRun = report.testsRun;
      check.skipped = report.skipped;
      failed = report.failed;
      if (report.testsRun === 0) {
        check.exit = exit === 0 ? 1 : exit;
        check.failKind = 'zero-tests';
      } else if (exit !== 0) {
        check.failKind = report.assertion ? 'assertion' : 'error';
      }
    }
  }
  if (stopped !== null) check.failKind = 'timeout';
  // What to show under a failed check: the failed tests by name when the report has
  // them, since the end of a runner's own output is mostly decoration.
  const named = isTest && check.exit !== 0 && existsSync(reportFile) ? failedTests(reportFile) : [];
  const tail = named.length > 0 ? named.slice(0, 3) : `${stdout}${stderr}`.trimEnd().split('\n').slice(-6);
  return { check, tail, failed, stopped };
}

// The failed tests of a Vitest or Playwright JSON report, one line each: the test's name
// and the first line of why it failed. Empty when the report cannot be read.
export function failedTests(path) {
  let report;
  try {
    report = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return [];
  }
  const lines = [];
  if (Array.isArray(report?.testResults)) {
    for (const file of report.testResults) {
      // A file that did not load has no tests in the report, only the reason.
      if (file.status === 'failed' && (file.assertionResults ?? []).length === 0 && file.message) lines.push(`${slashed(String(file.name)).split('/').at(-1)}: ${firstLine(file.message)}`);
      for (const result of file.assertionResults ?? []) {
        if (result.status === 'failed') lines.push(`${result.fullName ?? result.title ?? 'a test'}: ${firstLine(result.failureMessages?.[0])}`);
      }
    }
  } else if (Array.isArray(report?.suites)) {
    const walk = (suite) => {
      for (const spec of suite.specs ?? []) {
        for (const test of spec.tests ?? []) {
          if (test.status === 'unexpected') lines.push(`${spec.title}: ${firstLine(test.results?.at(-1)?.error?.message)}`);
        }
      }
      for (const child of suite.suites ?? []) walk(child);
    };
    for (const suite of report.suites) walk(suite);
  }
  return lines.map((line) => line.slice(0, 200));
}

// Runs a finding's repro (findings.mjs) and says whether it failed on an assertion:
// {exit, assertion, covers?, said?}, where `said` is what a run that proved nothing left.
// A test body from a reviewer is written to lab-repro/ first. For `npx tsc -b` an error
// counts only inside the lines the finding cites.
export function runRepro(root, repro, finding) {
  if (repro.testFile) {
    mkdirSync(join(root, 'lab-repro'), { recursive: true });
    writeFileSync(join(root, repro.testFile), testFileOf(repro.testBody));
    // The repro's command names this config, so it has to be there. It is written each
    // time: lab-repro/ is gitignored, and the lab owns what is in it.
    writeFileSync(join(root, REPRO_CONFIG_PATH), REPRO_CONFIG);
  }
  if (repro.command === 'npx tsc -b') {
    const { exit, stdout, stderr } = runCommand(repro.command, { cwd: root });
    const cited = `${stdout}${stderr}`.split('\n').some((line) => {
      const m = /^(.+?)\((\d+),\d+\): error /.exec(line.trim());
      return m && m[1].replace(/\\/g, '/').endsWith(finding.file) && Number(m[2]) >= finding.line_start && Number(m[2]) <= finding.line_end;
    });
    return { exit, assertion: cited };
  }
  // A repro the builder wrote must also run a line the finding cites: a test can fail an
  // assertion about something else entirely. Coverage is measured for the cited file.
  const measured = finding && repro.own === false && /^npx vitest run\b/.test(repro.command);
  if (measured) rmSync(join(root, COVERAGE_DIR), { recursive: true, force: true });
  const { check, failed, tail } = runOnce(root, 'unit', measured ? measuredCommand(root, repro.command, finding.file) : repro.command, 'repro');
  // A measured run can exit non-zero with every test passing: a project's own coverage
  // thresholds also apply to this one-test run, and no single test meets them. So a
  // measured run passes or fails by its test report.
  const passedByReport = measured && check.failKind === 'error' && check.testsRun > 0 && failed === 0;
  const result = { exit: passedByReport ? 0 : check.exit, assertion: check.failKind === 'assertion' };
  if (result.exit !== 0 && !result.assertion) result.said = tail;
  if (!measured) return result;
  let covers = null;
  try {
    covers = coversLines(readFileSync(join(root, COVERAGE_DIR, 'coverage-final.json'), 'utf8'), finding.file, finding.line_start, finding.line_end, root);
  } catch {
    // no coverage report: it stays null, which does not confirm
  }
  return { ...result, covers };
}

// Runs a test command in a folder and returns what its report says:
// {testsRun, failed, skipped}, or null when it left no readable report. Used by the
// build bench to count hidden acceptance tests.
export function runForCounts(root, command) {
  const { check } = runOnce(root, 'unit', command, 'bench');
  if (check.failKind === 'no-report') return null;
  const report = readReport(join(root, '.lab', 'tmp', 'report-unit.json'));
  return report === null ? null : { testsRun: report.testsRun, failed: report.failed, skipped: report.skipped };
}

// Where a measured repro leaves its coverage report.
export const COVERAGE_DIR = '.lab/tmp/coverage';
// The Vitest flags of section 9. Istanbul, because Worker tests have no V8 coverage;
// reportOnFailure, because a repro fails on purpose and Vitest writes no coverage for a
// failing run without it.
export const coverageFlags = (file) =>
  ` --coverage.enabled --coverage.provider=istanbul --coverage.reporter=json --coverage.include="${file}" --coverage.reportsDirectory=${COVERAGE_DIR} --coverage.reportOnFailure`;

// The project's own Vitest config at the repository root, or null.
const ROOT_VITEST_CONFIGS = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => `vitest.config.${ext}`);
export const rootVitestConfig = (root) => ROOT_VITEST_CONFIGS.find((name) => existsSync(join(root, name))) ?? null;

// Where the lab writes the config a measured repro runs with.
export const MEASURE_CONFIG_PATH = 'lab-repro/vitest.measure.config.ts';
// That config: the project's own, with the coverage settings of section 9 merged in.
// The settings go in through a config and not through flags because a project's config
// may read the command line and change what it runs when it sees a coverage flag (the
// pilot app leaves its Worker tests out of any run started with one).
export const measureConfig = (projectConfig, file) =>
  [
    '// Written by the lab to measure a repro. Do not edit: it is rewritten on each run.',
    "import { defineConfig, mergeConfig } from 'vitest/config';",
    `import base from '../${projectConfig.replace(/\.[cm]?[jt]s$/, '')}';`,
    '',
    'export default defineConfig(async (env) => {',
    "  const own = typeof base === 'function' ? await base(env) : await base;",
    '  return mergeConfig(own, {',
    `    test: { coverage: { enabled: true, provider: 'istanbul', reporter: ['json'], include: [${JSON.stringify(file)}], reportsDirectory: '${COVERAGE_DIR}', reportOnFailure: true } },`,
    '  });',
    '});',
    '',
  ].join('\n');

// The command a measured repro runs. A test in lab-repro/ runs with the lab's own config,
// as a reviewer's does, since a project's config leaves that folder out. Otherwise, with a
// Vitest config at the root and no config named in the command, the lab writes its
// measuring config and names it; else the coverage settings are passed as flags.
export function measuredCommand(root, command, file) {
  if (/^npx vitest run lab-repro\//.test(command)) {
    writeFileSync(join(root, REPRO_CONFIG_PATH), REPRO_CONFIG);
    return `${command} --config ${REPRO_CONFIG_PATH}${coverageFlags(file)}`;
  }
  const projectConfig = rootVitestConfig(root);
  if (projectConfig === null || /(^|\s)(--config|-c)(\s|=)/.test(command)) return `${command}${coverageFlags(file)}`;
  mkdirSync(join(root, 'lab-repro'), { recursive: true });
  writeFileSync(join(root, MEASURE_CONFIG_PATH), measureConfig(projectConfig, file));
  return `${command} --config ${MEASURE_CONFIG_PATH}`;
}

// True when an Istanbul coverage-final.json shows that a statement of `file` on one of
// the lines start..end ran at least once.
//   root  the repository folder: the report names files by their full path, and the
//         finding by its path in the repository
export function coversLines(json, file, start, end, root) {
  for (const [path, entry] of Object.entries(JSON.parse(json))) {
    if (pathIn(root, entry?.path ?? path) !== slashed(file)) continue;
    for (const [id, where] of Object.entries(entry.statementMap ?? {})) {
      if ((entry.s?.[id] ?? 0) > 0 && where.start.line <= end && where.end.line >= start) return true;
    }
  }
  return false;
}

// Runs one mapped command. A failed test command reruns once on the same tree: a pass
// then marks it flaky, which is reported and does not block (section 5, "Flaky rerun").
function runMapped(root, name, mapped, tree, limitMs) {
  const first = runOnce(root, name, mapped, tree, limitMs);
  if (first.check.exit === 0 || !TEST_COMMANDS.has(name) || first.check.failKind !== 'assertion') return first;
  const second = runOnce(root, name, mapped, tree, limitMs);
  // The rerun has replaced the report that names the failed tests, so they go along.
  if (second.check.exit === 0) return { check: { ...second.check, flaky: true }, tail: first.tail, failed: first.failed };
  return first;
}

// Holds the tests of the changed files against those on the base, by what the unit run did
// with them (compareTests). Without a run that passed, only their text is compared, and so
// with one that picks tests by name: it says nothing of the others.
function compareRun({ root, base, files, unit }) {
  const isWhole = unit?.exit === 0 && !/\s(-t|--testNamePattern)\b/.test(unit.cmd);
  const results = isWhole ? readResults(join(root, '.lab', 'tmp', 'report-unit.json'), root) : new Map();
  const from = mergeBase(root, base, 'HEAD');
  const changed = files.filter((file) => isTestCode(file) || results.has(file.path));
  return compareTests(changed.map(({ path }) => ({ path, before: showFile(root, from, path), now: showFile(root, 'HEAD', path) })), results);
}

// Runs the lane's checks. Returns {ok, checks, lines, lane, open}:
//   checks  the entries for state.checks, all for the current tree
//   lines   what to print
//   open    diff-guard rules that need Connor's decision, for the diff, for tests that no
//           longer run, or for the ratchet
//   limitMs  how long one mapped command may run
export function runChecks({ root, state, lanes, project, builtinsOnly = false, exempt = () => false, guardReportsOnly = false, limitMs = commandTimeoutMs(project) }) {
  if (status(root).length > 0) {
    return { ok: false, checks: [], lines: ['Commit your work first: the checks run on a committed tree, and the receipt names that tree.'], open: [] };
  }
  const tree = treeOf(root, 'HEAD');
  const inputs = laneInputs(root, state.base, 'HEAD');
  if (inputs.files.length === 0) return { ok: false, checks: [], lines: ['Nothing has changed on this branch yet.'], open: [] };
  const computed = computeLane({ ...inputs, lanes, project });
  const lane = maxLane(state.lane.effective, computed.lane);
  const checks = [];
  const lines = [`Checks for lane ${lane}, on tree ${tree.slice(0, 12)}:`];
  let ok = true;
  const builtin = (name, cmd, problems) => {
    checks.push({ name, cmd, failKind: problems.length === 0 ? 'none' : 'found', exit: problems.length === 0 ? 0 : 1, testsRun: 0, skipped: 0, tree, flaky: false });
    lines.push(`- ${name}: ${problems.length === 0 ? 'pass' : `FAIL (${problems.slice(0, 3).join('; ')})`}`);
    if (problems.length > 0) ok = false;
  };

  // The second secret scanner: gitleaks on the change's commits, with the kit's config.
  // lab-checks requires it; on a laptop without it, only the lab's own patterns ran.
  const leaks = runGitleaks({ root, base: state.base, required: process.env.LAB_REQUIRE_GITLEAKS === '1' });
  if (leaks.status === 'missing' && leaks.problems.length === 0) lines.push("- gitleaks: not installed here, so only the lab's own patterns ran");
  else builtin('gitleaks', 'gitleaks git', leaks.problems);
  const files = parseDiff(diffText(root, state.base, 'HEAD'));
  builtin('secrets', 'lab check secrets', scanDiff(files).map((hit) => `${hit.file}:${hit.line} ${hit.what}`));
  const messages = git(['log', '--format=%B%x00', `${state.base}..HEAD`], { cwd: root }).split('\0').map((m) => m.trim()).filter(Boolean);
  const decided = decidedRules(state.approvals);
  const items = findItems({ files, messages, lanes }).filter((item) => !exempt(item));
  const guard = judge(items, lane, decided);
  const open = [...guard.open];
  if (guardReportsOnly && guard.open.length > 0) {
    checks.push({ name: 'diff-guard', cmd: 'lab check diff-guard', failKind: 'none', exit: 0, testsRun: 0, skipped: 0, tree, flaky: false });
    lines.push(`- diff-guard: not judged after a merge (decided on the PR: ${guard.open.join(', ')})`);
  } else {
    builtin('diff-guard', 'lab check diff-guard', guard.open.map((rule) => `${rule} needs Connor's decision`));
    lines.push(...itemLines(items.filter(({ rule }) => guard.open.includes(rule))));
  }

  // Any change to a lockfile: every package must come from the npm registry, under its
  // own name and version. A lockfile the change deleted has nothing to check.
  const locks = inputs.files.map((file) => file.path).filter((path) => isLockfile(path) && existsSync(join(root, path)));
  if (locks.length > 0) {
    builtin('dependencies', 'lab check dependencies', locks.flatMap((path) => lockfileProblems(readFileSync(join(root, path), 'utf8'), path)));
  }
  // The npm audits, on any dependency change and from the standard lane up, where the
  // packages are installed. Advisories warn; a bad or missing signature blocks.
  if (locks.length > 0 || laneRank(lane) >= laneRank('standard')) {
    const audits = runAudits({ root });
    if (audits.ran) {
      for (const warning of audits.warnings) lines.push(`- audit: WARNING (${warning})`);
      builtin('signatures', 'npm audit signatures', audits.problems);
    }
  }

  // Any change to a D1 migration: old files unchanged, numbers in order, destructive
  // statements marked. Applying them locally is the mapped `migrations` command.
  if (inputs.files.some((file) => isMigration(file.path))) {
    builtin('migrations-static', 'lab check migrations', migrationProblems({
      changed: inputs.files,
      baseFiles: listFiles(root, mergeBase(root, state.base, 'HEAD')),
      headFiles: listFiles(root, 'HEAD'),
      read: (path) => showFile(root, 'HEAD', path),
    }));
  }

  for (const name of builtinsOnly ? [] : LANE_COMMANDS[lane]) {
    const mapped = project.commands[name];
    if (mapped === undefined) {
      if (NEEDED[lane].includes(name)) {
        // Never green: the lane needs it, so the step fails until it is mapped.
        checks.push({ name, cmd: 'UNMAPPED', failKind: 'unmapped', exit: 1, testsRun: 0, skipped: 0, tree, flaky: false });
        lines.push(`- ${name}: UNMAPPED (the ${lane} lane needs it: map it in .lab/project.json)`);
        ok = false;
      } else {
        lines.push(`- ${name}: UNMAPPED`);
      }
      continue;
    }
    if (name === 'lint' && isCountable(mapped)) {
      // Lint is counted per file and rule and compared with the baseline: only problems
      // that are new fail. ESLint and Biome are the linters the lab can count.
      const { entries, why, stopped } = runLint(root, mapped, limitMs);
      const fresh = entries === null ? null : newProblems(entries, readBaseline(root));
      const passed = fresh !== null && fresh.length === 0;
      checks.push({ name, cmd: mapped, failKind: passed ? 'none' : stopped ? 'timeout' : fresh === null ? 'error' : 'found', exit: passed ? 0 : 1, testsRun: 0, skipped: 0, tree, flaky: false });
      if (passed) lines.push(`- lint: pass${entries.length > 0 ? ` (${entries.length} known problems are in the baseline)` : ''}`);
      else if (fresh === null) lines.push(`- lint: FAIL (${why}${stopped ? `; ${RAISE_LIMIT}` : ''})`);
      else lines.push(`- lint: FAIL (${fresh.length} new: ${fresh.slice(0, 3).map((e) => `${e.file} ${e.rule} +${e.count}`).join('; ')})`);
      if (!passed) ok = false;
      continue;
    }
    // A runner has no browser until one is installed. lab-checks asks for this; on the
    // laptop the browser is already there, and installing with --with-deps needs sudo.
    if (name === 'e2e' && needsBrowser(mapped, process.env)) {
      const installed = runCommand(BROWSER_INSTALL, { cwd: root });
      if (installed.exit !== 0) {
        checks.push({ name, cmd: mapped, failKind: 'error', exit: 1, testsRun: 0, skipped: 0, tree, flaky: false });
        lines.push(`- e2e: FAIL (the browser could not be installed: \`${BROWSER_INSTALL}\` ${installed.stopped ? `ran, and ${installed.stopped}` : `exited ${installed.exit}`})`);
        ok = false;
        continue;
      }
    }
    const { check, tail, failed, stopped } = runMapped(root, name, mapped, tree, limitMs);
    checks.push(check);
    if (check.exit === 0) {
      const tests = TEST_COMMANDS.has(name) ? ` (${check.testsRun} tests, ${check.skipped} skipped)` : '';
      lines.push(`- ${name}: pass${check.flaky ? ', flaky: failed once and passed on a rerun' : ''}${tests}`);
      if (check.flaky) lines.push(...tail.map((line) => `    ${line.slice(0, 160)}`), ...(failed > tail.length ? [`    and ${failed - tail.length} more`] : []));
    } else {
      const why = { 'zero-tests': 'no test ran', 'no-report': 'the run left no test report', assertion: 'a test failed', error: `exit ${check.exit}`, timeout: `${stopped}; ${RAISE_LIMIT}` }[check.failKind];
      lines.push(`- ${name}: FAIL (${why})`, ...tail.slice(-3).map((line) => `    ${line.slice(0, 160)}`));
      ok = false;
    }
  }
  // The diff-guard items that only a run can show: tests that no longer run.
  const compared = builtinsOnly ? { items: [], markers: [], fresh: [] } : compareRun({ root, base: state.base, files, unit: checks.find(({ name }) => name === 'unit') });
  const [off, fresh] = [compared.items, compared.fresh].map((all) => all.filter((item) => !exempt(item) && !items.some(({ rule, file, line }) => rule === item.rule && file === item.file && line === item.line)));
  if (off.length > 0) {
    const { warn: rules, open: undecided } = judge(off, lane, guardReportsOnly ? off.map(({ rule }) => rule) : decided);
    const verdict = guardReportsOnly ? `not judged after a merge (decided on the PR: ${rules.join(', ')})` : `pass (Connor allowed ${rules.join(', ')})`;
    lines.push(`- diff-guard, by what ran: ${undecided.length === 0 ? verdict : `FAIL (${undecided.map((rule) => `${rule} needs Connor's decision`).join('; ')})`}`, ...itemLines(off));
    if (undecided.length > 0) {
      Object.assign(checks.find(({ name }) => name === 'diff-guard'), { failKind: 'found', exit: 1 });
      open.push(...undecided.filter((rule) => !open.includes(rule)));
      ok = false;
    }
  }
  if (fresh.length > 0) lines.push('- new tests that did not run:', ...itemLines(fresh));

  // The test ratchet, from the standard lane up: no fewer tests than the base, no more
  // skips, unless Connor allowed it. It is static, so it runs even when a test above failed.
  if (!builtinsOnly && laneRank(lane) >= laneRank('standard')) {
    const markers = [...items.filter(({ rule }) => ['skip', 'todo', 'fixme'].includes(rule)).map(({ rule }) => ({ rule })), ...compared.markers];
    const ran = checks.some(({ name, testsRun }) => TEST_COMMANDS.has(name) && testsRun > 0);
    const ratchet = runRatchet({ root, base: state.base, commands: project.commands, markers, ran, decided, reportOnly: guardReportsOnly, limitMs });
    lines.push(...ratchet.lines);
    open.push(...ratchet.open.filter((rule) => !open.includes(rule)));
    const counted = Object.values(ratchet.head);
    if (counted.length > 0 || !ratchet.ok) {
      checks.push({
        name: 'ratchet', cmd: 'lab check ratchet', failKind: ratchet.ok ? 'none' : 'found', exit: ratchet.ok ? 0 : 1,
        testsRun: counted.reduce((sum, count) => sum + count.tests, 0), skipped: counted.reduce((sum, count) => sum + count.skipped, 0), tree, flaky: false,
      });
    }
    if (!ratchet.ok) ok = false;
  }
  return { ok, checks, lines, lane, computed, open };
}

// Records a check run in the state: the results for this tree replace older ones of the
// same name, the lane rises with what the diff shows, and a passing run moves the change
// on. Open diff-guard items become a card.
export function applyChecks(state, run, project) {
  if (run.checks.length === 0) return state;
  const names = new Set(run.checks.map((check) => check.name));
  state.checks = [...state.checks.filter((check) => !names.has(check.name)), ...run.checks];
  state.lane.computed = run.computed.lane;
  if (laneRank(run.lane) > laneRank(state.lane.effective)) state.lane.reasons = run.computed.reasons.slice(0, 10);
  state.lane.effective = run.lane;
  state.budget.ceilingUsd = project.budgets[run.lane].ceilingUsd;
  if (run.open.length > 0) {
    state.pendingCard = { id: 'diff-guard', replies: ['diff-guard ok <rule>[,<rule>] <reason>', 'stop'] };
  } else if (run.ok && (state.phase === 'build' || state.phase === 'check')) {
    const seats = run.lane === 'standard' || run.lane === 'critical';
    state.phase = seats && project.reviews === 'on' ? 'review' : 'receipt';
  } else if (!run.ok && state.phase === 'build') {
    state.phase = 'check';
  }
  return state;
}
