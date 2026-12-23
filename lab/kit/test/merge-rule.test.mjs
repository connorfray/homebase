// Which changes merge by themselves, and which wait for Connor's `merge`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mergeRule } from '../files/.lab/lib/merge-rule.mjs';

const ENFORCING = { gateMode: 'enforce', reviews: 'on', oneWayDoorGlobs: [] };
const rule = ({ typed = [], project = ENFORCING, lane = 'standard', paths = ['src/cart.ts'] } = {}) =>
  mergeRule({ approvals: typed.map((kind) => ({ kind, value: kind })), project, lane, paths });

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

test('a one-way door that the brief did not predict needs `go`, or `merge`', () => {
  const door = { lane: 'critical', paths: ['src/cart.ts', 'src/server/auth.ts'] };
  assert.match(rule(door).why, /a one-way door the brief did not predict \(src\/server\/auth\.ts\)/);
  assert.equal(rule(door).reply, 'merge');
  for (const kind of ['go', 'merge']) assert.deepEqual(rule({ ...door, typed: [kind] }), { auto: true }, kind);
  // The project's own list replaces the default one, as in the brief.
  const project = { ...ENFORCING, oneWayDoorGlobs: ['src/billing/**'] };
  assert.deepEqual(rule({ ...door, project }), { auto: true });
  assert.match(rule({ project, lane: 'critical', paths: ['src/billing/a.ts', 'src/billing/b.ts'] }).why, /\(src\/billing\/a\.ts and 1 more\)/);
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
