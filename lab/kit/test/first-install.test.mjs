// The PR that installs the kit must pass the kit's own `lab check --ci`: main has no
// project file yet, and the PR writes workflows and scripts that diff-guard would
// otherwise hold for a decision. Found on the pilot app's install PR (kit 0.1.0).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { commandTimeoutMs } from '../files/.lab/lib/checks.mjs';
import { renderRecord } from '../files/.lab/lib/receipt.mjs';
import { makeRepo } from './helpers.mjs';

// A project with a package.json, and the kit written on an install branch.
function installBranch(t) {
  const repo = makeRepo(t);
  repo.write('package.json', `${JSON.stringify({ name: 'pilot', private: true, scripts: { typecheck: 'tsc -b', build: 'vite build' }, devDependencies: { vitest: '5.1.2' } }, null, 2)}\n`);
  repo.write('src/app.ts', 'export const app = 1;\n');
  const main = repo.commit('the app');
  repo.git('switch', '-q', '-c', 'lab/install-kit');
  const { lock } = writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  const receipt = renderRecord('receipt', { kind: 'kit-install', kitVersion: lock.kitVersion, kitCommit: lock.kitCommit, files: lock.files });
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, LAB_BASE_SHA: _b, LAB_LABELS: _l, LAB_PR_BODY: _p, LAB_REQUIRE_GITLEAKS: _g, GITHUB_EVENT_NAME: _n, ...env } = repo.env;
  const check = (body, extra = {}) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'check', '--ci'], { cwd: repo.root, env: { ...env, LAB_BASE_SHA: main, LAB_PR_BODY: body, ...extra }, encoding: 'utf8' });
    return { code: result.status, out: result.stdout + result.stderr };
  };
  return { repo, receipt, check };
}

test('the install PR passes its own check: built-in checks only, and the kit\'s files are left to the gate', (t) => {
  const { repo, receipt, check } = installBranch(t);
  repo.commit('Install lab kit');
  const run = check(`Install lab kit.\n\n${receipt}\n`);
  assert.match(run.out, /^Checks for lane critical, /m);
  assert.match(run.out, /^- secrets: pass$/m);
  assert.match(run.out, /^- diff-guard: pass$/m);
  // The lane's commands are not counted as missing: main has no project file to map them.
  assert.doesNotMatch(run.out, /UNMAPPED/);
  assert.match(run.out, /The base branch has no \.lab\/project\.json yet: only the built-in checks ran\./);
  assert.equal(run.code, 0, run.out);
});

test('without a kit receipt the same files are held for a decision', (t) => {
  const { repo, check } = installBranch(t);
  repo.commit('Install lab kit');
  const run = check('Install lab kit.');
  assert.match(run.out, /^- diff-guard: FAIL \(.*workflow-edit needs Connor's decision/m);
  assert.equal(run.code, 1, run.out);
});

test('a kit receipt excuses only the files it lists', (t) => {
  const { repo, receipt, check } = installBranch(t);
  // A workflow of the project's own, slipped into the install PR.
  repo.write('.github/workflows/deploy.yml', 'name: deploy\non: push\njobs: {}\n');
  repo.commit('Install lab kit, and one more thing');
  const run = check(`Install lab kit.\n\n${receipt}\n`);
  assert.match(run.out, /^- diff-guard: FAIL \(workflow-edit needs Connor's decision\)$/m);
  assert.equal(run.code, 1, run.out);
});

test('the run on main after the merge names the diff-guard items and does not fail on them', (t) => {
  const { repo, check } = installBranch(t);
  repo.commit('Install lab kit');
  // A push event has no PR, so no PR body and no kit receipt to read.
  const run = check('', { GITHUB_EVENT_NAME: 'push' });
  assert.match(run.out, /^- diff-guard: not judged after a merge \(decided on the PR: .*workflow-edit/m);
  assert.doesNotMatch(run.out, /needs Connor's decision/);
  assert.equal(run.code, 0, run.out);
  // On the PR itself the same change is still held.
  assert.equal(check('', { GITHUB_EVENT_NAME: 'pull_request' }).code, 1);
  // An item added later is named in the same way.
  repo.write('src/conflict.ts', '<<<<<<< HEAD\nexport const a = 1;\n');
  repo.commit('more');
  assert.match(check('', { GITHUB_EVENT_NAME: 'push' }).out, /^- diff-guard: not judged after a merge \(decided on the PR: .*conflict-marker/m);
});

test('one command may run 20 minutes, or what the project file says', () => {
  assert.equal(commandTimeoutMs({}), 20 * 60 * 1000);
  assert.equal(commandTimeoutMs({ checkTimeoutMinutes: 45 }), 45 * 60 * 1000);
  assert.equal(commandTimeoutMs(undefined), 20 * 60 * 1000);
  // The checks job leaves room for it.
  const workflow = readFileSync(new URL('../files/.github/workflows/lab-checks.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^ {4}timeout-minutes: 90$/m);
});
