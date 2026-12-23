// The handback and subagent-stop hooks, end to end.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { agentTranscript, meterTranscript, reviewPath } from '../files/.lab/lib/capture.mjs';
import { whyUnreliable } from '../files/.lab/lib/meter.mjs';
import { sealBrief } from '../files/.lab/lib/review.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { loadSchema, readCanaries, readState, updateState, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const prices = JSON.parse(readFileSync(new URL('../files/.lab/prices.json', import.meta.url), 'utf8'));
const NO_FINDINGS = { verdict: 'NO_FINDINGS', findings: [] };
const FINDINGS = {
  verdict: 'FINDINGS',
  findings: [{
    severity: 'P1', category: 'correctness', file: 'src/cart.ts', line_start: 1, line_end: 1,
    claim: 'Total is always zero.', evidence: 'line 1 returns 0',
    repro: { kind: 'test', test_body: 'expect(total()).toBe(6)' }, confidence: 0.9,
  }],
};
const reportOf = (brief, report) => `Done.\n\n${brief.split('\n')[0]}\n${JSON.stringify(report)}\n`;
const usageLine = (id, input, output) =>
  `${JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } } } })}\n`;

// A repository with a change under review: two sealed briefs for the head tree.
function reviewRepo(t, { state = true } = {}) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\ntranscripts/\n');
  repo.commit('add the kit');
  const base = repo.git('rev-parse', 'HEAD');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/cart.ts', 'export const total = () => 0;\n');
  repo.commit('add the cart');
  const tree = repo.git('rev-parse', 'HEAD^{tree}');
  if (state) {
    writeState(repo.root, 'lab/x', {
      base,
      phase: 'review',
      lane: { predicted: 'critical', computed: 'critical', labeled: null, raised: null, effective: 'critical', reasons: [] },
      task: { text: 'add a cart', promptSha256: 'b'.repeat(64) },
      approvals: [], decisions: [], checks: [], acceptance: [], reviews: [],
      meter: { reliable: false, contextPeak: 0, transcripts: {} },
      budget: { ceilingUsd: 22, prSpendUsd: 1, raisesUsd: [] },
      canaries: {}, outsideText: [],
    });
  }
  const briefs = [1, 2].map((seat) => sealBrief(`# Review brief, seat ${seat}\nHead tree: ${tree}\n`));
  briefs.forEach((brief, i) => repo.write(`.lab/work/lab/x/review-brief-1-${i + 1}.md`, brief));
  return { repo, tree, briefs };
}

function hook(repo, name, input) {
  const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'hooks', `${name}.mjs`)], {
    cwd: repo.root,
    env: repo.env,
    input: typeof input === 'string' ? input : JSON.stringify({ session_id: 'session-1', permission_mode: 'auto', cwd: repo.root, ...input }),
    encoding: 'utf8',
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}
const handback = (repo, message, agentType = 'lab-reviewer') =>
  hook(repo, 'handback', { tool_name: 'SubagentHandback', tool_input: { message }, agent_type: agentType });
const stop = (repo, message, extra = {}) =>
  hook(repo, 'subagent-stop', { agent_type: 'lab-reviewer', last_assistant_message: message, ...extra });
const readReview = (repo, seat) => JSON.parse(readFileSync(reviewPath(repo.root, 'lab/x', 1, seat), 'utf8'));

test('handback: an accepted report becomes the review file and a seat in the state', (t) => {
  const { repo, tree, briefs } = reviewRepo(t);
  assert.deepEqual(handback(repo, reportOf(briefs[1], FINDINGS)), { code: 0, out: '', err: '' });
  const review = readReview(repo, 2);
  assert.deepEqual(validate(loadSchema('review'), review), []);
  assert.deepEqual([review.verdict, review.reviewed_tree, review.findings[0].id, review.findings[0].status], ['FINDINGS', tree, 'R1-2-1', 'unverified']);
  assert.deepEqual(review.findings[0].reviewer, { family: 'anthropic', model: 'claude-opus-5-6', effort: 'high', where: 'session' });
  const [seat] = readState(repo.root, 'lab/x').reviews;
  assert.deepEqual(
    [seat.round, seat.seat, seat.model, seat.effort, seat.via, seat.reviewedTree, seat.verdict, seat.briefSha256],
    [1, 2, 'claude-opus-5-6', 'high', 'handback', tree, 'FINDINGS', briefs[1].slice(6, 70)],
  );
  assert.equal(existsSync(reviewPath(repo.root, 'lab/x', 1, 1)), false);
  assert.deepEqual(readCanaries(repo.root).map((c) => c.event), ['PostToolUse']);
});

test('handback: a report that fails the checks, or another agent\'s, writes nothing', (t) => {
  const { repo, briefs } = reviewRepo(t);
  const bad = handback(repo, 'Looks fine.');
  assert.equal(bad.code, 0);
  assert.match(bad.err, /^lab: the review was not captured \(the report has no `INPUT <sha256>` line/);
  assert.equal(handback(repo, reportOf(briefs[0], NO_FINDINGS), 'lab-scout').err, '');
  assert.equal(handback(repo, reportOf(briefs[0], NO_FINDINGS), null).err, '', 'the lead itself');
  assert.equal(hook(repo, 'handback', 'not json').code, 0);
  assert.equal(existsSync(reviewPath(repo.root, 'lab/x', 1, 1)), false);
  assert.deepEqual(readState(repo.root, 'lab/x').reviews, []);
});

test('subagent-stop: outside auto mode the final message is the report', (t) => {
  const { repo, briefs } = reviewRepo(t);
  assert.deepEqual(stop(repo, reportOf(briefs[0], NO_FINDINGS)), { code: 0, out: '', err: '' });
  assert.equal(readReview(repo, 1).verdict, 'NO_FINDINGS');
  assert.deepEqual(readState(repo.root, 'lab/x').reviews.map((r) => [r.seat, r.via, r.verdict]), [[1, 'subagent-stop', 'NO_FINDINGS']]);
});

test('subagent-stop: after a handback, closing text is fine once every seat has its review', (t) => {
  const { repo, briefs } = reviewRepo(t);
  handback(repo, reportOf(briefs[0], NO_FINDINGS));
  handback(repo, reportOf(briefs[1], NO_FINDINGS));
  assert.deepEqual(stop(repo, 'Report delivered.'), { code: 0, out: '', err: '' });
  assert.deepEqual(readState(repo.root, 'lab/x').reviews.map((r) => r.via), ['handback', 'handback']);
});

test('subagent-stop: a failed capture blocks once, then records INCOMPLETE', (t) => {
  const { repo, tree, briefs } = reviewRepo(t);
  handback(repo, reportOf(briefs[0], NO_FINDINGS));
  const first = stop(repo, 'I think it is fine.');
  assert.equal(first.code, 2);
  assert.match(first.err, /^lab: your review was not captured: the report has no `INPUT <sha256>` line.*End your reply with the first line of your brief/);
  assert.equal(readState(repo.root, 'lab/x').reviews.length, 1, 'nothing recorded on the first failure');
  // The second time Claude Code says the hook already blocked: seat 2 is the open one.
  assert.equal(stop(repo, 'Still fine.', { stop_hook_active: true }).code, 0);
  const seats = readState(repo.root, 'lab/x').reviews;
  assert.deepEqual(seats.map((r) => [r.seat, r.verdict, r.reviewedTree]), [[1, 'NO_FINDINGS', tree], [2, 'INCOMPLETE', tree]]);
  assert.equal(existsSync(reviewPath(repo.root, 'lab/x', 1, 2)), false);
  // A good report after the block replaces the INCOMPLETE mark.
  stop(repo, reportOf(briefs[1], FINDINGS), { stop_hook_active: true });
  assert.deepEqual(readState(repo.root, 'lab/x').reviews.map((r) => [r.seat, r.verdict]), [[1, 'NO_FINDINGS'], [2, 'FINDINGS']]);
});

test('subagent-stop: with two seats open, a second failure names neither', (t) => {
  const { repo } = reviewRepo(t);
  assert.equal(stop(repo, 'Nothing to report.').code, 2);
  assert.equal(stop(repo, 'Nothing to report.', { stop_hook_active: true }).code, 0);
  assert.deepEqual(readState(repo.root, 'lab/x').reviews, [], 'the receipt step reports seats without a review');
});

test('subagent-stop: every subagent\'s usage is added to the meter and the PR spend', (t) => {
  const { repo } = reviewRepo(t);
  const transcript = path.join(repo.root, 'transcripts', 'scout.jsonl');
  repo.write('transcripts/scout.jsonl', usageLine('msg_1', 1_000_000, 0) + usageLine('msg_1', 1_000_000, 0));
  const scout = { agent_type: 'lab-scout', agent_transcript_path: transcript, last_assistant_message: 'Summary.' };
  assert.deepEqual(hook(repo, 'subagent-stop', scout), { code: 0, out: '', err: '' });
  let state = readState(repo.root, 'lab/x');
  assert.equal(state.budget.prSpendUsd, 5, '$1 before, plus one response of 1M input tokens at $4');
  assert.deepEqual([state.meter.costUsdEst, state.meter.reliable, state.meter.tokens.input], [4, true, 1_000_000]);
  assert.equal(state.meter.transcripts[transcript].lastMessageId, 'msg_1');
  // Fired again with nothing new: no double count. With one more response: only that.
  hook(repo, 'subagent-stop', scout);
  assert.equal(readState(repo.root, 'lab/x').budget.prSpendUsd, 5);
  appendFileSync(transcript, usageLine('msg_2', 0, 100_000));
  hook(repo, 'subagent-stop', scout);
  state = readState(repo.root, 'lab/x');
  assert.equal(state.budget.prSpendUsd, 7);
  assert.equal(state.meter.transcripts[transcript].costUsd, 6);
  assert.deepEqual(validate(loadSchema('state'), state), []);
  assert.deepEqual(readCanaries(repo.root).map((c) => c.event), ['SubagentStop']);
});

test('meter: an unreadable transcript is unknown, never zero, and the hook still exits 0', (t) => {
  const { repo } = reviewRepo(t);
  const missing = path.join(repo.root, 'transcripts', 'none.jsonl');
  assert.equal(hook(repo, 'subagent-stop', { agent_type: 'lab-scout', agent_transcript_path: missing }).code, 0);
  let state = readState(repo.root, 'lab/x');
  assert.deepEqual([state.meter.reliable, state.budget.prSpendUsd], [false, 1]);
  assert.equal(whyUnreliable(state.meter), 'a transcript could not be read (ENOENT)');
  assert.deepEqual(validate(loadSchema('state'), state), []);

  const good = path.join(repo.root, 'transcripts', 'a.jsonl');
  repo.write('transcripts/a.jsonl', usageLine('msg_1', 1_000_000, 0));
  assert.equal(meterTranscript(repo.root, 'lab/x', good, 's', prices), 4);
  const meter = () => readState(repo.root, 'lab/x').meter;
  assert.equal(meter().reliable, false, 'one transcript is still missing');
  // It was only late: it is read from its start now, and nothing is in doubt any more.
  repo.write('transcripts/none.jsonl', usageLine('msg_0', 0, 0));
  assert.equal(meterTranscript(repo.root, 'lab/x', missing, 's', prices), 0);
  assert.deepEqual([meter().reliable, meter().unread, meter().why], [true, undefined, undefined]);
  // A reading that was in doubt itself stays in the total, and so does the doubt.
  repo.write('transcripts/b.jsonl', 'garbage\n');
  const b = path.join(repo.root, 'transcripts', 'b.jsonl');
  assert.equal(meterTranscript(repo.root, 'lab/x', b, 's', prices), null);
  state = readState(repo.root, 'lab/x');
  assert.deepEqual([state.meter.reliable, state.budget.prSpendUsd], [false, 5]);
  repo.write('transcripts/b.jsonl', `garbage\n${usageLine('msg_b', 0, 0)}`);
  meterTranscript(repo.root, 'lab/x', b, 's', prices);
  assert.deepEqual([meter().reliable, whyUnreliable(meter())], [false, '1 transcript lines are not JSON']);
  meterTranscript(repo.root, 'lab/x', b, 's', prices);
  assert.equal(meter().reliable, false, 'the next clean reading does not lift it');
  // A change that began under a kit that kept no reason: the doubt stays too.
  updateState(repo.root, 'lab/x', (s) => { delete s.meter.why; });
  meterTranscript(repo.root, 'lab/x', b, 's', prices);
  assert.deepEqual([meter().reliable, whyUnreliable(meter())], [false, 'the reason was not recorded']);
  // Also when a transcript that is not there yet comes first, and before anything is read.
  updateState(repo.root, 'lab/x', (s) => { delete s.meter.why; });
  assert.equal(whyUnreliable(meter()), 'the reason was not recorded');
  meterTranscript(repo.root, 'lab/x', path.join(repo.root, 'transcripts', 'late.jsonl'), 's', prices);
  repo.write('transcripts/late.jsonl', usageLine('msg_l', 0, 0));
  meterTranscript(repo.root, 'lab/x', path.join(repo.root, 'transcripts', 'late.jsonl'), 's', prices);
  assert.deepEqual([meter().reliable, whyUnreliable(meter())], [false, 'the reason was not recorded']);
  // A transcript that was replaced by a shorter one is read from its start.
  writeFileSync(good, usageLine('msg_9', 0, 50_000));
  assert.equal(meterTranscript(repo.root, 'lab/x', good, 's', prices), 1);
});

test('both hooks do nothing without a change in progress, and never fail the session', (t) => {
  const { repo, briefs } = reviewRepo(t, { state: false });
  assert.equal(handback(repo, reportOf(briefs[0], NO_FINDINGS)).code, 0);
  assert.equal(existsSync(reviewPath(repo.root, 'lab/x', 1, 1)), true, 'the review file is still written');
  assert.equal(readState(repo.root, 'lab/x'), null);
  assert.equal(hook(repo, 'subagent-stop', 'not json').code, 0);
  repo.git('switch', '-q', '--detach');
  assert.deepEqual(stop(repo, 'x'), { code: 0, out: '', err: '' });
});

test('a pause does not hold back the report of a reviewer that has done its reading', (t) => {
  const { repo, briefs } = reviewRepo(t);
  updateState(repo.root, 'lab/x', (state) => {
    state.budget.prSpendUsd = 22;
  });
  const reviewer = { session_id: 's1', agent_type: 'lab-reviewer', cwd: repo.root };
  assert.match(hook(repo, 'guard', { ...reviewer, tool_name: 'Bash', tool_input: { command: 'git log' } }).err, /^lab guard G13: Budget pause/);
  const report = { tool_name: 'SubagentHandback', tool_input: { message: reportOf(briefs[0], NO_FINDINGS) } };
  assert.equal(hook(repo, 'guard', { ...reviewer, ...report }).code, 0);
  // The other rules for a report still hold.
  assert.equal(hook(repo, 'guard', { ...reviewer, tool_name: 'SubagentHandback', tool_input: { message: 'All good!' } }).code, 2);
});

test('a finished change is not charged for what the session does next, and never pauses it', (t) => {
  const { repo } = reviewRepo(t);
  updateState(repo.root, 'lab/x', (state) => {
    state.phase = 'shipped';
    state.budget.prSpendUsd = 30;
  });
  repo.write('transcripts/s1.jsonl', usageLine('msg_1', 0, 1_000_000));
  const lead = { session_id: 's1', transcript_path: path.join(repo.root, 'transcripts', 's1.jsonl'), cwd: repo.root };
  assert.deepEqual(hook(repo, 'guard', { ...lead, tool_name: 'Bash', tool_input: { command: 'npm test' } }), { code: 0, out: '', err: '' });
  hook(repo, 'subagent-stop', { ...lead, agent_type: 'lab-scout', agent_transcript_path: lead.transcript_path });
  const state = readState(repo.root, 'lab/x');
  assert.deepEqual([state.budget.prSpendUsd, state.pendingCard], [30, undefined]);
  // The rules that need no change still hold, and their denial offers no card.
  const denied = hook(repo, 'guard', { ...lead, tool_name: 'Edit', tool_input: { file_path: 'CLAUDE.md' } });
  assert.match(denied.err, /^lab guard G7: /);
  assert.doesNotMatch(denied.err, /Connor can lift this/);
  assert.equal(readState(repo.root, 'lab/x').pendingCard, undefined);
});

test('one session, two changes: each pays for its own part, and none of it twice', (t) => {
  const { repo } = reviewRepo(t);
  const other = { ...readState(repo.root, 'lab/x'), budget: { ceilingUsd: 3, prSpendUsd: 0, raisesUsd: [] } };
  const file = path.join(repo.root, 'transcripts', 's1.jsonl');
  const session = { session_id: 's1', transcript_path: file, cwd: repo.root };
  const works = () => hook(repo, 'guard', { ...session, tool_name: 'Bash', tool_input: { command: 'npm test' } });
  const types = (prompt) => hook(repo, 'prompt', { ...session, hook_event_name: 'UserPromptSubmit', prompt });
  const spend = (branch) => readState(repo.root, branch).budget.prSpendUsd;
  repo.write('transcripts/s1.jsonl', usageLine('msg_1', 0, 250_000));
  assert.equal(works().code, 0);
  assert.equal(spend('lab/x'), 6, '1 from before and 5 of its own');
  // More work, then Connor types the next task before any call has priced it.
  appendFileSync(file, usageLine('msg_2', 0, 50_000));
  types('/lab add a map');
  assert.equal(spend('lab/x'), 7, 'the change that ran up the cost pays for it');
  repo.git('switch', '-q', '-c', 'lab/add-a-map');
  writeState(repo.root, 'lab/add-a-map', other);
  assert.equal(works().code, 0, 'the new change does not start in a budget pause');
  assert.equal(spend('lab/add-a-map'), 0);
  appendFileSync(file, usageLine('msg_3', 0, 50_000));
  works();
  assert.equal(spend('lab/add-a-map'), 1);
  // Back to the first one in the same session: it does not pay for the second.
  repo.git('switch', '-q', 'lab/x');
  works();
  assert.equal(spend('lab/x'), 7);
  appendFileSync(file, usageLine('msg_4', 0, 50_000));
  works();
  assert.deepEqual([spend('lab/x'), spend('lab/add-a-map')], [8, 1]);
});

test('a transcript that is not written yet does not make the meter unreliable', (t) => {
  const { repo } = reviewRepo(t);
  const lead = (session) => ({ session_id: session, transcript_path: path.join(repo.root, 'transcripts', `${session}.jsonl`), cwd: repo.root, tool_name: 'Bash', tool_input: { command: 'npm test' } });
  const meter = () => readState(repo.root, 'lab/x').meter;
  hook(repo, 'guard', lead('s1'));
  assert.equal(meter().reliable, false, 'nothing was read yet: unknown, not zero');
  repo.write('transcripts/s1.jsonl', usageLine('msg_1', 0, 50_000));
  hook(repo, 'guard', lead('s1'));
  assert.deepEqual([meter().reliable, meter().costUsdEst], [true, 1]);
  // After `/clear` a new session starts, and its first call can come before its file.
  hook(repo, 'guard', lead('s2'));
  assert.equal(meter().reliable, true);
  repo.write('transcripts/s2.jsonl', usageLine('msg_2', 0, 50_000));
  hook(repo, 'guard', lead('s2'));
  assert.deepEqual([meter().reliable, meter().costUsdEst], [true, 2]);
});

test('a running subagent is metered on its own calls, once, and the budget brake stops it', (t) => {
  const { repo } = reviewRepo(t);
  // Where Claude Code keeps a subagent's transcript, next to its session's.
  repo.write('transcripts/s1.jsonl', '');
  repo.write('transcripts/s1/subagents/agent-a1.jsonl', usageLine('msg_1', 0, 100_000));
  const session = path.join(repo.root, 'transcripts', 's1.jsonl');
  const file = path.join(repo.root, 'transcripts', 's1', 'subagents', 'agent-a1.jsonl');
  const builder = { session_id: 's1', transcript_path: session, agent_type: 'frontend-engineer', agent_id: 'a1', cwd: repo.root };
  const guard = (extra = {}) => hook(repo, 'guard', { ...builder, tool_name: 'Bash', tool_input: { command: 'npm test' }, ...extra });
  const budget = () => readState(repo.root, 'lab/x').budget;
  const before = budget().prSpendUsd;
  assert.equal(guard().code, 0);
  assert.equal(guard().code, 0);
  assert.equal(budget().prSpendUsd - before, 2, 'counted while it runs, and once');
  // Its spend passes the ceiling while it runs: the next call is refused.
  appendFileSync(file, usageLine('msg_2', 0, 5_000_000));
  const paused = guard();
  assert.equal(paused.code, 2);
  assert.match(paused.err, /^lab guard G13: Budget pause/);
  // When it stops, Claude Code names the same transcript: nothing is counted twice.
  const spent = budget().prSpendUsd;
  assert.equal(hook(repo, 'subagent-stop', { ...builder, agent_transcript_path: file }).code, 0);
  assert.equal(budget().prSpendUsd, spent);
  // An id that is no plain name is not made into a path.
  assert.equal(agentTranscript({ transcript_path: session, agent_id: '../../s1' }), null);
  assert.equal(agentTranscript({ transcript_path: session, agent_id: 'gone', agent_transcript_path: file }), file);
});
