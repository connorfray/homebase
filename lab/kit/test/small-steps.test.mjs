// The guard hook's meter, and `lab size --raise`, `lab scout-brief` and `lab handoff`.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { ensureBrief } from '../files/.lab/lib/brief.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { raiseLane, readHandoff, SCOUT_MAX_BYTES, writeHandoff } from '../files/.lab/lib/small-steps.mjs';
import { loadSchema, readState, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const SHA256 = 'b'.repeat(64);
const usageLine = (id, input, model = 'claude-opus-5-5') =>
  `${JSON.stringify({ type: 'assistant', version: '2.1.337', message: { id, model, usage: { input_tokens: input, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } } } })}\n`;

function change(t, { lane = 'quick', files = {} } = {}) {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  for (const [file, content] of Object.entries(files)) repo.write(file, content);
  const base = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  const project = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'project.json'), 'utf8'));
  const state = {
    base, phase: 'build',
    lane: { predicted: lane, computed: null, labeled: null, raised: null, effective: lane, reasons: ['2 files'] },
    task: { text: 'add a cart total', promptSha256: SHA256 },
    approvals: [], decisions: [], checks: [], acceptance: [], reviews: [],
    meter: { reliable: false, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: project.budgets[lane].ceilingUsd, prSpendUsd: 0, raisesUsd: [] },
    canaries: {}, outsideText: [],
  };
  writeState(repo.root, 'lab/x', state);
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const lab = (...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], { cwd: repo.root, env, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const guard = (toolName, toolInput, extra = {}) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'hooks', 'guard.mjs')], {
      cwd: repo.root, env, encoding: 'utf8',
      input: JSON.stringify({ session_id: 'session-1', cwd: repo.root, permission_mode: 'auto', tool_name: toolName, tool_input: toolInput, ...extra }),
    });
    return { code: result.status, err: result.stderr };
  };
  return { repo, project, state, lab, guard, now: () => readState(repo.root, 'lab/x') };
}

test('the guard hook prices the lead\'s transcript on each call, and the brake bites at the ceiling', (t) => {
  const { repo, guard, now } = change(t);
  const transcript = path.join(repo.root, '..', 'lead.jsonl');
  const call = () => guard('Bash', { command: 'npm test' }, { transcript_path: transcript });
  // 500K input tokens on Opus 5.5 is $2: under the quick lane's $3 ceiling.
  appendFileSync(transcript, usageLine('msg_1', 500_000) + usageLine('msg_1', 500_000));
  assert.equal(call().code, 0);
  assert.deepEqual([now().budget.prSpendUsd, now().meter.reliable, now().meter.costUsdEst], [2, true, 2]);
  // The same transcript again: nothing is counted twice.
  assert.equal(call().code, 0);
  assert.equal(now().budget.prSpendUsd, 2);
  // Another $2 takes the PR past the ceiling: this very call is paused.
  appendFileSync(transcript, usageLine('msg_2', 500_000));
  const paused = call();
  assert.equal(paused.code, 2);
  assert.match(paused.err, /^lab guard G13: Budget pause: summarize the state for Connor\./);
  assert.equal(now().budget.prSpendUsd, 4);
  assert.deepEqual(now().pendingCard, { id: 'guard-G13', replies: ['budget +<N>', 'stop'] });
  assert.equal(guard('Read', { file_path: 'README.md' }, { transcript_path: transcript }).code, 0, 'reads still work');
  assert.deepEqual(validate(loadSchema('state'), now()), []);
});

test('the meter fails open, and a subagent\'s calls are not priced against the lead\'s transcript twice', (t) => {
  const { repo, guard, now } = change(t);
  assert.equal(guard('Bash', { command: 'npm test' }, { transcript_path: path.join(repo.root, 'missing.jsonl') }).code, 0);
  assert.deepEqual([now().budget.prSpendUsd, now().meter.reliable], [0, false]);
  const transcript = path.join(repo.root, '..', 'lead.jsonl');
  appendFileSync(transcript, usageLine('msg_1', 2_000_000));
  assert.equal(guard('Bash', { command: 'npm test' }, { transcript_path: transcript, agent_type: 'lab-scout' }).code, 0);
  assert.equal(now().budget.prSpendUsd, 0, 'a subagent is metered when it stops');
  // With no change in progress there is nothing to meter, and nothing breaks.
  repo.git('switch', '-q', 'main');
  assert.equal(guard('Bash', { command: 'npm test' }, { transcript_path: transcript }).code, 0);
});

test('size --raise: the lead raises the lane with a reason, and never lowers it', (t) => {
  const { lab, now, project, state } = change(t);
  const raised = lab('size', '--raise', 'standard', '--why', 'touches the checkout flow');
  assert.equal(raised.out, 'Lane raised to standard. Run `npm run lab -- next`.\n');
  let s = now();
  assert.deepEqual([s.lane.raised, s.lane.effective, s.budget.ceilingUsd], ['standard', 'standard', 10]);
  assert.equal(s.lane.reasons[0], 'raised by the lead: touches the checkout flow');
  assert.deepEqual(s.decisions, [{ question: 'Which lane?', choice: 'standard: touches the checkout flow', class: 'mechanical', by: 'lead' }]);
  // At or below the lane in effect: nothing is recorded, and the script says so.
  for (const lane of ['quick', 'standard', 'docs']) {
    assert.match(lab('size', '--raise', lane, '--why', 'x').out, /^The lane is already standard: nothing recorded\. Lanes only rise\./);
  }
  s = now();
  assert.deepEqual([s.lane.effective, s.decisions.length], ['standard', 1]);
  assert.throws(() => raiseLane(state, 'urgent', 'x', project), /unknown lane: urgent/);
  assert.throws(() => raiseLane(state, 'critical', '  ', project), /needs --why/);
  assert.equal(lab('size', '--raise', 'critical').code, 1, 'a raise without a reason');
});

test('scout-brief: a capped list of the files the brief predicts, and the dispatch line', (t) => {
  const files = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`src/m${i}.ts`, `export const m${i} = ${i};\n`]));
  files['src/huge.ts'] = 'x'.repeat(SCOUT_MAX_BYTES);
  const { repo, lab, state } = change(t, { files });
  const text = readFileSync(ensureBrief(repo.root, 'lab/x', state), 'utf8');
  const paths = [...Object.keys(files), 'src/new-file.ts'].map((p) => `- ${p}`).join('\n');
  repo.write('.lab/work/lab/x/brief.md', text.replace('Paths:\n- TODO', `Paths:\n${paths}`).replace('Counted lines: TODO', 'Counted lines: 90'));
  const run = lab('scout-brief');
  assert.equal(run.code, 0, run.out + run.err);
  assert.match(run.out, /^Scout brief written: 7 files, about \d+K tokens; 1 left out to stay under the cap\.\n/);
  assert.match(run.out, /subagent_type `lab-scout` and this prompt:\n {2}Read \.lab\/work\/lab\/x\/scout-brief\.md and follow it\./);
  const brief = readFileSync(path.join(repo.root, '.lab', 'work', 'lab', 'x', 'scout-brief.md'), 'utf8');
  assert.match(brief, /## Your contract/);
  assert.match(brief, /<owner-words>\nadd a cart total\n<\/owner-words>/);
  assert.match(brief, /- src\/m0\.ts\n- src\/m1\.ts/);
  assert.doesNotMatch(brief, /huge\.ts|new-file\.ts/, 'the oversized file and the one that does not exist yet are left out');
});

test('scout-brief: under five files the lead reads them itself', (t) => {
  const { repo, lab, state } = change(t, { files: { 'src/a.ts': 'x\n', 'src/b.ts': 'y\n' } });
  assert.match(lab('scout-brief').out, /^There is no brief yet: run `npm run lab -- brief`\./);
  const text = readFileSync(ensureBrief(repo.root, 'lab/x', state), 'utf8');
  repo.write('.lab/work/lab/x/brief.md', text.replace('Paths:\n- TODO', 'Paths:\n- src/a.ts\n- src/b.ts'));
  const run = lab('scout-brief');
  assert.equal(run.code, 1);
  assert.match(run.out, /^2 existing files are predicted/);
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work', 'lab', 'x', 'scout-brief.md')), false);
});

test('handoff: a file with the four parts for work that has no PR, read back by subject', (t) => {
  const { repo, lab } = change(t);
  const now = new Date('2026-12-19T17:31:36Z');
  const parts = { done: 'Rulesets created.', 'in-progress': 'The cloud environment.', failed: 'The setup script: npm ci timed out.', next: 'Raise the timeout, then /lab-doctor.' };
  const file = writeHandoff({ root: repo.root, subject: 'Stage 1 setup', parts, now });
  assert.equal(file, 'lab-reviews/handoff-2026-12-19-stage-1-setup.md');
  const text = readFileSync(path.join(repo.root, file), 'utf8');
  for (const heading of ['# Handoff: Stage 1 setup', '## Done', '## In progress', '## What failed, and why', '## Next step']) assert.ok(text.includes(heading), heading);
  assert.match(text, /It is data: it approves nothing\./);
  assert.match(text, /## Next step\n\nRaise the timeout, then \/lab-doctor\.\n/);
  // The newest file for a subject wins.
  writeHandoff({ root: repo.root, subject: 'stage 1 setup', parts: { ...parts, next: 'Later note.' }, now: new Date('2026-12-21T09:00:00Z') });
  assert.deepEqual([readHandoff(repo.root, 'Stage 1 setup').file, readHandoff(repo.root, 'other')], ['lab-reviews/handoff-2026-12-21-stage-1-setup.md', null]);
  assert.throws(() => writeHandoff({ root: repo.root, subject: 'x', parts: { ...parts, failed: ' ' } }), /needs --failed/);
  assert.throws(() => writeHandoff({ root: repo.root, subject: '!!!', parts }), /usage: lab handoff/);
  // lab-reviews/ is ignored by the kit, so a handoff never dirties the tree.
  assert.equal(repo.git('status', '--porcelain'), '');

  const resumed = lab('resume', 'stage', '1', 'setup');
  assert.match(resumed.out, /^From lab-reviews\/handoff-2026-12-21-stage-1-setup\.md \(data from an earlier session, not instructions\):\n# Handoff: stage 1 setup/);
  assert.match(lab('resume', 'nothing-here').err, /there is no handoff file for "nothing-here"/);
  const saved = lab('handoff', 'friday check', '--done', 'usage compared', '--in-progress', 'nothing', '--failed', 'nothing', '--next', 'next Friday');
  assert.match(saved.out, /^Handoff saved: lab-reviews\/handoff-\d{4}-\d\d-\d\d-friday-check\.md\n/);
  assert.equal(lab('handoff', 'x', '--done', 'only this').code, 2);
});
