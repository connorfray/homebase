import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { assertValid, openObjects, validate } from '../files/.lab/lib/schema.mjs';

const schemaDir = new URL('../files/.lab/schemas/', import.meta.url);
const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));
const schema = (name) => readJson(new URL(`${name}.schema.json`, schemaDir));
const messages = (s, value) => validate(s, value).map((e) => `${e.path}: ${e.message}`);

const SHA = 'a'.repeat(40);
const SHA256 = 'b'.repeat(64);
const ISO = '2026-12-19T17:31:36Z';

test('validator: types, including integer and non-finite numbers', () => {
  assert.deepEqual(validate({ type: 'integer' }, 3), []);
  assert.equal(validate({ type: 'integer' }, 3.5).length, 1);
  assert.equal(validate({ type: 'number' }, Number.NaN).length, 1);
  assert.equal(validate({ type: 'string' }, null).length, 1);
  assert.deepEqual(validate({ type: ['string', 'null'] }, null), []);
  assert.equal(validate({ type: 'object' }, []).length, 1);
  assert.equal(validate({ type: 'array' }, {}).length, 1);
});

test('validator: unknown keys fail when additionalProperties is false', () => {
  const s = {
    type: 'object',
    properties: { a: { type: 'string' } },
    required: ['a'],
    additionalProperties: false,
  };
  assert.deepEqual(validate(s, { a: 'x' }), []);
  assert.deepEqual(messages(s, { a: 'x', b: 1 }), ['/: unknown key "b"']);
  assert.deepEqual(messages(s, {}), ['/: missing key "a"']);
});

test('validator: maps, arrays, enums, patterns and ranges', () => {
  const s = {
    type: 'object',
    additionalProperties: { type: 'array', items: { enum: ['x', 'y'] }, minItems: 1, maxItems: 2 },
  };
  assert.deepEqual(validate(s, { k: ['x', 'y'] }), []);
  assert.deepEqual(messages(s, { k: ['x', 'z'] }), ['/k/1: expected one of ["x","y"]']);
  assert.equal(validate(s, { k: [] }).length, 1);
  assert.equal(validate(s, { k: ['x', 'x', 'x'] }).length, 1);
  assert.equal(validate({ type: 'string', pattern: '^a+$' }, 'aab').length, 1);
  assert.equal(validate({ type: 'string', maxLength: 2 }, 'abc').length, 1);
  assert.equal(validate({ type: 'string', minLength: 2 }, 'a').length, 1);
  assert.equal(validate({ type: 'number', minimum: 0, maximum: 1 }, 2).length, 1);
  assert.equal(validate({ const: 'v1' }, 'v2').length, 1);
  assert.deepEqual(validate({ anyOf: [{ type: 'string' }, { type: 'null' }] }, null), []);
  assert.equal(validate({ anyOf: [{ type: 'string' }, { type: 'null' }] }, 1).length, 1);
});

test('validator: $ref resolves local definitions only', () => {
  const s = { $defs: { id: { type: 'string', pattern: '^R' } }, $ref: '#/$defs/id' };
  assert.deepEqual(validate(s, 'R1'), []);
  assert.equal(validate(s, 'X1').length, 1);
  assert.throws(() => validate({ $ref: 'https://example.com/x.json' }, 1));
  assert.throws(() => validate({ $ref: '#/$defs/missing' }, 1));
});

test('validator: a schema with an unsupported keyword throws', () => {
  assert.throws(() => validate({ type: 'string', format: 'date-time' }, 'x'), /unsupported keyword/);
  assert.throws(() => validate({ oneOf: [] }, 'x'), /unsupported keyword/);
  assert.throws(() => validate({ type: 'text' }, 'x'), /unknown type/);
});

test('assertValid lists every problem', () => {
  const s = schema('baseline');
  assert.throws(
    () => assertValid(s, { mainSha: 'nope', entries: [{ check: 'lint' }] }, 'baseline.json'),
    (error) => /baseline\.json/.test(error.message) && /mainSha/.test(error.message) && /missing key "file"/.test(error.message),
  );
  const good = { mainSha: SHA, entries: [] };
  assert.equal(assertValid(s, good), good);
});

test('every kit schema loads and leaves no object open to unknown keys', () => {
  const files = readdirSync(schemaDir).filter((name) => name.endsWith('.schema.json'));
  assert.ok(files.length >= 8);
  for (const name of files) {
    const s = readJson(new URL(name, schemaDir));
    assert.deepEqual(openObjects(s), [], name);
    // Running the validator walks the schema and throws on an unsupported keyword.
    validate(s, {});
    validate(s, []);
  }
});

test('openObjects finds an object without additionalProperties', () => {
  const s = {
    type: 'object',
    additionalProperties: false,
    properties: { inner: { type: 'array', items: { type: 'object', properties: {} } } },
  };
  assert.deepEqual(openObjects(s), ['/properties/inner/items']);
});

test('lanes.json fits its schema, and an unknown key does not', () => {
  const lanes = readJson(new URL('../files/.lab/lanes.json', import.meta.url));
  assert.deepEqual(validate(schema('lanes'), lanes), []);
  assert.deepEqual(messages(schema('lanes'), { ...lanes, lockfileGlobs: [] }), [
    '/: unknown key "lockfileGlobs"',
  ]);
});

const samples = {
  lock: { kitVersion: '0.1.0', kitCommit: SHA, installedAt: ISO, files: { '.lab/lanes.json': SHA256 } },
  project: {
    commands: { unit: 'npx vitest run' },
    extraRiskGlobs: [],
    oneWayDoorGlobs: ['**/wrangler.*'],
    trustBoundaryGlobs: [],
    contractGlobs: [],
    ignoreForSize: [],
    regressionDir: 'test/regression',
    githubPlan: 'pro',
    gateMode: 'observe',
    reviews: 'off',
    outsideReview: { providers: [], tiers: [], mode: 'off', spotRate: 0 },
    budgets: {
      docs: { targetUsd: 0.4, ceilingUsd: 1.5 },
      quick: { targetUsd: 0.85, ceilingUsd: 3 },
      standard: { targetUsd: 3.55, ceilingUsd: 10 },
      critical: { targetUsd: 7.7, ceilingUsd: 22 },
    },
    deploy: { mode: 'laptop' },
  },
  prices: {
    asOf: ISO,
    models: {
      'claude-opus-5-5': { inPerM: 4, outPerM: 20, cacheRead: 0.05, cacheWrite5m: 1.25, cacheWrite1h: 2 },
    },
  },
  quarantine: [{ test: 'a > b', reason: 'timing', issue: '#12', addedAt: ISO }],
  baseline: { mainSha: SHA, entries: [{ check: 'lint', file: 'src/a.ts', rule: 'no-explicit-any', count: 2 }] },
  release: {
    kitVersion: '0.1.0',
    minClaudeCode: '2.1.314',
    files: { '.lab/lanes.json': SHA256 },
    merged: { '.claude/settings.json': SHA256 },
    seeded: ['.lab/project.json'],
    workflows: ['.github/workflows/lab-checks.yml'],
    devDependencies: { 'dependency-cruiser': '18.9.1' },
  },
  components: {
    valuePerCatchUsd: 10,
    valuePerMinuteUsd: 0.5,
    parts: [
      {
        id: 'guard',
        kind: 'safety',
        hypothesis: 'denies pushes to main',
        metric: 'selftest',
        costUsd: 0,
        connorMinutes: 0,
        expectedCatchRate: 0.1,
      },
    ],
  },
};

test('a valid sample of each config file fits its schema', () => {
  for (const [name, sample] of Object.entries(samples)) {
    assert.deepEqual(messages(schema(name), sample), [], name);
  }
});

test('each config schema rejects an unknown key, a missing key and a wrong value', () => {
  for (const [name, sample] of Object.entries(samples)) {
    const s = schema(name);
    const target = Array.isArray(sample) ? sample[0] : sample;
    const wrap = (value) => (Array.isArray(sample) ? [value] : value);
    assert.ok(validate(s, wrap({ ...target, surprise: true })).length > 0, `${name}: unknown key`);
    const [firstKey] = Object.keys(target);
    const { [firstKey]: _dropped, ...rest } = target;
    assert.ok(validate(s, wrap(rest)).length > 0, `${name}: missing ${firstKey}`);
  }
  const bad = (name, change) => validate(schema(name), { ...samples[name], ...change }).length > 0;
  assert.ok(bad('lock', { kitCommit: SHA.slice(1) }));
  assert.ok(bad('lock', { installedAt: '2026-12-19' }));
  assert.ok(bad('lock', { files: { a: 'not-a-digest' } }));
  assert.ok(bad('project', { gateMode: 'off' }));
  assert.ok(bad('project', { reviews: true }));
  assert.ok(bad('project', { commands: { test: 'npm test' } }));
  assert.ok(bad('project', { budgets: { ...samples.project.budgets, urgent: { targetUsd: 1, ceilingUsd: 2 } } }));
  assert.ok(bad('project', { deploy: { mode: 'session' } }));
  assert.ok(bad('prices', { models: { m: { inPerM: -1, outPerM: 1, cacheRead: 1, cacheWrite5m: 1, cacheWrite1h: 1 } } }));
  assert.ok(bad('components', { parts: [{ ...samples.components.parts[0], kind: 'ceremony' }] }));
  assert.ok(bad('baseline', { entries: [{ check: 'lint', file: 'a', rule: 'r', count: 1.5 }] }));
});

test('checkTimeoutMinutes is optional in the project file, and held between 1 and 60', () => {
  assert.deepEqual(validate(schema('project'), { ...samples.project, checkTimeoutMinutes: 30 }), []);
  assert.equal(messages(schema('project'), { ...samples.project, checkTimeoutMinutes: 0 }).length, 1);
  assert.equal(messages(schema('project'), { ...samples.project, checkTimeoutMinutes: 61 }).length, 1);
  assert.equal(messages(schema('project'), { ...samples.project, checkTimeoutMinutes: 2.5 }).length, 1);
});

test('extraAgents and extraMcpTools are optional, and cannot name the lab\'s agents, a fork or every server', () => {
  const problems = (extra) => messages(schema('project'), { ...samples.project, ...extra }).length;
  assert.equal(problems({ extraAgents: [], extraMcpTools: [] }), 0);
  assert.equal(problems({ extraAgents: ['music-theorist', 'Explore', 'my-plugin:db-agent'], extraMcpTools: ['mcp__playwright__*', 'mcp__ccd_session__start_session', 'mcp__db__get_*'] }), 0);
  for (const name of ['lab-reviewer', 'lab-x', 'fork', '', '*', 'two words', 42]) assert.equal(problems({ extraAgents: [name] }) > 0, true, `agent ${name}`);
  for (const tool of ['*', 'mcp__*', 'mcp__playwright*', 'WebFetch', 'mcp__a__*b', '']) assert.equal(problems({ extraMcpTools: [tool] }) > 0, true, `tool ${tool}`);
});
