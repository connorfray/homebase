// Lane computation (PROTOCOL.md section 2). Pure functions: the caller supplies the diff,
// the rules and the file contents, so `lab size` and `lab-gate` share one implementation.

import { firstFileMatch, firstPathMatch, normalizePath } from './glob.mjs';

export const LANES = ['docs', 'quick', 'standard', 'critical'];

const NOTEBOOK_PREFIX = 'docs/lab/';
const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
]);
const SCRIPT_KEYS = ['scripts', 'engines', 'overrides', 'workspaces'];

export function laneRank(lane) {
  const rank = LANES.indexOf(lane);
  if (rank < 0) throw new Error(`unknown lane: ${lane}`);
  return rank;
}

// The highest of the given lanes; null and undefined entries are skipped.
export function maxLane(...lanes) {
  const known = lanes.filter((lane) => lane !== null && lane !== undefined);
  if (known.length === 0) throw new Error('maxLane needs at least one lane');
  return LANES[Math.max(...known.map(laneRank))];
}

// The highest `lab:<lane>` label in a list of every label ever added to the PR,
// or null. Other labels, including `lab:` ones that name no lane, are ignored.
export function labelLane(labels) {
  const lanes = labels
    .map((label) => /^lab:(.+)$/.exec(label)?.[1])
    .filter((lane) => LANES.includes(lane));
  return lanes.length > 0 ? maxLane(...lanes) : null;
}

// Lanes only rise: the effective lane is the highest of all four.
export function effectiveLane({ predicted, computed, labeled, raised }) {
  return maxLane(predicted, computed, labeled, raised);
}

// Parses `git diff --numstat -z --no-renames` output.
export function parseNumstat(text) {
  const records = text.split('\0');
  if (records.pop() !== '') throw new Error('numstat output does not end with NUL');
  return records.map((record) => {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(record);
    if (!m) throw new Error(`unreadable numstat record: ${JSON.stringify(record)}`);
    const binary = m[1] === '-' || m[2] === '-';
    return {
      path: m[3],
      added: binary ? 0 : Number(m[1]),
      deleted: binary ? 0 : Number(m[2]),
      binary,
    };
  });
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A key that changes exactly when a version range moves to a breaking release line:
// "3" for ^3.1.0, "0.4" for ^0.4.2, "0.0.7" for 0.0.7. Null for a range this cannot
// compare (a tag, a URL, a compound range), which the caller treats as a major change.
export function breakingKey(spec) {
  if (typeof spec !== 'string') return null;
  const m = /^[\^~]?v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:[-+][0-9A-Za-z.+-]+)?$/.exec(
    spec.trim(),
  );
  if (!m) return null;
  const [, major, minor, patch] = m;
  if (major !== '0') return major;
  if (minor === undefined || !/^\d+$/.test(minor)) return '0.x';
  if (minor !== '0') return `0.${minor}`;
  if (patch === undefined || !/^\d+$/.test(patch)) return '0.0.x';
  return `0.0.${patch}`;
}

// Compares two versions of one package.json (text, or null when the file is absent).
// Returns the reasons the change is critical and whether any dependency field changed.
export function analyzePackageJson(beforeText, afterText, dependencyFields) {
  const critical = [];
  let dependencyChanged = false;
  const parse = (text, which) => {
    if (text === null || text === undefined) return {};
    try {
      const value = JSON.parse(text);
      if (isPlainObject(value)) return value;
    } catch {
      // falls through
    }
    critical.push(`${which} package.json is not a JSON object`);
    return null;
  };
  const before = parse(beforeText, 'base');
  const after = parse(afterText, 'head');
  if (before === null || after === null) return { critical, dependencyChanged: true };

  for (const key of SCRIPT_KEYS) {
    if (JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)) {
      critical.push(`package.json "${key}" changed`);
    }
  }
  for (const field of dependencyFields) {
    const was = before[field] ?? {};
    const now = after[field] ?? {};
    if (!isPlainObject(was) || !isPlainObject(now)) {
      critical.push(`package.json "${field}" is not an object`);
      dependencyChanged = true;
      continue;
    }
    for (const name of new Set([...Object.keys(was), ...Object.keys(now)])) {
      const hadIt = Object.hasOwn(was, name);
      const hasIt = Object.hasOwn(now, name);
      if (hadIt && hasIt && was[name] === now[name]) continue;
      dependencyChanged = true;
      if (!hadIt) {
        critical.push(`new dependency ${name} in "${field}"`);
      } else if (hasIt) {
        const a = breakingKey(was[name]);
        const b = breakingKey(now[name]);
        if (a === null || b === null || a !== b) {
          critical.push(`major change of ${name} in "${field}"`);
        }
      }
    }
  }
  return { critical, dependencyChanged };
}

function isUnder(path, prefix) {
  return path.toLowerCase().startsWith(prefix);
}

function baseName(path) {
  return path.slice(path.lastIndexOf('/') + 1).toLowerCase();
}

// Computes the lane of a diff.
//   files          [{path, added, deleted, binary}] from parseNumstat
//   lanes          the parsed .lab/lanes.json
//   project        {extraRiskGlobs?, ignoreForSize?} from .lab/project.json
//   packageJsons   [{path, before, after}] texts of every changed package.json
//   importedPaths  files a CLAUDE.md or AGENTS.md imports with @path
//   pitfallPaths   files cited by a pitfall in docs/lab/pitfalls.md
// Returns {lane, reasons, riskPaths, counted: {files, lines}, dependencyChange}.
// When in doubt it picks the higher lane: over-matching costs a review, under-matching
// misses one.
export function computeLane({
  files,
  lanes,
  project = {},
  packageJsons = [],
  importedPaths = [],
  pitfallPaths = [],
}) {
  const changed = files.map((file) => ({ ...file, path: normalizePath(file.path) }));
  const riskGlobs = [
    ...lanes.riskGlobs,
    ...lanes.buildConfigGlobs,
    ...(project.extraRiskGlobs ?? []),
  ];
  const ignoreForSize = [...lanes.ignoreForSize, ...(project.ignoreForSize ?? [])];
  const lower = (paths) => new Set(paths.map((p) => normalizePath(p).toLowerCase()));
  const imported = lower(importedPaths);
  const pitfalls = lower(pitfallPaths);
  const packageJsonByPath = new Map(
    packageJsons.map((entry) => [normalizePath(entry.path).toLowerCase(), entry]),
  );

  const lines = changed
    .filter((file) => !firstFileMatch(ignoreForSize, file.path))
    .reduce((sum, file) => sum + file.added + file.deleted, 0);
  const counted = { files: changed.length, lines };

  const criticalReasons = [];
  const floorReasons = [];
  const riskPaths = [];
  let dependencyChange = false;

  for (const file of changed) {
    const key = file.path.toLowerCase();
    const glob = firstPathMatch(riskGlobs, file.path);
    if (glob) {
      criticalReasons.push(`${file.path} matches risk path ${glob}`);
      riskPaths.push(file.path);
    } else if (imported.has(key)) {
      criticalReasons.push(`${file.path} is imported by a CLAUDE.md or AGENTS.md`);
      riskPaths.push(file.path);
    }
    if (baseName(file.path) === 'package.json') {
      const entry = packageJsonByPath.get(key);
      if (!entry) {
        criticalReasons.push(`${file.path} changed and its contents were not compared`);
        dependencyChange = true;
      } else {
        const result = analyzePackageJson(entry.before, entry.after, lanes.dependencyFields);
        criticalReasons.push(...result.critical.map((reason) => `${file.path}: ${reason}`));
        if (result.dependencyChanged) {
          dependencyChange = true;
          floorReasons.push(`${file.path} changes a dependency field`);
        }
      }
    }
    if (LOCKFILES.has(baseName(file.path))) {
      dependencyChange = true;
      floorReasons.push(`${file.path} is a lockfile`);
    }
    if (file.binary && !firstFileMatch(lanes.docsGlobs, file.path)) {
      floorReasons.push(`${file.path} is binary`);
    }
  }
  if (counted.lines > lanes.criticalOver.lines) {
    criticalReasons.push(`${counted.lines} counted lines, over ${lanes.criticalOver.lines}`);
  }
  if (counted.files > lanes.criticalOver.files) {
    criticalReasons.push(`${counted.files} files, over ${lanes.criticalOver.files}`);
  }

  const result = (lane, reasons) => ({ lane, reasons, riskPaths, counted, dependencyChange });
  if (criticalReasons.length > 0) return result('critical', criticalReasons);
  if (changed.length === 0) return result('standard', ['empty diff: nothing to classify']);

  const notebook = changed.filter((file) => isUnder(file.path, NOTEBOOK_PREFIX));
  const notDocs = changed.filter((file) => !firstFileMatch(lanes.docsGlobs, file.path));
  if (notDocs.length === 0 && notebook.length === 0) {
    return result('docs', ['only Markdown and raster images, none under docs/lab/']);
  }
  if (floorReasons.length > 0) return result('standard', floorReasons);

  const cited = changed.filter((file) => pitfalls.has(file.path.toLowerCase()));
  if (
    counted.files <= lanes.quickMax.files &&
    counted.lines <= lanes.quickMax.lines &&
    notebook.length === 0 &&
    cited.length === 0
  ) {
    return result('quick', [
      `${counted.files} files and ${counted.lines} counted lines, no risk path`,
    ]);
  }
  const reasons = [];
  if (notebook.length > 0) reasons.push(`${notebook[0].path} is in the notebook`);
  if (cited.length > 0) reasons.push(`${cited[0].path} is cited by a pitfall`);
  if (counted.files > lanes.quickMax.files) {
    reasons.push(`${counted.files} files, over the quick limit of ${lanes.quickMax.files}`);
  }
  if (counted.lines > lanes.quickMax.lines) {
    reasons.push(`${counted.lines} counted lines, over the quick limit of ${lanes.quickMax.lines}`);
  }
  return result('standard', reasons);
}
