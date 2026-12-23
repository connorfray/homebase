// A new task typed with /lab on a branch that already has a change.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { placeNewTask } from '../files/.lab/lib/new-task.mjs';
import { OUTSIDE_TASK } from '../files/.lab/lib/outside.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { keepWaiting, pendingTask, savePendingTask } from '../files/.lab/lib/start.mjs';
import { loadSchema, readState, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const ISO = '2026-12-23T02:51:00Z';
const URL = 'https://github.com/o/r/pull/3';
const run = (conclusion, status = 'completed') => ({ name: 'lab-checks', status, conclusion });

// A change on lab/x at a step, and a new task that Connor typed there.
function typedOn(t, phase, { text = 'Build your own track\n\nFive pieces.', first = 'Show a first marble run' } = {}) {
  const repo = makeRepo(t, { kit: true });
  repo.git('switch', '-q', '-c', 'lab/x');
  writeState(repo.root, 'lab/x', {
    base: repo.git('rev-parse', 'HEAD'), phase,
    lane: { predicted: 'quick', computed: 'quick', labeled: null, raised: null, effective: 'quick', reasons: [] },
    task: { text: first, promptSha256: 'b'.repeat(64) },
    approvals: [], decisions: [], checks: [], acceptance: [], reviews: [],
    meter: { reliable: true, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: 3, prSpendUsd: 1, raisesUsd: [] },
    canaries: {}, outsideText: [],
  });
  savePendingTask(repo.root, { text, promptSha256: 'c'.repeat(64), sessionId: 's1', at: ISO });
  const place = ({ open = null, last = open, runs = [], ...api } = {}) => placeNewTask({
    root: repo.root, branch: 'lab/x', state: readState(repo.root, 'lab/x'), task: pendingTask(repo.root),
    api: { findPr: () => open, lastPr: () => last, mainRuns: () => runs, ...api },
  });
  return { repo, place, phase: () => readState(repo.root, 'lab/x').phase, task: () => pendingTask(repo.root) };
}
const pr = (overrides = {}) => ({ number: 3, url: URL, headRef: 'lab/x', headSha: 'a'.repeat(40), merged: false, state: 'open', ...overrides });
const merged = pr({ merged: true, state: 'closed' });
const text = (placed) => placed.card.lines.join('\n');

test('a finished change makes room: merged by itself, merged earlier, or closed', (t) => {
  const auto = typedOn(t, 'ci');
  assert.deepEqual(auto.place({ last: merged }), { start: true, lines: [`The last change is merged: ${URL}`] });
  assert.equal(auto.phase(), 'shipped', 'and the lab knows from now on');
  assert.deepEqual(auto.place({ findPr: () => assert.fail('GitHub is not asked again') }), { start: true, lines: [] });

  const closed = typedOn(t, 'ci');
  assert.deepEqual(closed.place({ last: pr({ state: 'closed' }) }), { start: true, lines: [`The last change's PR was closed without merging: ${URL}`] });
  // The same words again after the merge are a new change, such as a monthly update.
  assert.equal(typedOn(t, 'ci', { text: 'Update the packages', first: 'Update the packages' }).place({ last: merged }).start, true);
  // A review of someone else's PR ends at its receipt step.
  assert.equal(typedOn(t, 'receipt', { first: OUTSIDE_TASK }).place().start, true);
});

test('a PR that is not merged yet: Connor hears where it stands, and his words are kept', (t) => {
  const { place, phase, task } = typedOn(t, 'ci');
  const running = place({ open: pr(), runs: [run(null, 'in_progress')] });
  assert.equal(running.start, false);
  assert.equal(running.card.stop, true);
  assert.equal(text(running), [
    'NEEDS CONNOR: the last change is not merged yet, so the new task has not started.',
    `Last change: ${URL}: its checks are still running.`,
    'His new task is kept: "Build your own track".',
    'Recommendation: finish the last change first. Once it is merged, he types `/lab`.',
    'If he wants the new one now, without the other in it, he says so. Then run `npm run lab -- start`.',
  ].join('\n'));
  assert.deepEqual([phase(), task().text], ['ci', 'Build your own track\n\nFive pieces.']);
  assert.deepEqual(validate(loadSchema('pending-task'), task()), []);
  // It is asked again each time: a bare `/lab` after the merge starts the task.
  assert.match(text(place({ open: pr(), runs: [run('success')] })), /its checks are green\.\n.*\n.*It merges by itself if auto-merge is on, else he merges it on GitHub\./);
  assert.match(text(place({ open: pr(), runs: [run('failure')] })), /these checks failed: lab-checks\.\n.*\n.*He types `\/lab-resume` to have it fixed\./);
  assert.equal(place({ last: merged }).start, true);

  // GitHub cannot be asked: nothing is guessed, nothing is lost.
  const offline = typedOn(t, 'ci');
  const failed = offline.place({ findPr: () => { throw new Error('error connecting to api.github.com\ncheck your internet connection'); } });
  assert.match(text(failed), /^NEEDS CONNOR: GitHub could not say whether the last change is merged \(error connecting to api\.github\.com\)\./);
  assert.deepEqual([offline.phase(), offline.task().text.split('\n')[0]], ['ci', 'Build your own track']);
});

test('a change in progress is not taken for the new task: the card stays until he says which goes first', (t) => {
  for (const phase of ['red-main', 'brief', 'door', 'build', 'check', 'review', 'findings', 'receipt', 'guest']) {
    const { repo, place, task } = typedOn(t, phase);
    const card = text(place({ findPr: () => assert.fail('GitHub has nothing to say here') }));
    assert.match(card, /^NEEDS CONNOR: another change is still in progress here, so the new task has not started\./, phase);
    assert.ok(card.includes(`In progress: "Show a first marble run" on \`lab/x\`, step ${phase}.`), card);
    assert.match(card, /His new task is kept: "Build your own track"\./);
    assert.ok(card.split('\n').length <= 15);
    // Nothing but his word decides: a second `next` prints the same card.
    assert.equal(text(place()), card);
    assert.equal(task().waitsFor, undefined);
    // `/lab-resume` is that word. From there the lab does not ask at each step.
    keepWaiting(repo.root, 'lab/x');
    assert.deepEqual(place(), { start: false });
  }
  // A task he typed after that is a new one, and he hears about it again.
  const again = typedOn(t, 'build');
  keepWaiting(again.repo.root, 'lab/x');
  savePendingTask(again.repo.root, { text: 'something else', promptSha256: 'd'.repeat(64), sessionId: 's1', at: ISO });
  assert.match(text(again.place()), /"something else"/);
  // It took the place of the one that waited, and he hears that too: he may want both.
  savePendingTask(again.repo.root, { ...again.task(), replaces: 'Build your own track' });
  assert.deepEqual(validate(loadSchema('pending-task'), again.task()), []);
  assert.match(text(again.place()), /^His new task is kept: "something else"\. It takes the place of "Build your own track", which has not started either\.$/m);
  assert.match(text(typedOn(t, 'review', { first: OUTSIDE_TASK }).place()), /^NEEDS CONNOR: a review is still in progress here.*\nIn progress: the review of a PR on `lab\/x`, step review\./);
});

test('the same words again are the change in progress, not a second one', (t) => {
  for (const [phase, api] of [['build', {}], ['ci', { open: pr() }]]) {
    const same = typedOn(t, phase, { text: 'Show a first marble run' });
    assert.deepEqual(same.place(api), { start: false }, phase);
    assert.equal(same.task(), null, 'nothing waits');
  }
});

test('keepWaiting: without a task there is nothing to keep', (t) => {
  const { repo, task } = typedOn(t, 'build');
  keepWaiting(repo.root, 'lab/x');
  assert.equal(task().waitsFor, 'lab/x');
  const empty = makeRepo(t, { kit: true });
  keepWaiting(empty.root, 'lab/x');
  assert.equal(pendingTask(empty.root), null);
});
