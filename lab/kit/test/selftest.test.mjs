// The selftest: bait every check must refuse (PROTOCOL.md section 14).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { runSelftest, selftestLines } from '../files/.lab/lib/selftest.mjs';
import { makeRepo } from './helpers.mjs';

const readJson = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const rules = readJson('../files/.lab/rules.json');
const lanes = readJson('../files/.lab/lanes.json');
const schemas = { receipt: readJson('../files/.lab/schemas/receipt.schema.json') };
const missed = (overrides = {}) => runSelftest({ rules, lanes, schemas, ...overrides }).filter((r) => !r.caught).map((r) => `${r.part} ${r.bait.split(':')[0]}`);

test('with the kit as shipped, every bait is caught', () => {
  const results = runSelftest({ rules, lanes, schemas });
  assert.deepEqual(results.filter((r) => !r.caught), []);
  const parts = new Set(results.map((r) => r.part));
  for (const part of ['guard', 'diff-guard', 'secrets', 'lanes', 'receipt', 'gate']) assert.ok(parts.has(part), part);
  assert.ok(results.length >= 28);
  assert.deepEqual(selftestLines(results), [`lab selftest: ${results.length} of ${results.length} baits were caught.`]);
});

test('a removed guard rule shows up as bait that got through', () => {
  for (const id of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G12', 'G14']) {
    const without = { ...rules, rules: rules.rules.filter((rule) => rule.id !== id) };
    assert.deepEqual(missed({ rules: without }), [`guard ${id}`], id);
  }
  // A rule limited to a lane the session is not in is as good as removed.
  const narrowed = { ...rules, rules: rules.rules.map((rule) => (rule.id === 'G1' ? { ...rule, lanes: ['docs'] } : rule)) };
  assert.deepEqual(missed({ rules: narrowed }), ['guard G1']);
});

test('loosened lane rules show up too', () => {
  // The bait path names both auth and session, so both patterns must go for it to slip.
  const noAuth = { ...lanes, riskGlobs: lanes.riskGlobs.filter((glob) => !['**/*auth*', '**/*session*'].includes(glob)) };
  assert.deepEqual(missed({ lanes: noAuth }), ['lanes src/auth/session.ts']);
  const noMigrations = { ...lanes, riskGlobs: lanes.riskGlobs.filter((glob) => glob !== '**/migrations/**') };
  assert.deepEqual(missed({ lanes: noMigrations }), ['lanes db/migrations/0002.sql']);
  const noRisk = { ...lanes, riskGlobs: [] };
  assert.equal(missed({ lanes: noRisk }).filter((m) => m.startsWith('lanes ')).length, 5);
});

test('a receipt schema that accepts unknown keys is caught', () => {
  const open = JSON.parse(JSON.stringify(schemas.receipt));
  for (const form of open.anyOf) delete form.additionalProperties;
  assert.deepEqual(missed({ schemas: { receipt: open } }), ['receipt a receipt with a made-up key']);
});

test('the report names each bait that was not caught', () => {
  const without = { ...rules, rules: rules.rules.filter((rule) => rule.id !== 'G4') };
  const lines = selftestLines(runSelftest({ rules: without, lanes, schemas }));
  assert.match(lines[0], /^lab selftest: \d+ of \d+ baits were caught\.$/);
  assert.match(lines[1], /^- NOT CAUGHT guard: G4: gh pr merge 1 --squash \(allow\)$/);
  assert.match(lines.at(-1), /broken or was loosened/);
});

test('command line: green in an installed repository, red once a rule is taken out', (t) => {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.commit('install the kit');
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const lab = () => spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'selftest'], { cwd: repo.root, env, encoding: 'utf8' });
  const green = lab();
  assert.equal(green.status, 0, green.stdout + green.stderr);
  assert.match(green.stdout, /^lab selftest: \d+ of \d+ baits were caught\.\n$/);
  const file = path.join(repo.root, '.lab', 'rules.json');
  const loosened = JSON.parse(readFileSync(file, 'utf8'));
  loosened.rules = loosened.rules.filter((rule) => rule.id !== 'G5');
  repo.write('.lab/rules.json', JSON.stringify(loosened));
  const red = lab();
  assert.equal(red.status, 1);
  assert.match(red.stdout, /- NOT CAUGHT guard: G5: npx wrangler deploy/);
});
