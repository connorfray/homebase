// The seed files a project starts with, and components.json (PROTOCOL.md sections 5, 6,
// 11, 12 and 14).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { DEFAULT_DOOR_GLOBS } from '../files/.lab/lib/brief.mjs';
import { globToRegExp } from '../files/.lab/lib/glob.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const readJson = (file) => JSON.parse(read(file));
const schema = (name) => readJson(`../files/.lab/schemas/${name}.schema.json`);
const lineCount = (text) => text.trimEnd().split('\n').length;

test('the seeded project.json fits its schema and starts an existing repo cautiously', () => {
  const project = readJson('../seed/.lab/project.json');
  assert.deepEqual(validate(schema('project'), project), []);
  // An existing repo starts with reviews off and the gate observing (section 2, "Modes").
  assert.deepEqual([project.reviews, project.gateMode], ['off', 'observe']);
  assert.deepEqual(project.commands, {}, 'the installer proposes each command; nothing is mapped by default');
  assert.deepEqual(project.outsideReview, { providers: [], tiers: [], mode: 'off', spotRate: 0 });
  // The budgets are the targets and ceilings of section 2.
  assert.deepEqual(project.budgets, {
    docs: { targetUsd: 0.4, ceilingUsd: 1.5 },
    quick: { targetUsd: 0.85, ceilingUsd: 3 },
    standard: { targetUsd: 3.55, ceilingUsd: 10 },
    critical: { targetUsd: 7.7, ceilingUsd: 22 },
  });
  assert.deepEqual(project.oneWayDoorGlobs, DEFAULT_DOOR_GLOBS);
  for (const glob of [...project.oneWayDoorGlobs, ...project.extraRiskGlobs]) assert.doesNotThrow(() => globToRegExp(glob), glob);
});

test('the seeded quarantine list is empty and fits its schema', () => {
  assert.deepEqual(readJson('../seed/.lab/quarantine.json'), []);
  assert.deepEqual(validate(schema('quarantine'), []), []);
});

test('every architecture rule sets severity "error"', () => {
  // A rule without a severity exits 0 on a violation, so each must say "error".
  const require = createRequire(import.meta.url);
  const config = require('../seed/.dependency-cruiser.cjs');
  assert.deepEqual(config.forbidden.map((rule) => rule.name), ['no-circular', 'no-app-to-app', 'no-react-in-worker', 'no-worker-runtime-in-browser']);
  for (const rule of config.forbidden) {
    assert.equal(rule.severity, 'error', rule.name);
    assert.ok(rule.comment.length > 10, rule.name);
    assert.ok(rule.from && rule.to, rule.name);
  }
  assert.deepEqual(config.forbidden[0].to, { circular: true });
  // The patterns are regular expressions dependency-cruiser compiles: they must compile.
  for (const rule of config.forbidden) {
    for (const part of [rule.from, rule.to]) {
      for (const key of ['path', 'pathNot']) {
        if (typeof part[key] === 'string') assert.doesNotThrow(() => new RegExp(part[key].replace('$1', 'x')), `${rule.name} ${key}`);
      }
    }
  }
  const app = new RegExp(config.forbidden[1].from.path);
  assert.equal(app.exec('apps/web/src/a.ts')[1], 'web');
  assert.equal(new RegExp(config.forbidden[1].to.pathNot.replace('$1', 'web')).test('apps/api/src/b.ts'), false);
  const worker = new RegExp(config.forbidden[2].from.path);
  assert.ok(worker.test('apps/api/worker/index.ts') && worker.test('workers/cron.ts') && !worker.test('apps/web/src/networker.ts'));
});

test('the notebook pages stay inside their budgets and say that code wins', () => {
  const index = read('../seed/docs/lab/index.md');
  assert.ok(lineCount(index) <= 150 && index.length <= 8 * 1024);
  assert.match(index, /if a page and the code disagree, the code wins/);
  assert.match(index, /Read this index, then at most three pages\./);
  for (const page of ['glossary', 'pitfalls', 'standards']) assert.ok(index.includes(`(${page}.md)`), page);
  assert.ok(lineCount(read('../seed/docs/lab/glossary.md')) <= 150);
  assert.ok(lineCount(read('../seed/docs/lab/standards.md')) <= 150);
  const pitfalls = read('../seed/docs/lab/pitfalls.md');
  assert.ok(lineCount(pitfalls) <= 250);
  for (const field of ['rule:', 'enforced_by:', 'cites:']) assert.ok(pitfalls.includes(field), field);
  // A scope finding is a P2 category in the standards (section 9).
  assert.match(read('../seed/docs/lab/standards.md'), /P2 finding with category `scope`/);
  // No page imports another: notebook pages are never @imported.
  for (const page of ['index', 'glossary', 'pitfalls', 'standards']) {
    assert.doesNotMatch(read(`../seed/docs/lab/${page}.md`), /(^|\s)@[\w./-]+\.md/, page);
  }
});

test('the first decision record is accepted and at most 60 lines', () => {
  const adr = read('../seed/docs/lab/decisions/0001-adopt-lab.md');
  assert.match(adr, /^---\nstatus: accepted\n---\n/);
  assert.ok(lineCount(adr) <= 60);
  for (const heading of ['## Context', '## Decision', '## Consequences']) assert.ok(adr.includes(heading), heading);
});

test('components.json fits its schema and carries Connor\'s two working defaults', () => {
  const components = readJson('../components.json');
  assert.deepEqual(validate(schema('components'), components), []);
  assert.deepEqual([components.valuePerCatchUsd, components.valuePerMinuteUsd], [10, 0.5]);
  const ids = components.parts.map((part) => part.id);
  assert.equal(new Set(ids).size, ids.length, 'each part is listed once');
  const safety = components.parts.filter((part) => part.kind === 'safety').map((part) => part.id);
  for (const id of ['guard', 'gate', 'diff-guard', 'secrets']) assert.ok(safety.includes(id), id);
  for (const id of ['lanes', 'brief', 'checks', 'review-seat-1', 'review-seat-2', 'scout', 'stop-nudge']) assert.ok(ids.includes(id), id);
  for (const part of components.parts) {
    assert.ok(part.hypothesis.length > 20 && part.metric.length > 10, part.id);
  }
});
