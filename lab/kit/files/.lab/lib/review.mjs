// Review briefs and report capture (PROTOCOL.md section 9).
//
// A brief opens with `INPUT <sha256 of its body>`. The reviewer cannot hash (it has no
// Bash), so it echoes that line at the end of its report, followed by one JSON object.
// The capture checks tie the report to the exact brief it was given and to the tree the
// brief was written for, so a report cannot be moved to other code or another brief.

import { createHash } from 'node:crypto';

import { validate } from './schema.mjs';

const INPUT_LINE = /^INPUT ([0-9a-f]{64})$/;
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// The last tree that reviewers read, {tree, seats, found}: how many seats reported on it, and
// whether one of them found something. Seats that read an earlier tree do not add up with them.
//   reviews  from the state or the receipt, in the order they came in
export function lastReview(reviews) {
  const done = reviews.filter((review) => review.verdict !== 'INCOMPLETE');
  const tree = done.at(-1)?.reviewedTree;
  const last = done.filter((review) => review.reviewedTree === tree);
  return { tree, seats: last.length, found: last.some((review) => review.verdict === 'FINDINGS') };
}

// The brief text for a body: the INPUT line, then the body.
export function sealBrief(body) {
  const text = String(body).replace(/\r\n/g, '\n');
  return `INPUT ${sha256(text)}\n${text}`;
}

// Reads a brief: {inputSha, body, headTree}, or throws when its INPUT line does not match
// its body (the brief was edited after `lab review-brief` wrote it) or it names no tree.
export function readBrief(briefText) {
  const text = String(briefText).replace(/\r\n/g, '\n');
  const newline = text.indexOf('\n');
  const m = INPUT_LINE.exec(newline < 0 ? text : text.slice(0, newline));
  const body = newline < 0 ? '' : text.slice(newline + 1);
  if (!m || m[1] !== sha256(body)) throw new Error('the brief does not match its INPUT line');
  const tree = /^Head tree: ([0-9a-f]{40})$/m.exec(body);
  if (!tree) throw new Error('the brief names no head tree');
  return { inputSha: m[1], body, headTree: tree[1] };
}

// Splits a reviewer's report into its INPUT hash and its JSON object.
// Returns {inputSha, report} or {error}.
export function parseReport(message) {
  if (typeof message !== 'string') return { error: 'the report is not text' };
  const lines = message.replace(/\r\n/g, '\n').split('\n');
  let at = -1;
  lines.forEach((line, i) => {
    if (INPUT_LINE.test(line.trim())) at = i;
  });
  if (at < 0) return { error: 'the report has no `INPUT <sha256>` line: end with the brief\'s first line, then the JSON object' };
  const inputSha = INPUT_LINE.exec(lines[at].trim())[1];
  const rest = lines.slice(at + 1).join('\n');
  const open = rest.indexOf('{');
  const close = rest.lastIndexOf('}');
  if (open < 0 || close < open) return { error: 'no JSON object follows the INPUT line' };
  // Only a code fence may surround the object.
  if (rest.slice(0, open).replace(/```(json)?/g, '').trim() !== '' || rest.slice(close + 1).replace(/```/g, '').trim() !== '') {
    return { error: 'only one JSON object may follow the INPUT line' };
  }
  let report;
  try {
    report = JSON.parse(rest.slice(open, close + 1));
  } catch (error) {
    return { error: `the JSON after the INPUT line does not parse: ${error.message}` };
  }
  return { inputSha, report };
}

// The capture checks of section 9.
//   message      the reviewer's report
//   briefs       the review briefs of the current branch: [{round, seat, text}]
//   headTree     the tree of HEAD now
//   clean        true when `git status` shows no change
//   schema       the review-report schema
// Returns {ok: true, round, seat, inputSha, headTree, report} or {ok: false, reason}.
export function checkCapture({ message, briefs, headTree, clean, schema }) {
  const parsed = parseReport(message);
  if (parsed.error) return { ok: false, reason: parsed.error };
  let match = null;
  for (const brief of briefs) {
    let read;
    try {
      read = readBrief(brief.text);
    } catch {
      continue; // an edited brief vouches for nothing
    }
    if (read.inputSha === parsed.inputSha) match = { ...brief, ...read };
  }
  if (match === null) {
    return { ok: false, reason: 'the INPUT hash matches no review brief of this branch: copy the first line of your brief exactly' };
  }
  if (match.headTree !== headTree || !clean) {
    return { ok: false, reason: 'the code changed after the brief was written, so this review is of other code' };
  }
  const errors = validate(schema, parsed.report);
  if (errors.length > 0) {
    const shown = errors.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join('; ');
    return { ok: false, reason: `the JSON does not fit the report schema (${shown})` };
  }
  const { verdict, findings } = parsed.report;
  if ((verdict === 'FINDINGS') !== (findings.length > 0)) {
    return { ok: false, reason: 'the verdict must be FINDINGS exactly when findings are listed, and NO_FINDINGS otherwise' };
  }
  for (const finding of findings) {
    if (finding.line_end < finding.line_start) return { ok: false, reason: `${finding.file}: line_end is before line_start` };
    if (finding.severity !== 'P2' && finding.repro.kind === 'none') {
      return { ok: false, reason: `${finding.file}: a P0 or P1 needs a repro` };
    }
  }
  return { ok: true, round: match.round, seat: match.seat, inputSha: match.inputSha, headTree, report: parsed.report };
}

// The review file and its findings in the shape of the finding schema.
export function toReviewFile(capture, reviewer) {
  const findings = capture.report.findings.map((finding, i) => ({
    id: `R${capture.round}-${capture.seat}-${i + 1}`,
    round: capture.round,
    seat: capture.seat,
    reviewer,
    input_sha256: capture.inputSha,
    reviewed_tree: capture.headTree,
    ...finding,
    status: 'unverified',
  }));
  return {
    input_sha256: capture.inputSha,
    reviewed_tree: capture.headTree,
    verdict: capture.report.verdict,
    findings,
  };
}
