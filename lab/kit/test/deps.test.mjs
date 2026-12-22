// The Dependencies check's lockfile part (PROTOCOL.md section 5).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { runChecks } from '../files/.lab/lib/checks.mjs';
import { AUDIT, auditCounts, entryName, expectedUrl, isLockfile, lockfileProblems, runAudits, SIGNATURES, signatureFaults } from '../files/.lab/lib/deps.mjs';
import { makeRepo } from './helpers.mjs';

const lanes = JSON.parse(readFileSync(new URL('../files/.lab/lanes.json', import.meta.url), 'utf8'));
const INTEGRITY = 'sha512-AAAA';
const pkg = (name, version, extra = {}) => ({ version, resolved: expectedUrl(name, version), integrity: INTEGRITY, ...extra });
// A lockfile shaped like the ones npm 11 writes (lockfileVersion 3).
const lock = (packages) =>
  JSON.stringify({
    name: 'app', lockfileVersion: 3, requires: true,
    packages: { '': { name: 'app', workspaces: ['apps/*', 'packages/*'] }, ...packages },
  });
const GOOD = {
  'node_modules/vitest': pkg('vitest', '5.1.2', { dev: true }),
  'node_modules/@eslint/js': pkg('@eslint/js', '9.39.5'),
  'node_modules/eslint/node_modules/ms': pkg('ms', '2.1.3'),
  'apps/web/node_modules/@types/node': pkg('@types/node', '26.6.12'),
  // A workspace: a link in node_modules and its own folder. Neither has a tarball.
  'node_modules/@fixture/core': { resolved: 'packages/core', link: true },
  'packages/core': { name: '@fixture/core', version: '0.0.0' },
  // An alias installs one package under another name: the entry carries the real name.
  'node_modules/string-width-cjs': pkg('string-width', '4.2.3', { name: 'string-width' }),
  // A package bundled inside its parent's tarball has no URL of its own.
  'node_modules/npm/node_modules/abbrev': { version: '3.0.1', inBundle: true },
  'node_modules/semver-build': pkg('semver-build', '1.0.0+build.5'),
};

test('names and URLs', () => {
  assert.equal(expectedUrl('vitest', '5.1.2'), 'https://registry.npmjs.org/vitest/-/vitest-5.1.2.tgz');
  assert.equal(expectedUrl('@eslint/js', '9.39.5'), 'https://registry.npmjs.org/@eslint/js/-/js-9.39.5.tgz');
  assert.equal(expectedUrl('x', '1.0.0+build.5'), 'https://registry.npmjs.org/x/-/x-1.0.0.tgz');
  assert.equal(entryName('node_modules/eslint/node_modules/@types/ms', {}), '@types/ms');
  assert.equal(entryName('node_modules/alias', { name: 'real' }), 'real');
  assert.equal(entryName('packages/core', {}), null);
  for (const yes of ['package-lock.json', 'apps/web/package-lock.json']) assert.equal(isLockfile(yes), true, yes);
  for (const no of ['package.json', 'my-package-lock.json', 'package-lock.json.bak', 'pnpm-lock.yaml']) assert.equal(isLockfile(no), false, no);
});

test('a lockfile as npm writes it passes', () => {
  assert.deepEqual(lockfileProblems(lock(GOOD)), []);
  assert.deepEqual(lockfileProblems(lock({})), []);
});

test('each kind of edited entry is caught', () => {
  const one = (path, entry) => lockfileProblems(lock({ ...GOOD, [path]: entry }));
  // One package pointed at another package's tarball.
  assert.deepEqual(one('node_modules/left-pad', { version: '1.3.0', resolved: expectedUrl('evil-pad', '1.3.0'), integrity: INTEGRITY }), [
    'package-lock.json: node_modules/left-pad is left-pad@1.3.0, and its URL names another tarball (evil-pad/-/evil-pad-1.3.0.tgz)',
  ]);
  // The right package at another version.
  assert.match(one('node_modules/left-pad', { version: '1.3.0', resolved: expectedUrl('left-pad', '1.2.0'), integrity: INTEGRITY })[0], /is left-pad@1\.3\.0, and its URL names another tarball/);
  // A scoped name whose tarball is another scope's.
  assert.match(one('node_modules/@good/js', { version: '1.0.0', resolved: expectedUrl('@evil/js', '1.0.0'), integrity: INTEGRITY })[0], /is @good\/js@1\.0\.0/);
  // Another host, a look-alike host, plain http, a git URL and a file.
  for (const resolved of [
    'https://registry.example.com/left-pad/-/left-pad-1.3.0.tgz',
    'https://registry.npmjs.org.evil.example/left-pad/-/left-pad-1.3.0.tgz',
    'http://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz',
    'git+ssh://git@github.com/someone/left-pad.git#abc',
    'file:../left-pad-1.3.0.tgz',
  ]) {
    assert.match(one('node_modules/left-pad', { version: '1.3.0', resolved, integrity: INTEGRITY })[0], /resolves outside the npm registry/, resolved);
  }
  // An alias cannot hide the swap: the URL is held to the entry's own name.
  assert.match(one('node_modules/alias', { name: 'real', version: '1.0.0', resolved: expectedUrl('alias', '1.0.0'), integrity: INTEGRITY })[0], /is real@1\.0\.0/);
  assert.deepEqual(one('node_modules/x', { version: '1.0.0' }), ['package-lock.json: node_modules/x has no `resolved` URL']);
  assert.deepEqual(one('node_modules/x', { version: '1.0.0', resolved: expectedUrl('x', '1.0.0') }), ['package-lock.json: node_modules/x has no integrity hash']);
  assert.match(one('node_modules/x', { resolved: expectedUrl('x', '1.0.0'), integrity: INTEGRITY })[0], /has no name or version/);
});

test('a lockfile that cannot be read as version 2 or 3 fails', () => {
  assert.deepEqual(lockfileProblems('{ not json', 'apps/web/package-lock.json'), ['apps/web/package-lock.json is not JSON']);
  assert.match(lockfileProblems('{"lockfileVersion": 1, "dependencies": {}}')[0], /has no "packages" map: lockfile version 2 or 3 is needed/);
  assert.match(lockfileProblems('null')[0], /has no "packages" map/);
});

// Reports shaped as npm 11 writes them.
const auditJson = (high, critical) => JSON.stringify({ auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { info: 0, low: 1, moderate: 2, high, critical, total: 3 + high + critical } } });
const signaturesJson = (invalid = [], missing = []) => JSON.stringify({ invalid, missing });

test('the audit reports are read, and anything else is not a report', () => {
  assert.deepEqual(auditCounts(auditJson(2, 1)), { high: 2, critical: 1 });
  assert.deepEqual(auditCounts(auditJson(0, 0)), { high: 0, critical: 0 });
  for (const bad of ['', 'npm error code ENOTFOUND', '{"error": {"code": "ENOLOCK"}}', '{"metadata": {"vulnerabilities": {"high": "2"}}}']) assert.equal(auditCounts(bad), null, bad);
  assert.deepEqual(signatureFaults(signaturesJson()), { invalid: [], missing: [] });
  assert.deepEqual(signatureFaults(signaturesJson([{ name: 'left-pad', version: '1.3.0', code: 'EINTEGRITYSIGNATURE' }], ['old-pkg@0.1.0'])), { invalid: ['left-pad@1.3.0'], missing: ['old-pkg@0.1.0'] });
  for (const bad of ['', 'found no installed dependencies to audit', '{"invalid": []}', '[]']) assert.equal(signatureFaults(bad), null, bad);
  assert.equal(AUDIT, 'npm audit --omit=dev --audit-level=high --json');
  assert.equal(SIGNATURES, 'npm audit signatures --json');
});

test('advisories warn, a bad or missing signature blocks, and an audit that cannot run warns', (t) => {
  const repo = makeRepo(t);
  const exec = (audit, signatures) => (command) => ({ stdout: command === AUDIT ? audit : signatures });
  // With no lockfile or no installed packages there is nothing to audit.
  assert.deepEqual(runAudits({ root: repo.root, exec: () => { throw new Error('not run'); } }), { ran: false, warnings: [], problems: [] });
  repo.write('package-lock.json', lock(GOOD));
  assert.equal(runAudits({ root: repo.root, exec: () => { throw new Error('not run'); } }).ran, false);
  repo.write('node_modules/.package-lock.json', '{}');

  assert.deepEqual(runAudits({ root: repo.root, exec: exec(auditJson(0, 0), signaturesJson()) }), { ran: true, warnings: [], problems: [] });
  assert.deepEqual(runAudits({ root: repo.root, exec: exec(auditJson(3, 1), signaturesJson()) }), {
    ran: true, warnings: ['npm audit: 1 critical and 3 high advisories against production dependencies'], problems: [],
  });
  assert.deepEqual(runAudits({ root: repo.root, exec: exec(auditJson(0, 0), signaturesJson([{ name: 'left-pad', version: '1.3.0' }], [{ name: 'old-pkg', version: '0.1.0' }])) }), {
    ran: true, warnings: [], problems: ['invalid registry signature: left-pad@1.3.0', 'missing registry signature: old-pkg@0.1.0'],
  });
  assert.deepEqual(runAudits({ root: repo.root, exec: exec('npm error code ENOTFOUND', '') }), {
    ran: true, warnings: ['`npm audit` gave no report: the advisories were not checked', '`npm audit signatures` gave no report: the signatures were not checked'], problems: [],
  });
  const stopped = "the lab's 5-minute time limit stopped it";
  assert.deepEqual(runAudits({ root: repo.root, exec: () => ({ exit: 1, stdout: '', stopped }) }).warnings, [
    `\`npm audit\` gave no report (${stopped}): the advisories were not checked`,
    `\`npm audit signatures\` gave no report (${stopped}): the signatures were not checked`,
  ]);
});

test('lab check runs it on any change that touches a lockfile, and only then', (t) => {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\n');
  repo.write('package-lock.json', lock(GOOD));
  const base = repo.commit('base');
  const project = { commands: { typecheck: 'node -e ""', unit: 'node -e ""', build: 'node -e ""' }, extraRiskGlobs: [], oneWayDoorGlobs: [], trustBoundaryGlobs: [], contractGlobs: [], ignoreForSize: [] };
  const run = () => runChecks({ root: repo.root, lanes, project, state: { base, approvals: [], lane: { effective: 'quick' } } });
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/x.ts', 'export const x = 1;\n');
  repo.commit('no lockfile change');
  assert.equal(run().checks.some((check) => check.name === 'dependencies'), false);

  repo.write('package-lock.json', lock({ ...GOOD, 'node_modules/left-pad': pkg('left-pad', '1.3.0') }));
  repo.commit('add a package');
  const clean = run();
  assert.equal(clean.checks.find((check) => check.name === 'dependencies').exit, 0);
  assert.ok(clean.lines.includes('- dependencies: pass'));

  repo.write('package-lock.json', lock({ ...GOOD, 'node_modules/left-pad': { version: '1.3.0', resolved: expectedUrl('evil-pad', '1.3.0'), integrity: INTEGRITY } }));
  repo.commit('point it at another tarball');
  const edited = run();
  assert.equal(edited.ok, false);
  assert.equal(edited.checks.find((check) => check.name === 'dependencies').exit, 1);
  assert.ok(edited.lines.some((line) => /^- dependencies: FAIL \(package-lock\.json: node_modules\/left-pad is left-pad@1\.3\.0/.test(line)));

  // A deleted lockfile has nothing to check.
  repo.git('rm', '-q', 'package-lock.json');
  repo.commit('drop the lockfile');
  assert.equal(run().checks.some((check) => check.name === 'dependencies'), false);
});
