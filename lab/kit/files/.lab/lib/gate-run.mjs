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
import { diffText, git, laneInputs, listFiles, showFile, treeOf } from './git.mjs';
import { computeLane, labelLane, maxLane } from './lanes.mjs';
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
export function checkKitReceipt({ receipt, source, lockVersion, changed }) {
  if (!source?.merged) return { ok: false, reason: 'the kit commit is not merged on homebase main' };
  const { release } = source;
  if (release.kitVersion !== receipt.kitVersion) {
    return { ok: false, reason: `the receipt says kit ${receipt.kitVersion}, the release at that commit is ${release.kitVersion}` };
  }
  if (lockVersion !== null && compareVersions(release.kitVersion, lockVersion) < 0) {
    return { ok: false, reason: `kit ${release.kitVersion} is older than the installed ${lockVersion}` };
  }
  // Files the installer merges into or seeds, plus what npm rewrites.
  const projectOwned = new Set([...Object.keys(release.merged), ...release.seeded, '.lab/lock.json']);
  for (const file of changed) {
    const base = file.path.slice(file.path.lastIndexOf('/') + 1);
    if (Object.hasOwn(release.files, file.path)) {
      if (file.content === null) return { ok: false, reason: `${file.path} is a kit file and was deleted` };
      if (digestText(file.content) !== release.files[file.path]) {
        return { ok: false, reason: `${file.path} differs from the release` };
      }
    } else if (!projectOwned.has(file.path) && base !== 'package.json' && base !== 'package-lock.json') {
      return { ok: false, reason: `${file.path} is not part of the kit release` };
    }
  }
  return { ok: true };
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

  const workflows = listFiles(root, head).filter((path) => WORKFLOW.test(path));
  const actionsPinned = workflows.every((path) => unpinnedActions(showFile(root, head, path) ?? '').length === 0);
  const kitFiles = lock === null ? [] : Object.keys(lock.files);
  const value = receipt.status === 'ok' ? receipt.value : null;

  let kitReceipt;
  if (value !== null && value.kind !== 'change') {
    try {
      kitReceipt = checkKitReceipt({
        receipt: value,
        source: kitRelease(value.kitCommit),
        lockVersion: lock?.kitVersion ?? null,
        changed: changedPaths.map((path) => ({ path, content: showFile(root, head, path) })),
      });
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
    diffGuard: (decided) => judge(items, ciLane, decided),
    // The receipt's own scope figures; the gate shows them, it does not rely on them.
    scope: value?.kind === 'change' ? value.scope : { unpredicted: [], growth: 0 },
    riskPaths: computed.riskPaths,
    changedPaths,
    kit: changedPaths.some((path) => kitFiles.includes(path)) && value?.kind === 'change' ? 'modified' : 'match',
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
