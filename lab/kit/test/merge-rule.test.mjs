// Which changes merge by themselves, and which wait for Connor's `merge`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { doorDecision, mergeRule, ruleFor } from '../files/.lab/lib/merge-rule.mjs';
import { makeRepo } from './helpers.mjs';

const ENFORCING = { gateMode: 'enforce', reviews: 'on', oneWayDoorGlobs: [] };
const rule = ({ typed = [], project = ENFORCING, lane = 'standard', paths = ['src/cart.ts'], doors = [] } = {}) =>
  mergeRule({ approvals: typed.map((kind) => ({ kind, value: kind })), project, lane, paths, doors });

// A critical change on a branch, whose commits and typed replies follow each other in time.
function critical(t, { project = ENFORCING } = {}) {
  const repo = makeRepo(t);
  const base = repo.git('rev-parse', 'HEAD');
  let now = Math.floor(Date.now() / 1000);
  const later = () => (now += 60);
  const approvals = [];
  const decisions = [];
  return {
    commit(files) {
      for (const [file, text] of Object.entries(files)) repo.write(file, text);
      repo.env.GIT_COMMITTER_DATE = `${later()} +0000`;
      repo.commit('a step');
    },
    merge: () => approvals.push({ kind: 'merge', value: 'merge', at: new Date(later() * 1000).toISOString() }),
    go: (path) => decisions.push(doorDecision(path)),
    // Which door still waits for his word, or null when the change merges by itself.
    waits: () => /not asked about \((.+)\)$/.exec(ruleFor({ root: repo.root, project, state: { base, approvals, decisions, lane: { effective: 'critical' } } }).why)?.[1] ?? null,
  };
}

test('a change merges by itself, also after Connor answered a stop in the session', () => {
  for (const lane of ['docs', 'quick', 'standard', 'critical']) assert.deepEqual(rule({ lane }), { auto: true }, lane);
  for (const kind of ['go', 'budget', 'diff-guard ok', 'main red ok', 'refute', 'one more review']) assert.deepEqual(rule({ typed: [kind] }), { auto: true }, kind);
});

test('lab, CI and Claude settings files need `gate change`, as the gate on GitHub does', () => {
  for (const path of ['.lab/project.json', '.github/workflows/ci.yml', '.claude/settings.json', 'CLAUDE.md']) {
    const held = rule({ lane: 'quick', paths: ['src/cart.ts', path] });
    assert.deepEqual([held.auto, held.reply], [false, 'gate change'], path);
    assert.match(held.why, /lab, CI or Claude settings files, and he was not asked/);
    assert.ok(held.why.includes(path), held.why);
    assert.deepEqual(rule({ lane: 'quick', typed: ['gate change'], paths: [path] }), { auto: true }, path);
    // The gate fails such a PR without that reply, so another one does not help.
    assert.equal(rule({ lane: 'quick', typed: ['merge'], paths: [path] }).reply, 'gate change', path);
  }
});

test('a one-way door that he was not asked about needs `merge`', (t) => {
  const door = { lane: 'critical', doors: ['src/server/auth.ts'] };
  assert.match(rule(door).why, /a one-way door that he was not asked about \(src\/server\/auth\.ts\)/);
  assert.equal(rule(door).reply, 'merge');
  assert.match(rule({ ...door, doors: ['a.ts', 'b.ts'] }).why, /\(a\.ts and 1 more\)/);
  assert.deepEqual(rule({ ...door, lane: 'standard' }), { auto: true });
  // The project's own list replaces the default one, as in the brief.
  const own = critical(t, { project: { ...ENFORCING, oneWayDoorGlobs: ['src/billing/**'] } });
  own.commit({ 'src/server/auth.ts': 'a\n' });
  assert.equal(own.waits(), null);
  own.commit({ 'src/billing/pay.ts': 'a\n' });
  assert.equal(own.waits(), 'src/billing/pay.ts');
});

test('`go` answers for the doors the brief named, and `merge` for those that were there when he typed it', (t) => {
  const { commit, merge, go, waits } = critical(t);
  commit({ 'src/server/auth.ts': 'a\n' });
  assert.equal(waits(), 'src/server/auth.ts');
  // His `go` was for another door, and then for this one, with the files that belong to it.
  go('.github/workflows/deploy.yml');
  assert.equal(waits(), 'src/server/auth.ts');
  go('src/server/auth.ts');
  assert.equal(waits(), null);
  commit({ 'src/server/auth.test.ts': 'b\n' });
  assert.equal(waits(), null);
  // A door that a later commit goes through is a new question, also after `merge`.
  commit({ 'wrangler.jsonc': '{}\n' });
  assert.equal(waits(), 'wrangler.jsonc');
  merge();
  assert.equal(waits(), null);
  commit({ 'src/cart.ts': 'c\n', 'migrations/0001_orders.sql': 'CREATE TABLE orders (id INTEGER);\n' });
  assert.equal(waits(), null, 'an ordinary fix, and a migration that only adds');
  // One that drops something is a door, whatever its marker says, and each of them is its own.
  const drop = (name) => `-- lab: destructive-ok not used any more\r\nDROP TABLE ${name};\r\n`;
  commit({ 'migrations/0002_drop_orders.sql': drop('orders') });
  assert.equal(waits(), 'migrations/0002_drop_orders.sql');
  merge();
  assert.equal(waits(), null);
  commit({ 'migrations/0003_drop_users.sql': drop('users') });
  assert.equal(waits(), 'migrations/0003_drop_users.sql');
});

test('`stop` holds a change until he types a reply that goes on', () => {
  for (const lane of ['docs', 'critical']) assert.deepEqual(rule({ lane, typed: ['go', 'stop'] }), { auto: false, reply: 'merge', why: 'he typed `stop`' });
  assert.equal(rule({ typed: ['merge', 'stop', 'lane'] }).auto, false, 'a raised lane does not take it back');
  for (const kind of ['merge', 'budget', 'one more review']) assert.deepEqual(rule({ typed: ['stop', kind] }), { auto: true }, kind);
  assert.equal(rule({ typed: ['stop'], paths: ['.lab/project.json'] }).reply, 'gate change');
  assert.deepEqual(rule({ typed: ['stop', 'gate change'], paths: ['.lab/project.json'] }), { auto: true });
});

test('a project on trial: only docs and quick changes go without a word', () => {
  for (const [settings, why] of [[{ reviews: 'off', gateMode: 'enforce' }, /reviews are off/], [{ reviews: 'on', gateMode: 'observe' }, /the gate only observes/]]) {
    const project = { ...ENFORCING, ...settings };
    for (const lane of ['docs', 'quick']) assert.deepEqual(rule({ project, lane }), { auto: true }, lane);
    for (const lane of ['standard', 'critical']) {
      assert.match(rule({ project, lane }).why, why);
      assert.equal(rule({ project, lane }).reply, 'merge');
      assert.deepEqual(rule({ project, lane, typed: ['merge'] }), { auto: true });
    }
  }
});
