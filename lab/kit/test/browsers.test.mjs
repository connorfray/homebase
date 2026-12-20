// The browser install before an end-to-end run in CI (PROTOCOL.md section 5, "End to end").

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { KIT } from '../bin/installer.mjs';
import { BROWSER_INSTALL, needsBrowser, runChecks } from '../files/.lab/lib/checks.mjs';
import { makeRepo } from './helpers.mjs';

const lanes = JSON.parse(readFileSync(path.join(KIT, 'files', '.lab', 'lanes.json'), 'utf8'));
// A stand-in `npx`: it logs each call. `playwright install` exits as $FAKE_INSTALL_EXIT
// says; `playwright test --list` writes a list of one test; `playwright test` writes a
// report of one passed test.
const FAKE_NPX = `
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_NPX_LOG, args.join(' ') + '\\n');
if (args[1] === 'install') process.exit(Number(process.env.FAKE_INSTALL_EXIT ?? 0));
const out = process.env.PLAYWRIGHT_JSON_OUTPUT_FILE;
if (args.includes('--list')) writeFileSync(out, JSON.stringify({ suites: [{ specs: [{ tests: [{ expectedStatus: 'passed' }] }] }] }));
else writeFileSync(out, JSON.stringify({ stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0 }, suites: [] }));
`;

test('the install is Chromium with its system packages, and only where the environment asks', () => {
  assert.equal(BROWSER_INSTALL, 'npx playwright install --with-deps chromium');
  assert.equal(needsBrowser('npx playwright test', { LAB_INSTALL_BROWSERS: '1' }), true);
  assert.equal(needsBrowser('npx playwright test e2e --project chromium', { LAB_INSTALL_BROWSERS: '1' }), true);
  // On the laptop the browser is there already, and --with-deps would need sudo.
  assert.equal(needsBrowser('npx playwright test', {}), false);
  assert.equal(needsBrowser('npx playwright test', { LAB_INSTALL_BROWSERS: 'true' }), false);
  // Another end-to-end runner is not the lab's to install for.
  assert.equal(needsBrowser('npm run e2e', { LAB_INSTALL_BROWSERS: '1' }), false);
  assert.equal(needsBrowser(undefined, { LAB_INSTALL_BROWSERS: '1' }), false);
  const workflow = readFileSync(path.join(KIT, 'files', '.github', 'workflows', 'lab-checks.yml'), 'utf8');
  assert.match(workflow, /^\s+LAB_INSTALL_BROWSERS: "1"$/m);
});

// A critical change (an auth path) whose end-to-end command is Playwright, with the
// stand-in npx first on the path.
function criticalChange(t) {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\nfake-bin/calls.log\n');
  const bin = path.join(repo.root, 'fake-bin');
  mkdirSync(bin);
  const script = path.join(bin, 'fake-npx.mjs');
  writeFileSync(script, FAKE_NPX);
  writeFileSync(path.join(bin, 'npx'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(path.join(bin, 'npx'), 0o755);
  writeFileSync(path.join(bin, 'npx.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  const base = repo.commit('base');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/auth/login.ts', 'export const login = () => true;\n');
  repo.commit('Add login');
  const log = path.join(bin, 'calls.log');
  const saved = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path');
  process.env[pathKey] = `${bin}${path.delimiter}${process.env[pathKey]}`;
  process.env.FAKE_NPX_LOG = log;
  delete process.env.LAB_INSTALL_BROWSERS;
  delete process.env.LAB_REQUIRE_GITLEAKS;
  const project = { commands: { typecheck: 'node -e ""', unit: 'node -e ""', build: 'node -e ""', e2e: 'npx playwright test' }, extraRiskGlobs: [], oneWayDoorGlobs: [], trustBoundaryGlobs: [], contractGlobs: [], ignoreForSize: [] };
  const run = () => runChecks({ root: repo.root, lanes, project, state: { base, approvals: [], lane: { effective: 'quick' } } });
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  return { run, calls };
}

test('in CI the browser is installed before the end-to-end run; on the laptop it is not', (t) => {
  const { run, calls } = criticalChange(t);
  const laptop = run();
  assert.equal(laptop.lane, 'critical');
  assert.equal(laptop.checks.find((c) => c.name === 'e2e').exit, 0);
  assert.equal(calls().some((line) => line.startsWith('playwright install')), false);

  process.env.LAB_INSTALL_BROWSERS = '1';
  const before = calls().length;
  const ci = run();
  assert.deepEqual([ci.checks.find((c) => c.name === 'e2e').exit, ci.checks.find((c) => c.name === 'e2e').testsRun], [0, 1]);
  const made = calls().slice(before);
  const install = made.indexOf('playwright install --with-deps chromium');
  const tests = made.findIndex((line) => line.startsWith('playwright test') && !line.includes('--list'));
  assert.ok(install >= 0 && install < tests, made.join(' | '));
  assert.equal(made.filter((line) => line.startsWith('playwright install')).length, 1);
});

test('a failed install fails the end-to-end check, and the tests are not run', (t) => {
  const { run, calls } = criticalChange(t);
  process.env.LAB_INSTALL_BROWSERS = '1';
  process.env.FAKE_INSTALL_EXIT = '7';
  const result = run();
  assert.equal(result.ok, false);
  assert.deepEqual([result.checks.find((c) => c.name === 'e2e').exit, result.checks.find((c) => c.name === 'e2e').failKind], [1, 'error']);
  assert.ok(result.lines.includes('- e2e: FAIL (the browser could not be installed: `npx playwright install --with-deps chromium` exited 7)'), result.lines.join('\n'));
  assert.equal(calls().some((line) => line.startsWith('playwright test') && !line.includes('--list')), false);
});
