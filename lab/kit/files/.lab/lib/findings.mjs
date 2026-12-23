// `lab findings` (PROTOCOL.md section 9, "Lifecycle"). The lead may reply to a finding,
// never close one by argument:
//   confirmed  its repro fails an assertion on the reviewed tree
//   fixed      the same repro, hash unchanged, passes on a later tree
//   refuted    the finding's own repro passes on the reviewed tree, or Connor says so
//   deferred, accepted  Connor only
// "Exit code is not evidence": a crash, a timeout or a compile error is INCONCLUSIVE,
// which neither confirms nor closes.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { parseReply } from './replies.mjs';
import { assertValid } from './schema.mjs';
import { branchDir, loadSchema } from './state.mjs';

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const CLOSED = new Set(['fixed', 'refuted', 'deferred', 'accepted']);
const SAFE_ARG = "[A-Za-z0-9_./@:=+-]+";
const NAME_ARG = `(?:"[^"\`$\\\\]*"|'[^'\`$\\\\]*'|${SAFE_ARG})`;
// The repro commands a finding may use (section 9, "Repro forms").
const REPRO_FORMS = [
  new RegExp(`^npx vitest run ${SAFE_ARG}(?: -t ${NAME_ARG})?$`),
  new RegExp(`^npx playwright test ${SAFE_ARG}(?: -g ${NAME_ARG})?$`),
  /^npx tsc -b$/,
];

export const isAllowedRepro = (command) => typeof command === 'string' && REPRO_FORMS.some((form) => form.test(command.trim()));

// Every finding of the branch's review files: [{finding, file}], in id order.
export function loadFindings(root, branch) {
  const dir = branchDir(root, branch);
  if (!existsSync(dir)) return [];
  const found = [];
  for (const name of readdirSync(dir).sort()) {
    if (!/^review-\d+-\d+\.json$/.test(name)) continue;
    const file = join(dir, name);
    const review = assertValid(loadSchema('review'), JSON.parse(readFileSync(file, 'utf8')), name);
    for (const finding of review.findings) found.push({ finding, file });
  }
  return found;
}

// Writes one finding back into its review file.
function saveFinding(entry) {
  const review = JSON.parse(readFileSync(entry.file, 'utf8'));
  review.findings = review.findings.map((f) => (f.id === entry.finding.id ? entry.finding : f));
  assertValid(loadSchema('review'), review, 'the review file');
  mkdirSync(dirname(entry.file), { recursive: true });
  writeFileSync(`${entry.file}.tmp`, `${JSON.stringify(review, null, 2)}\n`);
  renameSync(`${entry.file}.tmp`, entry.file);
}

function find(root, branch, id) {
  const entry = loadFindings(root, branch).find((e) => e.finding.id === id);
  if (!entry) throw new Error(`there is no finding ${id}`);
  return entry;
}

// The test file of a repro the lead wrote in lab-repro/, or null.
const leadFile = (command) => /^npx vitest run (lab-repro\/\S+)/.exec(command)?.[1] ?? null;

// The repro of a finding as a runnable thing: {command, sha256, testFile?, testBody?}.
// A reviewer's test body is written to lab-repro/<id>.test.ts and run from there.
//   root  the repository folder: git does not hold lab-repro/, so the hash of a test the
//         lead wrote there covers its text, and a test changed since is noticed
export function reproOf(finding, override, root) {
  if (override !== undefined) {
    if (!isAllowedRepro(override)) throw new Error('a repro must be `npx vitest run <file> [-t <name>]`, `npx playwright test <file> [-g <name>]` or `npx tsc -b`');
    const command = override.trim();
    const file = root === undefined ? null : leadFile(command);
    if (file !== null && !existsSync(join(root, file))) throw new Error(`there is no ${file}: write the test first`);
    return { command, sha256: sha256(file === null ? command : `${command}\n${readFileSync(join(root, file), 'utf8')}`), own: false };
  }
  const { repro } = finding;
  if (repro.kind === 'command') {
    if (!isAllowedRepro(repro.command)) throw new Error(`the finding's repro command is not in an allowed form: write your own with --repro`);
    return { command: repro.command.trim(), sha256: sha256(repro.command.trim()), own: true };
  }
  if (repro.kind === 'test' && typeof repro.test_body === 'string') {
    const testFile = `lab-repro/${finding.id}.test.ts`;
    return { command: `npx vitest run --config lab-repro/vitest.config.ts ${testFile}`, sha256: sha256(repro.test_body), own: true, testFile, testBody: repro.test_body };
  }
  throw new Error('the finding has no repro: write one with --repro');
}

const disposition = (by, how, extra = {}) => ({ by, how, at: new Date().toISOString(), ...extra });

// findings confirm <id>: runs the repro on the reviewed tree.
//   run(repro) -> {exit, assertion}: runs the command and reads the runner's report;
//                `assertion` is true when the failure is a failed assertion
// Returns the new status.
export function confirmFinding({ root, branch, id, override, headTree, run }) {
  const entry = find(root, branch, id);
  const { finding } = entry;
  if (CLOSED.has(finding.status)) throw new Error(`${id} is already ${finding.status}`);
  if (finding.reviewed_tree !== headTree) throw new Error(`${id} was found on another tree: confirm it before changing the code, or let round 2 re-check it`);
  const repro = reproOf(finding, override, root);
  const result = run(repro);
  // A Vitest repro the builder wrote confirms only when it also ran a cited line: an
  // assertion can fail about something the finding never claimed. A miss is INCONCLUSIVE.
  const missed = !repro.own && /^npx vitest run\b/.test(repro.command) && result.covers !== true;
  if (result.exit !== 0 && result.assertion && !missed) finding.status = 'confirmed';
  // Only the finding's own repro, run as written, can refute it by passing.
  else if (result.exit === 0 && repro.own) finding.status = 'refuted';
  else finding.status = 'inconclusive';
  finding.repro = { ...finding.repro, sha256: repro.sha256, ...(override !== undefined ? { kind: 'command', command: repro.command, lead: true } : {}) };
  finding.disposition = disposition('script', repro.command, { exit: result.exit, tree: headTree });
  saveFinding(entry);
  return finding.status;
}

// findings check <id>: the same repro, hash unchanged, must pass on a later tree.
export function checkFinding({ root, branch, id, headTree, run }) {
  const entry = find(root, branch, id);
  const { finding } = entry;
  if (finding.status !== 'confirmed') throw new Error(`${id} is ${finding.status}: only a confirmed finding can be checked as fixed`);
  if (finding.reviewed_tree === headTree) throw new Error(`${id}: nothing has changed since it was confirmed`);
  const override = finding.repro.kind === 'command' ? finding.repro.command : undefined;
  const repro = reproOf(finding, override, root);
  if (repro.sha256 !== finding.repro.sha256) throw new Error(`${id}: the repro changed since it confirmed the finding`);
  const result = run(repro);
  if (result.exit === 0) {
    finding.status = 'fixed';
    finding.disposition = disposition('script', repro.command, { exit: 0, tree: headTree });
    saveFinding(entry);
  }
  return finding.status;
}

// Applies Connor's recorded replies: `refute <id> <reason>`, `accept <id> <reason>` and
// `defer <id> <issue>`. Returns the ids that changed.
export function applyDecisions(root, branch, approvals) {
  const changed = [];
  const entries = loadFindings(root, branch);
  for (const approval of approvals) {
    const reply = parseReply(approval.value);
    if (!reply || reply.kind !== approval.kind || !['refute', 'accept', 'defer'].includes(reply.kind)) continue;
    const entry = entries.find((e) => e.finding.id === reply.id);
    if (!entry || entry.finding.disposition?.by === 'connor') continue;
    entry.finding.status = { refute: 'refuted', accept: 'accepted', defer: 'deferred' }[reply.kind];
    entry.finding.disposition = { by: 'connor', how: approval.value, at: approval.at, ...(reply.kind === 'defer' ? { ref: reply.issue } : {}) };
    saveFinding(entry);
    changed.push(reply.id);
  }
  return changed;
}

// What still stands between the change and its receipt. A P2 never blocks.
//   toConfirm  P0s and P1s nobody has tried to reproduce yet: the lead runs their repro
//   toRetry    their own repro gave no answer: the lead writes one of its own
//   toFix      confirmed findings: the lead fixes them and the same repro must pass
//   forConnor  the lead's repro gave no answer either: only Connor can settle them
export function standing(findings) {
  const toConfirm = [];
  const toRetry = [];
  const toFix = [];
  const forConnor = [];
  for (const finding of findings) {
    if (CLOSED.has(finding.status) || finding.severity === 'P2') continue;
    if (finding.status === 'unverified') toConfirm.push(finding);
    else if (finding.status === 'confirmed') toFix.push(finding);
    else if (finding.repro.lead !== true) toRetry.push(finding);
    else forConnor.push(finding);
  }
  return { toConfirm, toRetry, toFix, forConnor };
}

// The counts a receipt carries.
export function countFindings(findings) {
  const counts = { open: 0, confirmed: 0, fixed: 0, refuted: 0, inconclusive: 0, deferred: 0, accepted: 0, ids: findings.map((f) => f.id) };
  for (const finding of findings) {
    if (finding.status === 'unverified') counts.open += finding.severity === 'P2' ? 0 : 1;
    else counts[finding.status] += 1;
  }
  return counts;
}

export function describe(finding) {
  return `${finding.id} ${finding.severity} ${finding.status}: ${finding.file}:${finding.line_start} ${finding.claim.slice(0, 90)}`;
}
