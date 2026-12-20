// `lab check migrations`: the static D1 migrations check (PROTOCOL.md section 5).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { runChecks } from '../files/.lab/lib/checks.mjs';
import { destructive, isMigration, migrationNumber, migrationProblems, statements, unmarked } from '../files/.lab/lib/migrations.mjs';
import { makeRepo } from './helpers.mjs';

const lanes = JSON.parse(readFileSync(new URL('../files/.lab/lanes.json', import.meta.url), 'utf8'));
const DIR = 'apps/api/migrations';
const CREATE = 'CREATE TABLE orders (id INTEGER PRIMARY KEY, total INTEGER NOT NULL);\n';

test('which files are migrations, and their numbers', () => {
  for (const yes of ['migrations/0001_init.sql', 'apps/api/migrations/0002_orders.SQL']) assert.equal(isMigration(yes), true, yes);
  for (const no of ['migrations/README.md', 'apps/api/migrations/seed/data.sql', 'src/migrations.ts', 'schema.sql']) assert.equal(isMigration(no), false, no);
  assert.equal(migrationNumber('apps/api/migrations/0003_add_orders.sql'), 3);
  assert.equal(migrationNumber('migrations/12-fix.sql'), 12);
  assert.equal(migrationNumber('migrations/add_orders.sql'), null);
});

test('statements are split outside strings and comments, with their lines', () => {
  const sql = [
    '-- DROP TABLE in a comment; is not SQL',
    "INSERT INTO notes (text) VALUES ('do not DROP; this');",
    '/* DELETE FROM everything;',
    '   in a block comment */',
    'CREATE TABLE a (',
    '  id INTEGER',
    ');',
    "UPDATE a SET name = 'it''s; fine' WHERE id = 1",
  ].join('\n');
  const found = statements(sql);
  assert.deepEqual(found.map((s) => [s.line, s.endLine]), [[2, 2], [5, 7], [8, 8]]);
  assert.equal(found[0].text, "INSERT INTO notes (text) VALUES ('')");
  assert.equal(found[1].text, 'CREATE TABLE a ( id INTEGER )');
  assert.equal(found[2].text, "UPDATE a SET name = '' WHERE id = 1");
  assert.deepEqual(statements('  \n-- only a comment\n'), []);
});

test('what counts as destructive', () => {
  for (const [sql, why] of [
    ['DROP TABLE orders', 'DROP'],
    ['drop index if exists idx_orders', 'DROP'],
    ['ALTER TABLE orders DROP COLUMN total', 'DROP'],
    ['ALTER TABLE orders RENAME TO purchases', 'RENAME'],
    ['ALTER TABLE orders RENAME COLUMN total TO amount', 'RENAME'],
    ['DELETE FROM orders', 'DELETE without WHERE'],
    ['TRUNCATE TABLE orders', 'TRUNCATE'],
  ]) assert.equal(destructive(sql), why, sql);
  for (const sql of ['DELETE FROM orders WHERE id = 1', 'CREATE TABLE dropbox (id INTEGER)', 'ALTER TABLE orders ADD COLUMN renamed_at TEXT', "INSERT INTO log (text) VALUES ('')", 'CREATE INDEX idx ON orders (total)']) {
    assert.equal(destructive(sql), null, sql);
  }
});

test('a destructive statement needs the marker on its line or the line above, with a reason', () => {
  assert.deepEqual(unmarked(`${CREATE}DROP TABLE old_orders;\n`).map((s) => [s.line, s.why]), [[2, 'DROP']]);
  assert.deepEqual(unmarked(`${CREATE}-- lab: destructive-ok the table was never used\nDROP TABLE old_orders;\n`), []);
  assert.deepEqual(unmarked('DROP TABLE old_orders; -- lab: destructive-ok never used\n'), []);
  // A marker without a reason, or one further up, does not count.
  assert.equal(unmarked('-- lab: destructive-ok\nDROP TABLE old_orders;\n').length, 1);
  assert.equal(unmarked('-- lab: destructive-ok never used\n\nDROP TABLE old_orders;\n').length, 1);
  // One marker covers one statement.
  assert.deepEqual(unmarked('-- lab: destructive-ok never used\nDROP TABLE a;\nDROP TABLE b;\n').map((s) => s.line), [3]);
  assert.deepEqual(unmarked('DROP TABLE a; -- lab: destructive-ok never used\nDROP TABLE b;\n').map((s) => s.line), [2], 'a trailing marker does not reach the next line');
  assert.deepEqual(unmarked("INSERT INTO notes (text) VALUES ('DROP TABLE a');\n"), []);
});

const check = ({ base = [], head, changed, sql = {} }) =>
  migrationProblems({ changed: changed.map((path) => ({ path })), baseFiles: base, headFiles: head, read: (path) => sql[path] ?? CREATE });

test('a new migration after the old ones passes', () => {
  assert.deepEqual(check({ base: [`${DIR}/0001_init.sql`], head: [`${DIR}/0001_init.sql`, `${DIR}/0002_orders.sql`], changed: [`${DIR}/0002_orders.sql`] }), []);
  assert.deepEqual(check({ head: [`${DIR}/0001_init.sql`], changed: [`${DIR}/0001_init.sql`] }), [], 'the first migration');
  assert.deepEqual(check({ head: ['src/x.ts'], changed: ['src/x.ts'] }), []);
});

test('an old migration is not edited or removed', () => {
  const old = `${DIR}/0001_init.sql`;
  assert.match(check({ base: [old], head: [old], changed: [old] })[0], /0001_init\.sql is already on the base: a migration that may have run is not edited\. Add a new migration instead/);
  assert.match(check({ base: [old], head: [], changed: [old] })[0], /a migration that may have run is not removed/);
});

test('numbers have no gap and no repeat, and a new one is not slipped in before old ones', () => {
  const [one, two] = [`${DIR}/0001_init.sql`, `${DIR}/0002_orders.sql`];
  assert.deepEqual(check({ base: [one], head: [one, `${DIR}/0003_skip.sql`], changed: [`${DIR}/0003_skip.sql`] }), [`${DIR}: the numbers jump from 1 to 3`]);
  assert.deepEqual(check({ base: [one, two], head: [one, two, `${DIR}/0002_again.sql`], changed: [`${DIR}/0002_again.sql`] }), [`${DIR}/0002_orders.sql repeats the number of 0002_again.sql`]);
  assert.deepEqual(check({ base: [one], head: [one, `${DIR}/orders.sql`], changed: [`${DIR}/orders.sql`] }), [`${DIR}/orders.sql does not start with a number`]);
  const early = check({ base: [two, `${DIR}/0003_c.sql`], head: [`${DIR}/0001_early.sql`, two, `${DIR}/0003_c.sql`], changed: [`${DIR}/0001_early.sql`] });
  assert.match(early[0], /0001_early\.sql is numbered before 3, which is already on the base/);
  // Another folder's numbers are its own.
  assert.deepEqual(check({ base: [one], head: [one, 'apps/web/migrations/0001_init.sql'], changed: ['apps/web/migrations/0001_init.sql'] }), []);
});

test('destructive statements are read only in the migrations a change adds', () => {
  const [one, two] = [`${DIR}/0001_init.sql`, `${DIR}/0002_drop.sql`];
  const problems = check({ base: [one], head: [one, two], changed: [two], sql: { [two]: `${CREATE}\r\nDELETE FROM orders;\r\nALTER TABLE orders RENAME TO purchases;\r\n` } });
  assert.deepEqual(problems, [
    `${two}:3 DELETE without WHERE needs \`-- lab: destructive-ok <reason>\` on the line above`,
    `${two}:4 RENAME needs \`-- lab: destructive-ok <reason>\` on the line above`,
  ]);
});

test('lab check runs it on a change that touches a migration', (t) => {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\n');
  repo.write(`${DIR}/0001_init.sql`, CREATE);
  const base = repo.commit('base');
  const project = { commands: { typecheck: 'node -e ""', unit: 'node -e ""', build: 'node -e ""' }, extraRiskGlobs: [], oneWayDoorGlobs: [], trustBoundaryGlobs: [], contractGlobs: [], ignoreForSize: [] };
  const run = () => runChecks({ root: repo.root, lanes, project, state: { base, approvals: [], lane: { effective: 'quick' } } });
  const found = () => run().checks.find((c) => c.name === 'migrations-static');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/x.ts', 'export const x = 1;\n');
  repo.commit('no migration');
  assert.equal(found(), undefined);
  repo.write(`${DIR}/0002_orders.sql`, 'CREATE TABLE lines (id INTEGER PRIMARY KEY);\n');
  repo.commit('add a migration');
  assert.equal(found().exit, 0);
  repo.write(`${DIR}/0003_drop.sql`, 'DROP TABLE lines;\n');
  repo.commit('drop it');
  const dropped = run();
  assert.equal(dropped.checks.find((c) => c.name === 'migrations-static').exit, 1);
  assert.ok(dropped.lines.some((line) => line.startsWith(`- migrations-static: FAIL (${DIR}/0003_drop.sql:1 DROP needs`)), dropped.lines.join('\n'));
  repo.write(`${DIR}/0003_drop.sql`, '-- lab: destructive-ok lines was replaced by order_lines\nDROP TABLE lines;\n');
  repo.commit('say why');
  assert.equal(found().exit, 0);
});
