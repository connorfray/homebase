// Gathers the facts for the gate's verdict and posts the result (PROTOCOL.md sections 2,
// 4, 6 and 12). It runs from main's checkout, in a `pull_request_target` job. The PR's
// commit is fetched and read through git only (diff, show, log): nothing in it is run.
//
// GitHub is reached through an `api` object the caller supplies, so kit-test can stand in
// for it:
//   api.getPr(number)            {headSha, title, body, authorLogin, authorType}
//   api.labelsEver(number)       every label ever added to the PR, from its timeline
//   api.comments(number)         [{id, body, authorLogin, authorAssociation}]
//   api.upsertGateComment(number, existingId | null, body)
//   api.kitRelease(kitCommit)    {merged, release} from homebase, for a kit receipt

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { parseDiff } from './diff.mjs';
import { findItems, judge } from './diffguard.mjs';
import { gateCommentText, judgeGate } from './gate.mjs';
import { diffText, git, laneInputs, showFile, treeOf } from './git.mjs';
import { computeLane, labelLane, maxLane } from './lanes.mjs';
import { MERGE_TARGETS, parseJson } from './merge.mjs';
import { digestText, MARKERS, readRecord, renderRecord } from './receipt.mjs';
import { assertValid } from './schema.mjs';

const BOTS = new Set(['dependabot[bot]', 'renovate[bot]']);
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const GATE_BOT = 'github-actions[bot]';

// The `uses:` lines of a workflow that are not pinned: an action must name a full commit
// SHA, a container image a sha256 digest. A local action (./path) is part of the repo.
export function unpinnedActions(text) {
  const found = [];
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const m = /^\s*(?:-\s+)?uses:\s*["']?([^"'#\s]+)/.exec(line);
    if (!m) continue;
    const ref = m[1];
    const pinned =
      ref.startsWith('./') ||
      /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(ref) ||
      /^docker:\/\/\S+@sha256:[0-9a-f]{64}$/.test(ref);
    if (!pinned) found.push(ref);
  }
  return found;
}

function compareVersions(a, b) {
  const parts = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  }
  return 0;
}

// The kit-receipt check of section 12.
//   receipt      the kit receipt {kind, kitVersion, kitCommit, files}
//   source       api.kitRelease(kitCommit): {merged, release}
//   lockVersion  the kit version in main's lock, or null before the first install
//   changed      [{path, content}] for every changed file; content is null when deleted
// Returns {ok} or {ok: false, reason}.
//   baseContent  (path) => the file's text on main, or null when main has no such file
export function checkKitReceipt({ receipt, source, lockVersion, changed, baseContent = () => null }) {
  if (!source?.merged) return { ok: false, reason: 'the kit commit is not merged on homebase main' };
  const { release } = source;
  if (release.kitVersion !== receipt.kitVersion) {
    return { ok: false, reason: `the receipt says kit ${receipt.kitVersion}, the release at that commit is ${release.kitVersion}` };
  }
  if (lockVersion !== null && compareVersions(release.kitVersion, lockVersion) < 0) {
    return { ok: false, reason: `kit ${release.kitVersion} is older than the installed ${lockVersion}` };
  }
  const sameText = (a, b) => String(a).replace(/\r\n/g, '\n') === String(b).replace(/\r\n/g, '\n');
  for (const file of changed) {
    const { path, content } = file;
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (Object.hasOwn(release.files, path)) {
      if (content === null) return { ok: false, reason: `${path} is a kit file and was deleted` };
      if (digestText(content) !== release.files[path]) return { ok: false, reason: `${path} differs from the release` };
    } else if (Object.hasOwn(release.merged, path)) {
      // A merged file is recomputed: main's copy with the release's part merged in.
      const lab = source.mergeSources?.[path];
      const target = MERGE_TARGETS[path];
      if (typeof lab !== 'string' || !target) return { ok: false, reason: `${path} could not be recomputed: the release's merge source for it was not read` };
      if (content === null) return { ok: false, reason: `${path} is merged by the kit and was deleted` };
      let expected;
      try {
        expected = target.merge(baseContent(path), lab);
      } catch (error) {
        return { ok: false, reason: `${path} could not be recomputed (${error.message.split('\n')[0]})` };
      }
      if (!sameText(content, expected)) return { ok: false, reason: `${path} is not what merging the release into main's copy gives` };
    } else if (release.seeded.includes(path)) {
      // A seeded file is written once and is the project's from then on.
      if (baseContent(path) !== null) return { ok: false, reason: `${path} is the project's own file: a kit PR does not change it` };
    } else if (path === '.lab/lock.json') {
      const problem = lockProblem(content, receipt, release);
      if (problem) return { ok: false, reason: `.lab/lock.json ${problem}` };
    } else if (name === 'package.json') {
      const problem = packageJsonProblem(baseContent(path), content, release);
      if (problem) return { ok: false, reason: `${path}: ${problem}` };
    } else if (name !== 'package-lock.json') {
      // A lockfile cannot be recomputed; the Dependencies check reads it.
      return { ok: false, reason: `${path} is not part of the kit release` };
    }
  }
  return { ok: true };
}

// The lock a kit PR writes must name the release the receipt names.
function lockProblem(content, receipt, release) {
  if (content === null) return 'was deleted';
  let lock;
  try {
    lock = JSON.parse(content);
  } catch {
    return 'is not JSON';
  }
  if (lock.kitVersion !== release.kitVersion) return `says kit ${lock.kitVersion}, not ${release.kitVersion}`;
  if (lock.kitCommit !== receipt.kitCommit) return 'names another kit commit than the receipt';
  if (JSON.stringify(Object.entries(lock.files ?? {}).sort()) !== JSON.stringify(Object.entries(release.files).sort())) return "lists other files than the release's";
  return null;
}

// In package.json a kit PR may set only `scripts.lab` and the release's pinned
// devDependencies, plus the coverage package at the project's own Vitest version.
function packageJsonProblem(before, after, release) {
  if (before === null) return 'a kit PR does not add a package.json';
  if (after === null) return 'a kit PR does not delete a package.json';
  let was;
  let now;
  try {
    [was, now] = [parseJson(before), parseJson(after)];
  } catch {
    return 'is not JSON';
  }
  if (now.scripts?.lab !== undefined && now.scripts.lab !== 'node .lab/bin/lab.mjs') return '`scripts.lab` is not the kit script';
  for (const [dep, version] of Object.entries(release.devDependencies)) {
    if (now.devDependencies?.[dep] !== undefined && now.devDependencies[dep] !== version && now.devDependencies[dep] !== was.devDependencies?.[dep]) return `${dep} is not the release's pinned ${version}`;
  }
  const coverage = now.devDependencies?.['@vitest/coverage-istanbul'];
  if (coverage !== undefined && coverage !== was.devDependencies?.['@vitest/coverage-istanbul'] && coverage !== (now.devDependencies?.vitest ?? now.dependencies?.vitest)) return '@vitest/coverage-istanbul is not at the project\'s Vitest version';
  // With the kit's own keys taken out, nothing else may differ.
  const strip = (pkg) => {
    const copy = JSON.parse(JSON.stringify(pkg));
    if (copy.scripts) delete copy.scripts.lab;
    for (const dep of [...Object.keys(release.devDependencies), '@vitest/coverage-istanbul']) if (copy.devDependencies) delete copy.devDependencies[dep];
    for (const key of ['scripts', 'devDependencies']) if (copy[key] && Object.keys(copy[key]).length === 0) delete copy[key];
    return JSON.stringify(copy);
  };
  return strip(was) === strip(now) ? null : 'changes more than `scripts.lab` and the release\'s pinned packages';
}

// Everything judgeGate() needs, read from git and from the PR as data.
//   base    main's commit (the checkout); head: the PR's commit, already fetched
//   config  {lanes, project, lock} from main's working tree; lock may be null
export function gatherFacts({ root, base, head, pr, labelsEver, comments, config, schemas, kitRelease }) {
  const { lanes, project, lock } = config;
  const inputs = laneInputs(root, base, head);
  const computed = computeLane({ ...inputs, lanes, project });
  const ciLane = maxLane(computed.lane, labelLane(labelsEver));
  const changedPaths = inputs.files.map((file) => file.path);

  const messages = [pr.title, ...git(['log', '--format=%B%x00', `${base}..${head}`], { cwd: root }).split('\0')]
    .map((message) => message.trim())
    .filter(Boolean);
  const items = findItems({ files: parseDiff(diffText(root, base, head)), messages, lanes });

  const receipt = readRecord('receipt', pr.body, schemas.receipt);
  // The sticky review record is posted with Connor's login, so only the owner's count.
  const reviewText = comments
    .filter((c) => c.authorAssociation === 'OWNER' && c.body.includes(`<!-- ${MARKERS.review} `))
    .map((c) => c.body)
    .join('\n');
  const reviewRecord = readRecord('review', reviewText, schemas['review-record']);

  // Only the workflows this PR changes. An action that was unpinned before it is not this
  // PR's doing: `lab doctor` reports those, at install time and after.
  const workflows = changedPaths.filter((path) => WORKFLOW.test(path));
  const actionsPinned = workflows.every((path) => unpinnedActions(showFile(root, head, path) ?? '').length === 0);
  const kitFiles = lock === null ? [] : Object.keys(lock.files);
  const value = receipt.status === 'ok' ? receipt.value : null;

  const baseContent = (path) => showFile(root, base, path);
  let kitReceipt;
  // The items that count. Once the kit receipt holds, those in the kit's own files do not:
  // each of these files is then the release's, whatever its lines look like. The release
  // has no digest for a file that it only seeds, and without main's lock it may be an
  // older one: those are held as in any PR.
  let counted = items;
  if (value !== null && value.kind !== 'change') {
    try {
      const source = kitRelease(value.kitCommit);
      kitReceipt = checkKitReceipt({
        receipt: value,
        source,
        lockVersion: lock?.kitVersion ?? null,
        changed: changedPaths.map((path) => ({ path, content: showFile(root, head, path) })),
        baseContent,
      });
      if (kitReceipt.ok && lock !== null) {
        counted = items.filter(({ file }) => file === undefined || !Object.hasOwn(source.release.files, file));
      }
    } catch (error) {
      kitReceipt = { ok: false, reason: `the release could not be read (${error.message})` };
    }
  }
  return {
    mode: project.gateMode,
    reviews: project.reviews,
    prHead: head,
    headTree: treeOf(root, head),
    ciLane,
    botAuthor: pr.authorType === 'Bot' && BOTS.has(pr.authorLogin),
    receipt,
    reviewRecord,
    diffGuard: (decided) => judge(counted, ciLane, decided),
    // The receipt's own scope figures; the gate shows them, it does not rely on them.
    scope: value?.kind === 'change' ? value.scope : { unpredicted: [], growth: 0 },
    riskPaths: computed.riskPaths,
    changedPaths,
    // Only a kit PR, judged by its kit receipt, may change kit files.
    kit: changedPaths.some((path) => kitFiles.includes(path)) && (value === null || value.kind === 'change') ? 'modified' : 'match',
    kitReceipt,
    workflowsChanged: changedPaths.some((path) => path.toLowerCase().startsWith('.github/workflows/')),
    actionsPinned,
  };
}

// Runs the gate for one PR: gathers, judges, posts the sticky comment and writes the
// verdict file. Returns {exitCode, posted, result}.
export function runGate({ root, base, number, eventHeadSha, api, config, schemas, verdictPath }) {
  const pr = api.getPr(number);
  const facts = gatherFacts({
    root,
    base,
    head: eventHeadSha,
    pr,
    labelsEver: api.labelsEver(number),
    comments: api.comments(number),
    config,
    schemas,
    kitRelease: (commit) => api.kitRelease(commit),
  });
  const result = judgeGate(facts);
  assertValid(schemas['gate-comment'], result.comment, 'the gate comment');
  const verdictFile = { ...result.comment };
  if (facts.receipt.status === 'ok') verdictFile.receipt = facts.receipt.value;
  assertValid(schemas['verdict-file'], verdictFile, 'the verdict file');
  if (verdictPath) {
    mkdirSync(dirname(verdictPath), { recursive: true });
    writeFileSync(verdictPath, `${JSON.stringify(verdictFile, null, 2)}\n`);
  }
  // An older run must not overwrite a newer verdict: read the PR head again before posting.
  if (api.getPr(number).headSha !== eventHeadSha) {
    return { exitCode: 0, posted: false, result };
  }
  const body = `${gateCommentText(result)}\n\n${renderRecord('gate', result.comment)}`;
  const mine = api.comments(number).find((c) => c.authorLogin === GATE_BOT && c.body.includes(`<!-- ${MARKERS.gate} `));
  api.upsertGateComment(number, mine?.id ?? null, body);
  return { exitCode: result.exitCode, posted: true, result };
}
