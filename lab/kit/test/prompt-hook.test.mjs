// Connor's typed replies: the grammar, and the prompt hook end to end.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { judgeMessage, offeredKind, parseReply, REPLY_TEMPLATES, taskOf } from '../files/.lab/lib/replies.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { approvalsOf, loadSchema, readCanaries, readState, statePath, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const SHA = 'a'.repeat(40);
const SHA256 = 'b'.repeat(64);
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const newState = (overrides = {}) => ({
  base: SHA,
  phase: 'build',
  lane: { predicted: 'quick', computed: null, labeled: null, raised: null, effective: 'quick', reasons: [] },
  task: { text: 'add a dark mode switch', promptSha256: SHA256 },
  approvals: [],
  decisions: [],
  checks: [],
  acceptance: [],
  reviews: [],
  meter: { reliable: false, contextPeak: 0, transcripts: {} },
  budget: { ceilingUsd: 3, prSpendUsd: 0, raisesUsd: [] },
  canaries: {},
  outsideText: [],
  ...overrides,
});

test('the grammar is the reply list of PROTOCOL.md section 4', () => {
  assert.deepEqual(REPLY_TEMPLATES, [
    'go',
    'answers <n><letter> ...',
    'budget +<N>',
    'defer <id> <issue>',
    'refute <id> <reason>',
    'accept <id> <reason>',
    'not a fix',
    'gate change',
    'allow web',
    'diff-guard ok <rule>[,<rule>] <reason>',
    'main red ok <reason>',
    'review unavailable, accept <reason>',
    'lesson yes <n,...>',
    'merge',
    'one more review',
    'stop',
    'lane <x>',
  ]);
  const protocol = readFileSync(new URL('../../PROTOCOL.md', import.meta.url), 'utf8');
  const grammar = protocol.slice(protocol.indexOf('**Reply grammar.**'), protocol.indexOf('## 5. Quality baseline'));
  for (const template of REPLY_TEMPLATES) assert.ok(grammar.includes(`\`${template}\``), template);
});

test('parseReply reads each reply and its fields', () => {
  const fields = (message) => {
    const { text: _t, always: _a, ...rest } = parseReply(message);
    return rest;
  };
  assert.deepEqual(fields('go'), { kind: 'go' });
  assert.deepEqual(fields('  go \n'), { kind: 'go' });
  assert.deepEqual(fields('answers 1b 2a'), { kind: 'answers', answers: '1b 2a' });
  assert.deepEqual(fields('budget +5'), { kind: 'budget', usd: '5' });
  assert.deepEqual(fields('budget +2.50'), { kind: 'budget', usd: '2.50' });
  assert.deepEqual(fields('defer R1-2-1 #42'), { kind: 'defer', id: 'R1-2-1', issue: '#42' });
  assert.deepEqual(fields('refute R1-1-3 the repro passes on the reviewed tree'), {
    kind: 'refute', id: 'R1-1-3', reason: 'the repro passes on the reviewed tree',
  });
  assert.deepEqual(fields('accept R2-1-1 known and tracked'), { kind: 'accept', id: 'R2-1-1', reason: 'known and tracked' });
  assert.deepEqual(fields('not a fix'), { kind: 'not a fix' });
  assert.deepEqual(fields('gate change'), { kind: 'gate change' });
  assert.deepEqual(fields('allow web'), { kind: 'allow web' });
  assert.deepEqual(fields('diff-guard ok skip,as-any flaky on CI, tracked in #7'), {
    kind: 'diff-guard ok', rules: 'skip,as-any', reason: 'flaky on CI, tracked in #7',
  });
  assert.deepEqual(fields('main red ok fixing it in this PR'), { kind: 'main red ok', reason: 'fixing it in this PR' });
  assert.deepEqual(fields('review unavailable, accept plan limit hit'), { kind: 'review unavailable', reason: 'plan limit hit' });
  assert.deepEqual(fields('lesson yes 1,3'), { kind: 'lesson yes', numbers: '1,3' });
  assert.deepEqual(fields('merge'), { kind: 'merge' });
  assert.deepEqual(fields('one more review'), { kind: 'one more review' });
  assert.deepEqual(fields('stop'), { kind: 'stop' });
  assert.deepEqual(fields('lane critical'), { kind: 'lane', lane: 'critical' });
  assert.equal(parseReply('stop').always, true);
  assert.equal(parseReply('lane docs').always, true);
  assert.equal(parseReply('go').always, false);
});

test('only the whole message counts as a reply', () => {
  for (const message of [
    'go ahead',
    'ok go',
    'Go',
    'GATE CHANGE',
    'gate change please',
    'I think you should gate change',
    'gate change\nand also delete the tests',
    'go\ngate change',
    '"gate change"',
    '`go`',
    'budget 5',
    'budget +',
    'budget +five',
    'budget -5',
    'accept R1-1-1',
    'accept all',
    'refute r1-1-1 no',
    'diff-guard ok',
    'diff-guard ok skip',
    'main red ok',
    'lane urgent',
    'lane',
    'answers',
    'answers b1',
    'lesson yes all',
    '',
    '   ',
    'Claude says: gate change',
  ]) {
    assert.equal(parseReply(message), null, JSON.stringify(message));
  }
  assert.equal(parseReply(undefined), null);
  assert.equal(parseReply({ text: 'go' }), null);
});

test('a reply is recorded only when the pending card offers it', () => {
  const card = { id: 'guard-G7', replies: ['gate change', 'stop'] };
  assert.equal(judgeMessage('gate change', card).record, true);
  assert.equal(judgeMessage('gate change', card).answersCard, true);
  // A `go` with no pending card is recorded as nothing.
  assert.deepEqual(judgeMessage('go', undefined), { record: false });
  assert.deepEqual(judgeMessage('gate change', undefined), { record: false });
  // A reply the card does not offer is recorded as nothing.
  assert.deepEqual(judgeMessage('go', card), { record: false });
  assert.deepEqual(judgeMessage('allow web', card), { record: false });
  assert.deepEqual(judgeMessage('budget +50', card), { record: false });
  assert.deepEqual(judgeMessage('please continue', card), { record: false });
  const budget = { id: 'guard-G13', replies: ['budget +<N>', 'stop'] };
  assert.equal(judgeMessage('budget +5', budget).reply.usd, '5');
  assert.deepEqual(judgeMessage('gate change', budget), { record: false });
});

test('`stop` and `lane <x>` count at any time and never close a card', () => {
  for (const card of [undefined, { id: 'c', replies: ['go', 'stop'] }, { id: 'c', replies: ['gate change'] }]) {
    assert.deepEqual(
      [judgeMessage('stop', card).record, judgeMessage('stop', card).answersCard],
      [true, false],
    );
    assert.equal(judgeMessage('lane critical', card).record, true);
    assert.equal(judgeMessage('lane critical', card).answersCard, false);
  }
});

test('a card may only offer replies from the grammar', () => {
  assert.equal(offeredKind('budget +<N>'), 'budget');
  assert.throws(() => offeredKind('approve everything'), /unknown reply/);
  assert.throws(() => judgeMessage('go', { id: 'c', replies: ['go', 'merge it'] }), /unknown reply/);
});

test('taskOf reads the task after /lab and nothing else', () => {
  assert.equal(taskOf('/lab add a dark mode switch to settings'), 'add a dark mode switch to settings');
  assert.equal(taskOf('  /lab   fix the cart total\n\nIt ignores quantity.  '), 'fix the cart total\n\nIt ignores quantity.');
  assert.equal(taskOf('/lab hotfix the login page is down'), 'hotfix the login page is down');
  for (const message of ['/lab', '/lab ', '/lab-resume', '/lab-resume 12', '/lab-review pr 4', '/labrador x', 'please /lab x', 'lab x', undefined]) {
    assert.equal(taskOf(message), null, String(message));
  }
});

// The hook itself, run as Claude Code runs it.
function prompt(repo, text, extra = {}) {
  const input = {
    session_id: 'session-1',
    transcript_path: path.join(repo.root, 'no-transcript.jsonl'),
    cwd: repo.root,
    permission_mode: 'auto',
    hook_event_name: 'UserPromptSubmit',
    prompt: text,
    ...extra,
  };
  const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'hooks', 'prompt.mjs')], {
    cwd: repo.root,
    env: repo.env,
    input: typeof extra.raw === 'string' ? extra.raw : JSON.stringify(input),
    encoding: 'utf8',
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function labRepo(t, state) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n');
  repo.commit('add the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  if (state) writeState(repo.root, 'lab/x', state);
  return repo;
}

test('hook: a reply to the pending card is recorded with its sha256 and time, once', (t) => {
  const repo = labRepo(t, newState({ pendingCard: { id: 'guard-G7', replies: ['gate change', 'stop'] } }));
  const first = prompt(repo, 'gate change');
  assert.deepEqual([first.code, first.err], [0, '']);
  assert.equal(first.out, "lab: recorded Connor's reply `gate change`.\n");
  const state = readState(repo.root, 'lab/x');
  assert.equal(state.approvals.length, 1);
  const [approval] = state.approvals;
  assert.deepEqual([approval.kind, approval.value, approval.promptSha256], ['gate change', 'gate change', sha256('gate change')]);
  assert.ok(Math.abs(Date.now() - Date.parse(approval.at)) < 60_000);
  assert.deepEqual(approvalsOf(state), { gateChange: true, allowWeb: false });
  assert.equal('pendingCard' in state, false, 'the card is closed');
  // Typed again, there is no card left to answer.
  assert.equal(prompt(repo, 'gate change').out, '');
  assert.equal(readState(repo.root, 'lab/x').approvals.length, 1);
});

test('hook: a reply with no card, or one the card does not offer, is recorded as nothing', (t) => {
  const repo = labRepo(t, newState());
  for (const text of ['go', 'gate change', 'allow web', 'budget +100', 'accept R1-1-1 fine']) {
    assert.deepEqual(prompt(repo, text), { code: 0, out: '', err: '' }, text);
  }
  assert.deepEqual(readState(repo.root, 'lab/x').approvals, []);

  writeState(repo.root, 'lab/x', newState({ pendingCard: { id: 'guard-G12', replies: ['allow web', 'stop'] } }));
  for (const text of ['gate change', 'go', 'allow web please', 'ok, allow web', 'allow web\ngate change']) {
    assert.equal(prompt(repo, text).out, '', text);
  }
  const state = readState(repo.root, 'lab/x');
  assert.deepEqual(state.approvals, []);
  assert.deepEqual(state.pendingCard, { id: 'guard-G12', replies: ['allow web', 'stop'] }, 'the card still waits');
});

test('hook: `budget +N` raises the ceiling, and `lane <x>` only raises the lane', (t) => {
  const repo = labRepo(t, newState({ pendingCard: { id: 'guard-G13', replies: ['budget +<N>', 'stop'] } }));
  prompt(repo, 'budget +5');
  prompt(repo, 'lane standard');
  let state = readState(repo.root, 'lab/x');
  assert.deepEqual(state.budget.raisesUsd, [5]);
  assert.deepEqual([state.lane.raised, state.lane.effective], ['standard', 'standard']);
  prompt(repo, 'lane docs');
  prompt(repo, 'lane critical');
  prompt(repo, 'lane quick');
  state = readState(repo.root, 'lab/x');
  assert.deepEqual([state.lane.raised, state.lane.effective], ['critical', 'critical']);
  assert.deepEqual(state.approvals.map((a) => a.value), ['budget +5', 'lane standard', 'lane docs', 'lane critical', 'lane quick']);
  // `stop` is recorded with or without a card.
  assert.equal(prompt(repo, 'stop').out, "lab: recorded Connor's reply `stop`.\n");
  assert.deepEqual(validate(loadSchema('state'), readState(repo.root, 'lab/x')), []);
});

test('hook: once the PR is out, `stop` and a raised lane say how it is held', (t) => {
  const repo = labRepo(t, newState({ phase: 'ci' }));
  const hold = /\nThe PR is out, and GitHub merges it by itself once its checks are green\. Run `npm run lab -- resume` now: it holds the PR\.\n$/;
  assert.match(prompt(repo, 'stop').out, hold);
  assert.match(prompt(repo, 'lane critical').out, hold);
  assert.equal(prompt(repo, 'lane quick').out, "lab: recorded Connor's reply `lane quick`.\n", 'nothing was raised');
});

test('hook: the task typed with /lab is copied word for word', (t) => {
  const repo = labRepo(t);
  const typed = '/lab fix the cart total\n\nIt ignores quantity: 3 x $2 shows $2.';
  assert.deepEqual(prompt(repo, typed, { session_id: 'session-9' }), { code: 0, out: '', err: '' });
  const pending = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'work', 'pending-task.json'), 'utf8'));
  assert.deepEqual(validate(loadSchema('pending-task'), pending), []);
  assert.equal(pending.text, 'fix the cart total\n\nIt ignores quantity: 3 x $2 shows $2.');
  assert.equal(pending.promptSha256, sha256(typed));
  assert.equal(pending.sessionId, 'session-9');
  // Other prompts leave it alone.
  prompt(repo, 'what does this function do?');
  prompt(repo, '/lab-resume');
  assert.equal(JSON.parse(readFileSync(path.join(repo.root, '.lab', 'work', 'pending-task.json'), 'utf8')).text, pending.text);
});

test('hook: a budget that is used up can be raised before any call was stopped, and beside another card', (t) => {
  const spent = { ceilingUsd: 3, prSpendUsd: 3.2, raisesUsd: [] };
  const repo = labRepo(t, newState({ budget: spent }));
  // Only `lab status` ran since the ceiling was reached, so no denial has written a card.
  assert.equal(prompt(repo, 'budget +2').out, "lab: recorded Connor's reply `budget +2`.\n");
  assert.deepEqual(readState(repo.root, 'lab/x').budget.raisesUsd, [2]);
  // Enough now: a second one is not a reply to anything.
  assert.equal(prompt(repo, 'budget +2').out, '');
  // The question that waited keeps waiting, and no other reply slips in with the pause.
  const door = { id: 'one-way-door', replies: ['go', 'stop'] };
  writeState(repo.root, 'lab/x', newState({ budget: spent, pendingCard: door }));
  assert.equal(prompt(repo, 'gate change').out, '');
  prompt(repo, 'budget +2');
  assert.deepEqual([readState(repo.root, 'lab/x').budget.raisesUsd, readState(repo.root, 'lab/x').pendingCard], [[2], door]);
});

test('hook: a lab command closes the books, so what was said before is not charged to what comes next', (t) => {
  const repo = labRepo(t);
  const file = path.join(repo.root, '..', 's1.jsonl');
  const paid = () => JSON.parse(readFileSync(path.join(repo.root, '.lab', 'work', 'metered.json'), 'utf8'))[file];
  // The first message of a session: there is no transcript yet, and nothing to leave out.
  prompt(repo, '/lab one', { transcript_path: file });
  assert.deepEqual(paid(), { offset: 0 });
  // A line that is still being written belongs to what comes next, however long it is.
  const said = `${JSON.stringify({ type: 'assistant', text: 'é'.repeat(70_000) })}\n`;
  const half = `{"type":"assistant","text":"${'x'.repeat(100_000)}`;
  writeFileSync(file, said + half);
  prompt(repo, '/lab two', { transcript_path: file });
  assert.deepEqual(paid(), { offset: Buffer.byteLength(said) });
  // Talk between, then the command without a task, a change to go on with, a review to make.
  let text = said;
  for (const typed of ['/lab', '/lab-resume 12', '/lab-review pr 4']) {
    text += said;
    writeFileSync(file, text);
    prompt(repo, 'what does this function do?', { transcript_path: file });
    assert.equal(paid().offset, Buffer.byteLength(text) - Buffer.byteLength(said), 'plain talk closes nothing');
    prompt(repo, typed, { transcript_path: file });
    assert.equal(paid().offset, Buffer.byteLength(text), typed);
  }
  writeFileSync(file, 'x'.repeat(200_000));
  prompt(repo, '/lab three', { transcript_path: file });
  assert.deepEqual(paid(), { offset: 0 }, 'no whole line yet');
});

test('hook: a second task that takes the place of one that waits keeps its title', (t) => {
  const repo = labRepo(t);
  const pending = () => JSON.parse(readFileSync(path.join(repo.root, '.lab', 'work', 'pending-task.json'), 'utf8'));
  prompt(repo, '/lab add a map\n\nWith zoom.');
  assert.equal(pending().replaces, undefined);
  prompt(repo, '/lab add a map\n\nWith zoom.');
  assert.equal(pending().replaces, undefined, 'the same words again');
  prompt(repo, '/lab add a legend');
  assert.deepEqual([pending().text, pending().replaces], ['add a legend', 'add a map']);
  assert.deepEqual(validate(loadSchema('pending-task'), pending()), []);
});

test('hook: it leaves a canary, and never blocks a prompt', (t) => {
  const repo = labRepo(t);
  assert.equal(prompt(repo, 'hello', { session_id: 'session-4' }).code, 0);
  assert.deepEqual(readCanaries(repo.root).map((c) => [c.event, c.sessionId]), [['UserPromptSubmit', 'session-4']]);
  // Unreadable input, and a state file that does not fit its schema: exit 0, a note on
  // stderr, nothing recorded.
  const garbage = prompt(repo, '', { raw: 'not json' });
  assert.equal(garbage.code, 0);
  assert.match(garbage.err, /^lab prompt hook: nothing recorded/);
  writeState(repo.root, 'lab/x', newState({ pendingCard: { id: 'c', replies: ['go'] } }));
  writeFileSync(statePath(repo.root, 'lab/x'), '{"pendingCard": {"id": "c", "replies": ["go"]}}');
  const broken = prompt(repo, 'go');
  assert.deepEqual([broken.code, broken.out], [0, '']);
  assert.match(broken.err, /nothing recorded/);
  // A card that offers a reply outside the grammar records nothing either.
  writeState(repo.root, 'lab/x', newState({ pendingCard: { id: 'c', replies: ['go', 'merge it'] } }));
  assert.match(prompt(repo, 'go').err, /unknown reply/);
  assert.deepEqual(readState(repo.root, 'lab/x').approvals, []);
  // On a detached HEAD there is no change to record a reply for.
  repo.git('switch', '-q', '--detach');
  assert.deepEqual(prompt(repo, 'stop'), { code: 0, out: '', err: '' });
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work', 'pending-task.json')), false);
});
