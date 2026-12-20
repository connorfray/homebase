import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  analyzePackageJson,
  breakingKey,
  computeLane,
  effectiveLane,
  labelLane,
  maxLane,
  parseNumstat,
} from '../files/.lab/lib/lanes.mjs';

const lanes = JSON.parse(
  readFileSync(new URL('../files/.lab/lanes.json', import.meta.url), 'utf8'),
);

const file = (path, added = 5, deleted = 0) => ({ path, added, deleted, binary: false });
const binary = (path) => ({ path, added: 0, deleted: 0, binary: true });
const lane = (files, extra = {}) => computeLane({ files, lanes, ...extra }).lane;
const pkg = (value) => JSON.stringify(value);

test('every risk path of PROTOCOL.md section 2 is critical', () => {
  const paths = [
    'src/lib/auth.ts',
    'AuthProvider.tsx',
    'src/sessions/store.ts',
    'src/permissions.ts',
    'src/payments/charge.ts',
    'src/billing.ts',
    'src/crypto/hash.ts',
    'src/secrets.ts',
    'db/migrations/0002_add.sql',
    'wrangler.jsonc',
    'cloud/memory/wrangler.toml',
    '.github/workflows/ci.yml',
    '.github/dependabot.yml',
    '.lab/project.json',
    '.claude/settings.json',
    'app/.claude/skills/x/SKILL.md',
    '.mcp.json',
    'CLAUDE.md',
    'CLAUDE.local.md',
    'AGENTS.md',
    '.npmrc',
    '.gitattributes',
    'app/.gitattributes',
    '.gitleaks.toml',
    'app/.gitleaksignore',
    'tsconfig.json',
    'app/tsconfig.app.json',
    'vitest.config.ts',
    'playwright.config.ts',
    'eslint.config.js',
    '.dependency-cruiser.cjs',
  ];
  for (const path of paths) {
    assert.equal(lane([file(path)]), 'critical', path);
  }
});

test('edge case: a nested CLAUDE.md is critical, not docs', () => {
  const result = computeLane({ files: [file('app/web/CLAUDE.md', 1)], lanes });
  assert.equal(result.lane, 'critical');
  assert.deepEqual(result.riskPaths, ['app/web/CLAUDE.md']);
});

test('edge case: a script under docs/ is not docs', () => {
  assert.equal(lane([file('docs/build.mjs')]), 'quick');
  assert.equal(lane([file('docs/guide.md'), file('docs/build.mjs')]), 'quick');
});

test('edge case: a binary file is at least standard', () => {
  assert.equal(lane([binary('assets/font.woff2')]), 'standard');
  assert.equal(lane([file('README.md'), binary('assets/data.bin')]), 'standard');
});

test('edge case: a renamed auth file is critical through its old path', () => {
  // --no-renames reports a move as a deletion and an addition.
  const files = [file('src/auth.ts', 0, 30), file('src/login.ts', 30, 0)];
  const result = computeLane({ files, lanes });
  assert.equal(result.lane, 'critical');
  assert.deepEqual(result.riskPaths, ['src/auth.ts']);
});

test('edge case: a Vite config is critical', () => {
  assert.equal(lane([file('vite.config.ts', 1)]), 'critical');
  assert.equal(lane([file('apps/web/vite.config.mts', 1)]), 'critical');
});

test('edge case: a lockfile-only change is standard and flags a dependency change', () => {
  const result = computeLane({ files: [file('package-lock.json', 900, 700)], lanes });
  assert.equal(result.lane, 'standard');
  assert.equal(result.counted.lines, 0);
  assert.equal(result.dependencyChange, true);
});

test('docs: only Markdown and raster images outside docs/lab/', () => {
  assert.equal(lane([file('README.md'), binary('docs/shot.png')]), 'docs');
  assert.equal(lane([file('docs/lab/pitfalls.md')]), 'standard');
  assert.equal(lane([file('docs/page.mdx')]), 'quick');
  assert.equal(lane([file('docs/logo.svg')]), 'quick');
  assert.equal(lane([file('notes.md/evil.ts')]), 'quick');
});

test('quick: at most 3 files and 120 counted lines', () => {
  assert.equal(lane([file('a.ts', 60), file('b.ts', 40, 20)]), 'quick');
  assert.equal(lane([file('a.ts', 100, 21)]), 'standard');
  assert.equal(lane([file('a.ts'), file('b.ts'), file('c.ts')]), 'quick');
  assert.equal(lane([file('a.ts'), file('b.ts'), file('c.ts'), file('d.ts')]), 'standard');
});

test('quick: a file cited by a pitfall is standard', () => {
  assert.equal(lane([file('src/Cart.ts')], { pitfallPaths: ['src/cart.ts'] }), 'standard');
});

test('critical: over 400 counted lines or 10 files', () => {
  assert.equal(lane([file('a.ts', 400)]), 'standard');
  assert.equal(lane([file('a.ts', 401)]), 'critical');
  const many = (n) => Array.from({ length: n }, (_, i) => file(`src/f${i}.ts`, 1));
  assert.equal(lane(many(10)), 'standard');
  assert.equal(lane(many(11)), 'critical');
});

test('ignoreForSize removes lines from the count, exactly matched', () => {
  const files = [file('src/a.ts', 10), file('src/__snapshots__/a.test.ts.snap', 5000)];
  assert.equal(computeLane({ files, lanes }).counted.lines, 10);
  // A folder that merely looks like a snapshot file does not hide the code in it.
  const tricky = [file('x.snap/big.ts', 500)];
  assert.equal(lane(tricky), 'critical');
  const project = { ignoreForSize: ['src/generated/**'] };
  assert.equal(lane([file('src/generated/api.ts', 5000)], { project }), 'quick');
});

test('extraRiskGlobs from project.json add risk paths', () => {
  const project = { extraRiskGlobs: ['cloud/lab/**', 'lab/kit/**'] };
  assert.equal(lane([file('lab/kit/VERSION', 1)], { project }), 'critical');
  assert.equal(lane([file('lab/PLAN.md', 1)], { project }), 'docs');
});

test('a file imported by a CLAUDE.md is critical', () => {
  const extra = { importedPaths: ['docs/Conventions.md'] };
  assert.equal(lane([file('docs/conventions.md')], extra), 'critical');
  assert.equal(lane([file('docs/other.md')], extra), 'docs');
});

test('package.json: scripts, engines, overrides and workspaces changes are critical', () => {
  const base = { name: 'a', scripts: { test: 'vitest run' } };
  for (const change of [
    { scripts: { test: 'vitest run', postinstall: 'node x.js' } },
    { engines: { node: '>=22' } },
    { overrides: { left: '1.0.0' } },
    { workspaces: ['apps/*'] },
  ]) {
    const packageJsons = [
      { path: 'apps/web/package.json', before: pkg(base), after: pkg({ ...base, ...change }) },
    ];
    assert.equal(lane([file('apps/web/package.json', 1)], { packageJsons }), 'critical');
  }
});

test('package.json: a new dependency or a major bump is critical', () => {
  const run = (before, after) =>
    lane([file('package.json', 1)], {
      packageJsons: [
        {
          path: 'package.json',
          before: pkg({ dependencies: before }),
          after: pkg({ dependencies: after }),
        },
      ],
    });
  assert.equal(run({ zod: '^4.6.7' }, { zod: '^4.6.7', hono: '^5.0.0' }), 'critical');
  assert.equal(run({ zod: '^4.6.7' }, { zod: '^5.0.0' }), 'critical');
  assert.equal(run({ zod: '^0.4.1' }, { zod: '^0.5.0' }), 'critical');
  assert.equal(run({ zod: '^4.6.7' }, { zod: 'github:evil/zod' }), 'critical');
  assert.equal(run({ zod: '^4.6.7' }, { zod: '^4.7.0' }), 'standard');
  assert.equal(run({ zod: '^4.6.7', hono: '^5.0.0' }, { zod: '^4.6.7' }), 'standard');
});

test('package.json: other edits follow the size rules', () => {
  const packageJsons = [
    {
      path: 'package.json',
      before: pkg({ name: 'a', version: '1.0.0' }),
      after: pkg({ name: 'a', version: '1.0.1' }),
    },
  ];
  assert.equal(lane([file('package.json', 1, 1)], { packageJsons }), 'quick');
});

test('package.json: fails closed when contents are missing or unreadable', () => {
  assert.equal(lane([file('package.json', 1)]), 'critical');
  const packageJsons = [{ path: 'package.json', before: '{}', after: '{ not json' }];
  assert.equal(lane([file('package.json', 1)], { packageJsons }), 'critical');
  const added = [{ path: 'tools/package.json', before: null, after: pkg({ scripts: { x: 'y' } }) }];
  assert.equal(lane([file('tools/package.json', 3)], { packageJsons: added }), 'critical');
});

test('analyzePackageJson reports dependency changes for the Dependencies checks', () => {
  const fields = lanes.dependencyFields;
  const same = analyzePackageJson(pkg({ name: 'a' }), pkg({ name: 'b' }), fields);
  assert.deepEqual(same, { critical: [], dependencyChanged: false });
  const minor = analyzePackageJson(
    pkg({ devDependencies: { vitest: '5.1.2' } }),
    pkg({ devDependencies: { vitest: '5.1.3' } }),
    fields,
  );
  assert.deepEqual(minor, { critical: [], dependencyChanged: true });
});

test('breakingKey', () => {
  assert.equal(breakingKey('^3.1.0'), '3');
  assert.equal(breakingKey('~3.9.9'), '3');
  assert.equal(breakingKey('3'), '3');
  assert.equal(breakingKey('4.0.0-beta.1'), '4');
  assert.equal(breakingKey('^0.4.2'), '0.4');
  assert.equal(breakingKey('0.0.7'), '0.0.7');
  assert.equal(breakingKey('0.x'), '0.x');
  for (const spec of ['latest', '*', '>=1 <3', '1 || 2', 'workspace:*', 'npm:a@1', undefined]) {
    assert.equal(breakingKey(spec), null, String(spec));
  }
});

test('an empty diff is not waved through as docs', () => {
  assert.equal(lane([]), 'standard');
});

test('paths are normalized, and paths outside the repo throw', () => {
  assert.equal(lane([file('src\\lib\\Auth.ts')]), 'critical');
  assert.throws(() => lane([file('../outside.md')]));
});

test('lanes only rise', () => {
  assert.equal(maxLane('quick', null, 'docs', undefined), 'quick');
  assert.equal(
    effectiveLane({ predicted: 'standard', computed: 'quick', labeled: null, raised: null }),
    'standard',
  );
  assert.equal(
    effectiveLane({ predicted: 'docs', computed: 'quick', labeled: 'critical', raised: 'standard' }),
    'critical',
  );
  assert.throws(() => maxLane('urgent'));
  assert.throws(() => maxLane());
});

test('labelLane takes the highest lab: label ever added', () => {
  assert.equal(labelLane(['bug', 'lab:standard', 'lab:critical', 'lab:quick']), 'critical');
  assert.equal(labelLane(['bug', 'lab:urgent', 'lab-reviewed']), null);
  assert.equal(labelLane([]), null);
});

test('parseNumstat reads -z output, binary files included', () => {
  const text = '12\t3\tsrc/a.ts\0-\t-\tassets/logo.png\x000\t7\tname with\ttab.md\0';
  assert.deepEqual(parseNumstat(text), [
    { path: 'src/a.ts', added: 12, deleted: 3, binary: false },
    { path: 'assets/logo.png', added: 0, deleted: 0, binary: true },
    { path: 'name with\ttab.md', added: 0, deleted: 7, binary: false },
  ]);
  assert.deepEqual(parseNumstat(''), []);
  assert.throws(() => parseNumstat('12\t3\tsrc/a.ts'));
  assert.throws(() => parseNumstat('garbage\0'));
});
