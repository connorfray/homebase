// The fixture app and its must-fail cases (PROTOCOL.md section 5 and section 12). kit-test
// installs nothing, so it checks the fixture's shape; `fixture/check-rules.mjs` runs the
// real dependency-cruiser on it.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';

import { DEV_DEPENDENCIES, KIT, listTree } from '../bin/installer.mjs';

const FIXTURE = path.join(KIT, 'fixture');
const json = (file) => JSON.parse(readFileSync(path.join(FIXTURE, file), 'utf8'));
const rules = createRequire(import.meta.url)(path.join(KIT, 'seed', '.dependency-cruiser.cjs'));

test('the fixture is a tiny npm-workspaces app with a Worker', () => {
  const root = json('package.json');
  assert.equal(root.private, true);
  assert.deepEqual(root.workspaces, ['apps/*', 'packages/*']);
  assert.deepEqual(readdirSync(path.join(FIXTURE, 'apps')).sort(), ['api', 'web']);
  assert.deepEqual(readdirSync(path.join(FIXTURE, 'packages')), ['core']);
  // The Worker lives in a folder the seeded rules treat as Worker code.
  assert.match(readFileSync(path.join(FIXTURE, 'apps', 'api', 'worker', 'index.ts'), 'utf8'), /export default \{\n {2}fetch\(\): Response \{/);
  for (const app of ['web', 'api']) assert.equal(json(`apps/${app}/package.json`).dependencies['@fixture/core'], '*', app);
  // It pins the release's own dependency-cruiser, so the check runs the tested version.
  assert.equal(root.devDependencies['dependency-cruiser'], DEV_DEPENDENCIES['dependency-cruiser']);
  assert.equal(root.scripts.depcruise, 'depcruise apps packages');
  // No copy of the rules: the check uses the seeded file itself.
  assert.equal(existsSync(path.join(FIXTURE, '.dependency-cruiser.cjs')), false);
  assert.equal(existsSync(path.join(FIXTURE, 'node_modules')), false, 'node_modules must not be committed');
});

test('every seeded rule is an error and has a must-fail case, and every case names a rule', () => {
  const names = rules.forbidden.map((rule) => rule.name).sort();
  assert.deepEqual(names, ['no-app-to-app', 'no-circular', 'no-react-in-worker', 'no-worker-runtime-in-browser']);
  for (const rule of rules.forbidden) assert.equal(rule.severity, 'error', `${rule.name}: a rule without a severity does not fail the check`);
  assert.deepEqual(readdirSync(path.join(FIXTURE, 'must-fail')).sort(), names);
});

test('each must-fail case adds files to the app and replaces none of its own', () => {
  const app = new Set(listTree(FIXTURE).filter((file) => !file.startsWith('must-fail/')));
  for (const rule of readdirSync(path.join(FIXTURE, 'must-fail'))) {
    const files = listTree(path.join(FIXTURE, 'must-fail', rule));
    assert.ok(files.length > 0, rule);
    for (const file of files) {
      assert.match(file, /^(apps|packages)\//, `${rule}/${file} is laid over the app`);
      assert.equal(app.has(file), false, `${rule}/${file} would replace a file of the clean app`);
    }
  }
  // What each case imports is what its rule forbids.
  const text = (file) => readFileSync(path.join(FIXTURE, 'must-fail', file), 'utf8');
  assert.match(text('no-app-to-app/apps/web/src/steal.ts'), /from '\.\.\/\.\.\/api\/worker\/index'/);
  assert.match(text('no-react-in-worker/apps/api/worker/view.ts'), /from 'react'/);
  assert.match(text('no-worker-runtime-in-browser/apps/web/src/env.ts'), /from 'cloudflare:workers'/);
  assert.match(text('no-circular/packages/core/src/a.ts'), /from '\.\/b'/);
  assert.match(text('no-circular/packages/core/src/b.ts'), /from '\.\/a'/);
});
