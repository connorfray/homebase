// What lab-checks runs in CI (PROTOCOL.md section 5): `lab check --ci` and
// `lab doctor --ci`. There is no session and no state here. The commands and rules come
// from the base branch, so a PR cannot loosen the checks it is run through; the PR's own
// code still runs (npm ci, the tests), which is why the job holds no secret and a
// read-only token.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { runChecks } from './checks.mjs';
import { unpinnedActions } from './gate-run.mjs';
import { changedFiles, importedPaths, listFiles, mergeBase, showFile } from './git.mjs';
import { labelLane } from './lanes.mjs';
import { lintNotebook } from './notebook.mjs';
import { readRecord } from './receipt.mjs';
import { runRedFirst } from './redfirst.mjs';
import { assertValid } from './schema.mjs';
import { kitDrift } from './start.mjs';
import { loadSchema } from './state.mjs';

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const MAX_CLAUDE_MD_LINES = 200;

// A rule or project file as it is on the base branch. When the base has none (the PR
// that installs the kit), the PR's own copy is used, and `fromBase` says so.
export function baseConfig(root, base, name) {
  const schema = loadSchema(name);
  const text = showFile(root, base, `.lab/${name}.json`);
  if (text !== null) return { value: assertValid(schema, JSON.parse(text), `.lab/${name}.json on the base branch`), fromBase: true };
  const local = join(root, '.lab', `${name}.json`);
  if (!existsSync(local)) return { value: null, fromBase: false };
  return { value: assertValid(schema, JSON.parse(readFileSync(local, 'utf8')), `.lab/${name}.json`), fromBase: false };
}

// `lab check --ci`.
//   base    the commit to compare with: main as the PR was merged into it for this run, or
//           the commit before a push
//   labels  the PR's labels (a `lab:<lane>` label raises the lane)
//   prBody  the PR's body, read for the receipt's `diff-guard ok` decisions
// Returns {ok, lines, evidence}.
//   afterMerge  true for the run on main after a merge (a push event)
export function runCiChecks({ root, base, labels = [], prBody = '', evidencePath, redFirst = runRedFirst, afterMerge = false }) {
  const lanes = baseConfig(root, base, 'lanes');
  const project = baseConfig(root, base, 'project');
  if (lanes.value === null || project.value === null) {
    return { ok: false, lines: ['lab-checks: this repository has no .lab/lanes.json or .lab/project.json.'], evidence: [] };
  }
  const record = readRecord('receipt', prBody, loadSchema('receipt'));
  const approvals = record.status === 'ok' && record.value.kind === 'change' ? record.value.approvals : [];
  const from = mergeBase(root, base, 'HEAD');
  const started = Date.now();
  // A kit PR (its receipt is a kit receipt) writes the kit's own workflows and scripts,
  // which diff-guard would hold for Connor's decision on every install and update. Those
  // files are left to lab-gate, which compares each one with the release on homebase.
  // Only the files the kit receipt lists are left out, and the architecture rules file
  // an install seeds; anything else in the PR is judged as usual.
  const kitFiles = record.status === 'ok' && record.value.kind !== 'change' ? new Set(Object.keys(record.value.files)) : null;
  const exempt = (item) => kitFiles !== null && item.file !== undefined && (kitFiles.has(item.file) || (item.file === '.dependency-cruiser.cjs' && showFile(root, from, item.file) === null));
  const run = runChecks({
    root,
    lanes: lanes.value,
    // On the PR that installs the kit, main has no project.json: only the built-in
    // checks run, since the PR would otherwise choose its own commands.
    project: project.fromBase ? project.value : { ...project.value, commands: {} },
    state: { base: from, approvals, lane: { effective: labelLane(labels) ?? 'docs' } },
    // With no commands to run, the lane's commands are not counted as missing: the PR
    // that installs the kit could never pass its own check otherwise.
    builtinsOnly: !project.fromBase,
    exempt,
    // Diff-guard decisions are recorded in the PR body (`diff-guard ok`, or a kit receipt).
    // The run after a merge has no PR body, so it cannot know them: it names the items
    // and does not fail on them. They were judged on the PR, where the check can block.
    guardReportsOnly: afterMerge,
  });
  const lines = [...run.lines];
  if (!project.fromBase) lines.push('The base branch has no .lab/project.json yet: only the built-in checks ran.');
  // A lane the labels raise is already in `run.lane` through state.lane.effective.
  const evidence = run.checks.map((check) => ({ name: check.name, exit: check.exit, testsRun: check.testsRun, skipped: check.skipped, durationSec: 0 }));
  // Strict red-first: the tests the receipt names as red must fail on the base and pass
  // on the head. Without the base's own project.json the PR would choose what runs.
  let ok = run.ok;
  const redTests = record.status === 'ok' && record.value.kind === 'change' ? record.value.redTests : [];
  if (redTests.length > 0 && project.fromBase && run.checks.length > 0) {
    const red = redFirst({ root, base: from, tests: redTests });
    lines.push(...red.lines);
    evidence.push({ name: 'red-first', exit: red.ok ? 0 : 1, testsRun: redTests.length, skipped: 0, durationSec: 0 });
    if (!red.ok) ok = false;
  }
  if (evidence.length > 0) evidence[0].durationSec = Math.round((Date.now() - started) / 1000);
  if (evidencePath) {
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify({ lane: run.lane ?? null, checks: evidence }, null, 2)}\n`);
  }
  return { ok, lines, evidence, lane: run.lane ?? null };
}

// Lints docs/lab/ at HEAD against `base`. Returns {errors, warnings}.
export function notebookLint(root, base) {
  const from = mergeBase(root, base, 'HEAD');
  const pages = (ref) =>
    Object.fromEntries(
      listFiles(root, ref)
        .filter((path) => path.toLowerCase().startsWith('docs/lab/') && path.endsWith('.md'))
        .map((path) => [path, showFile(root, ref, path) ?? '']),
    );
  return lintNotebook({
    head: pages('HEAD'),
    base: pages(from),
    readFile: (path) => showFile(root, 'HEAD', path),
    changed: changedFiles(root, base, 'HEAD').map((file) => file.path),
    imported: importedPaths(root, 'HEAD'),
  });
}

// `lab doctor --ci`: what must hold in the repository itself, whoever changed it.
//   base  when given, the notebook is linted against it too
// Returns {ok, lines}.
export function doctorCi({ root, base = null }) {
  const lines = [];
  let ok = true;
  const report = (name, problems) => {
    lines.push(`- ${name}: ${problems.length === 0 ? 'ok' : `FAIL (${problems.slice(0, 4).join('; ')})`}`);
    if (problems.length > 0) ok = false;
  };
  const lockPath = join(root, '.lab', 'lock.json');
  if (existsSync(lockPath)) {
    const lock = assertValid(loadSchema('lock'), JSON.parse(readFileSync(lockPath, 'utf8')), '.lab/lock.json');
    report('kit files match the lock', kitDrift(root, lock).map((d) => `${d.path} ${d.problem}`));
  } else {
    lines.push('- kit files match the lock: skipped (no .lab/lock.json)');
  }
  const workflows = listFiles(root, 'HEAD').filter((path) => WORKFLOW.test(path));
  report('actions pinned to full SHAs', workflows.flatMap((path) => unpinnedActions(readFileSync(join(root, path), 'utf8')).map((ref) => `${path}: ${ref}`)));
  const claudeMd = join(root, 'CLAUDE.md');
  const length = existsSync(claudeMd) ? readFileSync(claudeMd, 'utf8').split('\n').length : 0;
  report(`CLAUDE.md under ${MAX_CLAUDE_MD_LINES} lines`, length > MAX_CLAUDE_MD_LINES ? [`${length} lines`] : []);
  if (base !== null) {
    const lint = notebookLint(root, base);
    report('notebook lint', lint.errors);
    for (const warning of lint.warnings.slice(0, 5)) lines.push(`  warning: ${warning}`);
  }
  return { ok, lines: ['lab doctor --ci:', ...lines] };
}
