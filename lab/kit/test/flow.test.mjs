// `lab next`, `lab brief` and `lab note`, through the command line in a real repository.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { briefPath, checkBrief, looksLikeFix } from '../files/.lab/lib/brief.mjs';
import { clipChecks, hasHandoff, MAX_LINES, PHASES, readNotes } from '../files/.lab/lib/flow.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { loadSchema, readState, updateState, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const lanes = JSON.parse(readFileSync(new URL('../files/.lab/lanes.json', import.meta.url), 'utf8'));
const SHA256 = 'b'.repeat(64);
const ISO = '2026-12-19T17:31:36Z';
const project = {
  commands: {}, extraRiskGlobs: [], oneWayDoorGlobs: [], trustBoundaryGlobs: [], contractGlobs: [], ignoreForSize: [],
  regressionDir: 'test/regression', githubPlan: 'pro', gateMode: 'observe', reviews: 'off',
  outsideReview: { providers: [], tiers: [], mode: 'off', spotRate: 0 },
  budgets: {
    docs: { targetUsd: 0.4, ceilingUsd: 1.5 }, quick: { targetUsd: 0.85, ceilingUsd: 3 },
    standard: { targetUsd: 3.55, ceilingUsd: 10 }, critical: { targetUsd: 7.7, ceilingUsd: 22 },
  },
  deploy: { mode: 'none' },
};

// A repository with a change at the brief step.
function change(t, { task = 'add a dark mode switch to settings', phase = 'brief', extra = {} } = {}) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n');
  repo.write('.lab/project.json', `${JSON.stringify(project)}\n`);
  const base = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  writeState(repo.root, 'lab/x', {
    base,
    phase,
    lane: { predicted: 'docs', computed: null, labeled: null, raised: null, effective: 'docs', reasons: [] },
    task: { text: task, promptSha256: SHA256 },
    approvals: [], decisions: [], checks: [], acceptance: [], reviews: [],
    meter: { reliable: false, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: 1.5, prSpendUsd: 0, raisesUsd: [] },
    canaries: {}, outsideText: [],
    ...extra,
  });
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const lab = (...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], { cwd: repo.root, env, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr, lines: result.stdout.trimEnd().split('\n') };
  };
  const state = () => readState(repo.root, 'lab/x');
  return { repo, lab, state, file: briefPath(repo.root, 'lab/x') };
}

// Fills in the brief the script made.
function fill(file, { paths = ['src/settings/DarkMode.tsx', 'src/settings/DarkMode.test.tsx'], lines = 80, regression = null, append = '' } = {}) {
  let text = readFileSync(file, 'utf8');
  text = text
    .replace('## Goal\n\nTODO', '## Goal\n\nA switch in settings that turns dark mode on and off.')
    .replace(/- TODO: `<command that fails today>` \(evidence: test\)/, '- The switch toggles the theme: `npx vitest run src/settings/DarkMode.test.tsx` (evidence: test)')
    .replace('The highest level that works.\n\nTODO', 'The highest level that works.\n\nThe settings page component.')
    .replace('## Out of scope\n\nTODO', '## Out of scope\n\nA system-theme option.')
    .replace('Paths:\n- TODO', `Paths:\n${paths.map((p) => `- ${p}`).join('\n')}`)
    .replace('Counted lines: TODO', `Counted lines: ${lines}`);
  if (regression !== null) text = text.replace(/(Otherwise "not a fix"\.\n\n)(TODO|not a fix)/, `$1${regression}`);
  writeFileSync(file, text + append);
  return text + append;
}

test('next at the brief step: makes the brief and says what is still open, in at most 15 lines', (t) => {
  const { lab, file } = change(t);
  const step = lab('next');
  assert.equal(step.code, 0, step.err);
  assert.match(step.lines[0], /^Step 2, brief\. Fill in \.lab\/work\/lab\/x\/brief\.md\./);
  assert.match(step.out, /Then run `npm run lab -- brief --check`\./);
  assert.match(step.out, /Still open:\n- "Goal" is not filled in/);
  assert.ok(step.lines.length <= MAX_LINES);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /<owner-words>\nadd a dark mode switch to settings\n<\/owner-words>/);
  assert.match(text, /Branch: lab\/x\n/);
  assert.match(text, /Otherwise "not a fix"\.\n\nnot a fix\n/);
  assert.match(text, /lessons: unavailable/);
  // Running it again does not overwrite what the lead wrote.
  writeFileSync(file, text.replace('## Goal\n\nTODO', '## Goal\n\nMine.'));
  lab('next');
  assert.match(readFileSync(file, 'utf8'), /## Goal\n\nMine\./);
});

test('brief --check refuses an unfinished brief and moves a finished one on to build', (t) => {
  const { lab, state, file } = change(t);
  lab('brief');
  const open = lab('brief', '--check');
  assert.equal(open.code, 1);
  assert.match(open.out, /^The brief is not complete:\n/);
  for (const part of ['"Goal" is not filled in', '"Test seam" is not filled in', '"Out of scope" is not filled in', 'no predicted paths', '"Counted lines" is not a number']) {
    assert.ok(open.out.includes(part), part);
  }
  assert.equal(state().phase, 'brief');

  fill(file);
  const done = lab('brief', '--check');
  assert.equal(done.code, 0, done.out + done.err);
  assert.match(done.lines[0], /^Brief complete\. Predicted lane: quick \(2 paths, 80 lines\)\.$/);
  assert.match(done.lines[1], /^Step 4, build \(lane quick\)\. Make the smallest change/);
  const after = state();
  assert.deepEqual([after.phase, after.lane.predicted, after.lane.effective, after.budget.ceilingUsd], ['build', 'quick', 'quick', 3]);
  assert.deepEqual(validate(loadSchema('state'), after), []);
});

test("the brief must keep Connor's words, the rule line and real acceptance checks", (t) => {
  const { lab, file } = change(t);
  lab('brief');
  const good = fill(file);
  const problemsOf = (text) => checkBrief(text, { task: 'add a dark mode switch to settings', lanes, project }).problems;
  assert.deepEqual(problemsOf(good), []);
  assert.deepEqual(problemsOf(good.replace(/\n/g, '\r\n')), [], 'a CRLF file reads the same');
  assert.match(problemsOf(good.replace('add a dark mode switch to settings\n</owner-words>', 'add a dark mode switch and refactor the settings page\n</owner-words>')).join('\n'), /Connor's words were changed/);
  assert.match(problemsOf(good.replace('no unrequested refactors.', 'refactor freely.')).join('\n'), /smallest-change rule line is missing/);
  assert.match(problemsOf(good.replace(' (evidence: test)', '')).join('\n'), /without "evidence: live run \| test \| type check \| none"/);
  assert.match(problemsOf(good.replace('`npx vitest run src/settings/DarkMode.test.tsx`', 'run the tests')).join('\n'), /without a verify-by command in backticks/);
  assert.match(problemsOf(good.replace(/- The switch toggles.*\n/, '')).join('\n'), /not filled in|no acceptance check/);
  assert.match(problemsOf(good.replace('- src/settings/DarkMode.tsx', '- ../outside.ts')).join('\n'), /a predicted path cannot be read/);
});

test('a task that reads as a bug fix needs a named regression test, unless Connor says `not a fix`', (t) => {
  for (const words of ['fix the cart total', 'the login page is broken', 'Checkout crashes on empty carts', "search doesn't work", 'wrong total in the cart']) {
    assert.equal(looksLikeFix(words), true, words);
  }
  for (const words of ['add a dark mode switch', 'rename the prefix helper', 'add a suffix option']) {
    assert.equal(looksLikeFix(words), false, words);
  }
  const { lab, state, repo, file } = change(t, { task: 'fix the cart total' });
  lab('brief');
  assert.match(readFileSync(file, 'utf8'), /Otherwise "not a fix"\.\n\nTODO\n/);
  fill(file, { regression: 'not a fix' });
  assert.match(lab('brief', '--check').out, /reads as a bug fix: name the test that fails on the old code/);
  updateState(repo.root, 'lab/x', (s) => {
    s.approvals.push({ kind: 'not a fix', value: 'not a fix', promptSha256: SHA256, at: ISO });
  });
  assert.equal(lab('brief', '--check').code, 0);
  assert.equal(state().phase, 'build');
});

test('a one-way door needs an approach, a rollback and Connor\'s `go` before building', (t) => {
  const { lab, state, repo, file } = change(t);
  lab('brief');
  fill(file, { paths: ['src/auth/session.ts', 'src/auth/session.test.ts'] });
  const missing = lab('brief', '--check');
  assert.equal(missing.code, 1);
  assert.match(missing.out, /a one-way door needs an "## Approach" section/);
  assert.match(missing.out, /a one-way door needs a "## Rollback" section/);
  fill(file, { paths: ['src/auth/session.ts'], append: `\n## Approach\n\n${'line\n'.repeat(11)}\n## Rollback\n\nRevert the PR.\n` });
  assert.match(lab('brief', '--check').out, /the approach is over 10 lines/);
  writeFileSync(file, readFileSync(file, 'utf8').replace('line\n'.repeat(11), 'Rotate session ids on login.\n'));

  const card = lab('brief', '--check');
  assert.equal(card.code, 0, card.out);
  assert.match(card.out, /Predicted lane: critical/);
  assert.match(card.out, /NEEDS CONNOR: this change goes through a one-way door\./);
  assert.match(card.out, /Reply with one of these, as your whole message: `go`, `stop`/);
  let now = state();
  assert.deepEqual([now.phase, now.pendingCard, now.budget.ceilingUsd], ['door', { id: 'one-way-door', replies: ['go', 'stop'] }, 22]);
  // Asking again does not get past it.
  assert.match(lab('next').out, /^NEEDS CONNOR: this change goes through a one-way door\./);
  assert.equal(state().phase, 'door');
  // A `go` recorded before the card was closed does not count either.
  updateState(repo.root, 'lab/x', (s) => {
    s.approvals.push({ kind: 'go', value: 'go', promptSha256: SHA256, at: ISO });
  });
  assert.match(lab('next').out, /^NEEDS CONNOR/);
  // The prompt hook closes the card when Connor answers it.
  updateState(repo.root, 'lab/x', (s) => {
    delete s.pendingCard;
  });
  assert.match(lab('next').out, /^Step 4, build \(lane critical\)\./);
  now = state();
  assert.equal(now.phase, 'build');
  // What he said `go` to stays on record, whatever happens to the brief after it.
  assert.deepEqual(now.decisions.map((decision) => [decision.class, decision.choice]), [['one-way-door', 'src/auth/session.ts'], ['one-way-door', 'src/auth/session.test.ts']]);
  assert.deepEqual(validate(loadSchema('state'), now), []);
});

test('a red main waits for `main red ok`, then goes on to the brief', (t) => {
  const { lab, state, repo } = change(t, { phase: 'red-main', extra: { pendingCard: { id: 'red-main', replies: ['main red ok <reason>', 'stop'] } } });
  const card = lab('next');
  assert.match(card.out, /^NEEDS CONNOR: main is red\.\n/);
  assert.match(card.out, /`main red ok <reason>`, `stop`/);
  assert.equal(state().phase, 'red-main');
  updateState(repo.root, 'lab/x', (s) => {
    s.approvals.push({ kind: 'main red ok', value: 'main red ok this is the fix', promptSha256: SHA256, at: ISO });
    delete s.pendingCard;
  });
  assert.match(lab('next').out, /^Step 2, brief\./);
  assert.equal(state().phase, 'brief');
});

test('the build step says what to do next from what is on disk', (t) => {
  const { lab, repo } = change(t, { phase: 'build' });
  assert.match(lab('next').out, /Write the failing test first, then the change\. Commit on this branch\./);
  repo.write('src/a.ts', 'export const a = 1;\n');
  assert.match(lab('next').out, /Commit your work on this branch: the checks run on a committed tree\./);
  repo.commit('add a');
  const committed = lab('next');
  assert.doesNotMatch(committed.out, /Write the failing test first|Commit your work/);
  assert.match(committed.out, /When the change is committed, run `npm run lab -- check`\./);
});

test('next stops at a budget that is used up, and says how Connor goes on', (t) => {
  const spent = { budget: { ceilingUsd: 1.5, prSpendUsd: 1.62, raisesUsd: [] } };
  const { lab, state, repo } = change(t, { phase: 'build', extra: spent });
  const pause = lab('next');
  assert.match(pause.out, /^NEEDS CONNOR: the budget of this change is used up\.\nSpent: \$1\.62 of \$1\.50, an estimate at list prices\. The change is at step build\./);
  assert.match(pause.lines.at(-1), /^Reply with one of these, as your whole message: `budget \+<N>`, `stop`$/);
  assert.ok(pause.lines.length <= MAX_LINES);
  assert.deepEqual(state().pendingCard, { id: 'guard-G13', replies: ['budget +<N>', 'stop'] });
  updateState(repo.root, 'lab/x', (s) => {
    s.budget.raisesUsd.push(2);
    delete s.pendingCard;
  });
  assert.match(lab('next').out, /^Step 4, build/);
  // A PR that is out waits for CI, not for money.
  updateState(repo.root, 'lab/x', (s) => Object.assign(s, spent, { phase: 'ci' }));
  assert.match(lab('next').out, /^The PR is ready and CI is running\./);
});

test("a step's question can still be answered after another card took its place", (t) => {
  for (const [phase, id, reply] of [['door', 'one-way-door', 'go'], ['red-main', 'red-main', 'main red ok <reason>']]) {
    // The guard's own card, say for a protected file, was answered: no card is left.
    const { lab, state, repo } = change(t, { phase });
    assert.match(lab('next').out, /^NEEDS CONNOR: /);
    assert.deepEqual(state().pendingCard, { id, replies: [reply, 'stop'] }, phase);
    // A pause leaves the question alone.
    updateState(repo.root, 'lab/x', (s) => {
      s.budget.prSpendUsd = 9;
    });
    assert.match(lab('next').out, /^NEEDS CONNOR: the budget of this change is used up\./);
    assert.equal(state().pendingCard.id, id);
  }
});

test('a change that is ready asks for `merge` where he was never asked, and else goes on to the PR', (t) => {
  const { repo, lab, state } = change(t, { phase: 'receipt' });
  repo.write('src/cart.ts', 'export const total = () => 6;\n');
  repo.commit('Add the cart total');
  const passed = () => updateState(repo.root, 'lab/x', (s) => {
    s.checks = [{ name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0, testsRun: 4, skipped: 0, tree: repo.git('rev-parse', 'HEAD^{tree}'), flaky: false }];
  });
  passed();
  // This project is on trial (reviews off): a docs change goes, a standard one waits.
  assert.match(lab('next').out, /^Step 8, receipt \(lane docs\)\. The checks are done\.\n[^]*It opens the PR with its receipt and sets it to merge by itself once its checks are green\./);
  updateState(repo.root, 'lab/x', (s) => { s.lane.effective = 'standard'; });
  const card = lab('next');
  assert.equal(card.lines[0], 'NEEDS CONNOR: this change is ready, and waits for his OK to merge: the lab is on trial here (reviews are off), and this is a standard change.');
  assert.match(card.out, /Reply with one of these, as your whole message: `merge`, `stop`\n$/);
  assert.deepEqual(state().pendingCard, { id: 'merge', replies: ['merge', 'stop'] });
  const say = (text) => spawnSync(process.execPath, [path.join(repo.root, '.lab', 'hooks', 'prompt.mjs')], { cwd: repo.root, env: repo.env, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: text, session_id: 's', cwd: repo.root }) });
  say('merge it please');
  assert.equal(state().approvals.length, 0, 'only the whole reply counts');
  say('merge');
  assert.deepEqual([state().approvals.map((approval) => approval.kind), state().pendingCard], [['merge'], undefined]);
  assert.match(lab('next').out, /^Step 8, receipt \(lane standard\)\./);
  // One word for the change: a fix after it does not ask again.
  repo.write('src/cart.ts', 'export const total = () => 7;\n');
  repo.commit('Fix the total');
  passed();
  assert.match(lab('next').out, /^Step 8, receipt \(lane standard\)\./);
  // A settings file that he never agreed to is asked about in any lane.
  updateState(repo.root, 'lab/x', (s) => { s.lane.effective = 'docs'; s.approvals = []; });
  repo.write('.lab/project.json', `${JSON.stringify({ ...project, checkTimeoutMinutes: 5 })}\n`);
  repo.commit('Change a setting');
  passed();
  const settings = lab('next');
  assert.match(settings.lines[0], /waits for his OK to merge: it changes lab, CI or Claude settings files, and he was not asked \(\.lab\/project\.json\)\.$/);
  // The gate on GitHub wants this very reply, so this is the one the card offers.
  assert.match(settings.out, /Reply with one of these, as your whole message: `gate change`, `stop`\n$/);
  say('merge');
  assert.equal(state().approvals.length, 0);
  say('gate change');
  assert.match(lab('next').out, /^Step 8, receipt \(lane docs\)\./);
});

test('a card whose question has settled itself does not hold the PR', (t) => {
  const { repo, lab, state } = change(t, { phase: 'receipt' });
  repo.write('src/cart.ts', 'export const total = () => 6;\n');
  repo.commit('Add the cart total');
  updateState(repo.root, 'lab/x', (s) => {
    s.checks = [{ name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0, testsRun: 4, skipped: 0, tree: repo.git('rev-parse', 'HEAD^{tree}'), flaky: false }];
    // The lead took out what Connor was asked about.
    s.pendingCard = { id: 'review-rounds', replies: ['one more review', 'stop'] };
  });
  assert.match(lab('receipt').out, /a card is waiting for Connor: run `npm run lab -- next`/);
  assert.match(lab('next').out, /^Step 8, receipt/);
  assert.equal(state().pendingCard, undefined);
  assert.equal(lab('receipt').code, 0);
});

test('note: plain notes and handoff notes for the current head', (t) => {
  const { lab, repo } = change(t, { phase: 'build' });
  assert.equal(lab('note', 'tried a CSS variable;\n  it flickered on load').out, 'Note saved.\n');
  assert.equal(hasHandoff(repo.root, 'lab/x'), false);
  assert.equal(lab('note', '--handoff', 'done: switch. in progress: tests. next: lab check').out, 'Handoff note saved for this head.\n');
  assert.equal(hasHandoff(repo.root, 'lab/x'), true);
  const notes = readNotes(repo.root, 'lab/x').trimEnd().split('\n');
  assert.equal(notes.length, 2);
  assert.match(notes[0], /^- \d{4}-\d\d-\d\dT[\d:.]+Z tried a CSS variable; it flickered on load$/);
  assert.match(notes[1], /^- \S+ \[handoff [0-9a-f]{40}\] done: switch\./);
  // A new commit: the handoff note is for an older head.
  repo.write('src/a.ts', 'x\n');
  repo.commit('more');
  assert.equal(hasHandoff(repo.root, 'lab/x'), false);
  assert.equal(lab('note').code, 2);
  assert.equal(lab('note', '   ').code, 1);
  assert.equal(lab('note', 'a', 'b').code, 2);
});

test('commands that need a change say so, and a step not built yet is named as such', (t) => {
  const { lab, repo } = change(t, { phase: 'made-up' });
  assert.deepEqual(PHASES.slice(0, 5), ['red-main', 'brief', 'door', 'build', 'check']);
  assert.match(lab('next').out, /^NEEDS CONNOR: the state names a step this kit does not know \("made-up"\)\./);
  repo.git('switch', '-q', 'main');
  assert.equal(lab('brief').code, 1);
  assert.match(lab('brief').err, /no change is in progress on this branch/);
  assert.equal(lab('note', 'x').code, 1);
  assert.match(lab('help').out, /Commands: size, gate, start, next, brief, note/);
});

test('a long check run shows what failed first, and the checks that passed on one line', () => {
  const first = 'Checks for lane critical, on tree 0123456789ab:';
  const passed = ['secrets', 'typecheck', 'lint', 'depcruise', 'build', 'migrations'].map((name) => `- ${name}: pass`);
  const short = [first, ...passed, '- unit: pass (9 tests, 1 skipped)', '- ratchet: FAIL (unit: 8 tests, down from 9 on the base)'];
  assert.deepEqual(clipChecks(short), short, 'as it came, while it fits');
  const guard = ["- diff-guard: FAIL (skip needs Connor's decision)", "    skip: src/a.test.ts:3 it.skip('adds')"];
  const kept = ['- gitleaks: not installed here', '- e2e: pass, flaky: failed once and passed on a rerun (4 tests, 0 skipped)', '- ratchet: pass (unit 8)', '  Connor allowed deleted-test: unit: 8 tests, down from 9 on the base'];
  const asked = ['- acceptance A1 (it adds): VERIFIED, by red-green test', '- acceptance A2 (it opens): INCONCLUSIVE (a live run is for Connor to see)', '- acceptance A3 (it saves): NOT VERIFIED (`npx vitest run` fails)'];
  const long = [first, kept[0], ...passed, ...guard, '- unit: pass (9 tests, 1 skipped)', '- types: UNMAPPED (map it)', ...kept.slice(1), ...asked];
  assert.ok(long.length > MAX_LINES);
  assert.deepEqual(clipChecks(long), [first, ...guard, '- types: UNMAPPED (map it)', asked[1], asked[2], '- 7 checks: pass', ...kept, asked[0]]);
  // What still does not fit is cut at the end, never what failed.
  const failing = Array.from({ length: 5 }, (_, i) => [`- c${i}: FAIL (exit 1)`, '    why', '    where']).flat();
  const cut = clipChecks([first, ...passed, ...failing.slice(0, 12), ...kept]);
  assert.deepEqual([cut.length, cut.slice(1, 13), cut[13], cut[14]], [MAX_LINES, failing.slice(0, 12), '- 6 checks: pass', '(and 4 more lines)']);
  assert.equal(clipChecks([first, ...failing, ...passed]).at(-1), '(and 3 more lines)');
});
