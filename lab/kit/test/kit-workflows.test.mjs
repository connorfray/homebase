// Static checks of the workflows the kit installs (PROTOCOL.md sections 4, 5, 7 and 14).

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { unpinnedActions } from '../files/.lab/lib/gate-run.mjs';

const dir = new URL('../files/.github/workflows/', import.meta.url);
const names = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));
const read = (name) => readFileSync(new URL(name, dir), 'utf8').replace(/\r\n/g, '\n');
// The text of the workflow without its comments, so a comment cannot satisfy a check.
const code = (name) => read(name).split('\n').map((line) => line.replace(/(^|\s)#.*$/, '')).join('\n');

// Workflows still to come. This list only shrinks.
const PENDING = [];

test('lab-selftest: weekly and on request, read-only, and it runs only the selftest', () => {
  const text = code('lab-selftest.yml');
  assert.match(text, /^on:\n  schedule:\n    - cron: '[\d* ]+'\n  workflow_dispatch:\n/m);
  assert.doesNotMatch(text, /pull_request|push:/);
  assert.match(text, /^permissions:\n  contents: read\n\n/m);
  assert.doesNotMatch(text, /secrets\.|: write\b|npm ci|npm install/);
  const runs = text.split('\n').filter((line) => /^\s*(-\s+)?run:/.test(line)).map((line) => line.replace(/^\s*(-\s+)?run:\s*/, ''));
  assert.deepEqual(runs, ['node .lab/bin/lab.mjs selftest']);
});

test('lab-checks: runs PR code, so it holds a read-only token, no secret and no credentials', () => {
  const text = code('lab-checks.yml');
  assert.match(text, /^on:\n  pull_request:\n    types: \[opened, synchronize, reopened, ready_for_review, labeled, unlabeled\]\n  push:\n    branches: \[main\]\n/m);
  assert.doesNotMatch(text, /pull_request_target|workflow_run/);
  assert.match(text, /^permissions:\n  contents: read\n\n/m);
  assert.doesNotMatch(text, /: write\b/);
  assert.doesNotMatch(text, /secrets\.|environment:|github\.token|GH_TOKEN/);
  assert.match(text, /fetch-depth: 0/);
  assert.match(text, /persist-credentials: false/);
  // Drafts are skipped; pushes to main always run, since a squash merge is a new commit.
  assert.equal(text.match(/github\.event_name == 'push' \|\| github\.event\.pull_request\.draft == false/g).length, 2);
  const runs = text.split('\n').filter((line) => /^\s*(-\s+)?run:/.test(line)).map((line) => line.replace(/^\s*(-\s+)?run:\s*/, ''));
  assert.deepEqual(runs, [
    'npm ci',
    'node .lab/bin/lab.mjs tools',
    'node .lab/bin/lab.mjs check --ci --evidence "$RUNNER_TEMP/lab-checks/evidence.json"',
    'node .lab/bin/lab.mjs doctor --ci',
    'test "$RESULT" = "success"',
  ]);
  // PR data reaches the script through env, never inside the command.
  assert.match(text, /LAB_PR_BODY: \$\{\{ github\.event\.pull_request\.body \}\}/);
  assert.match(text, /LAB_LABELS: \$\{\{ toJson\(github\.event\.pull_request\.labels\.\*\.name\) \}\}/);
  assert.doesNotMatch(text, /continue-on-error/);
});

test('the kit ships the workflows of section 12, or lists them as still to come', () => {
  for (const name of ['lab-checks.yml', 'lab-gate.yml', 'lab-selftest.yml']) {
    assert.equal(names.includes(name), !PENDING.includes(name), name);
  }
});

test('every kit workflow: pinned actions, explicit permissions, no PR data in scripts, no path filter', () => {
  assert.ok(names.length > 0);
  for (const name of names) {
    const text = code(name);
    assert.deepEqual(unpinnedActions(text), [], name);
    assert.match(text, /^permissions:\n(  [a-z-]+: (read|write|none)\n)+/m, `${name}: top-level permissions`);
    // PR data reaches a script through env:, never by interpolation into the script text.
    const scripts = text.split('\n').filter((line) => /^\s*(-\s+)?(run|script):/.test(line));
    for (const line of scripts) {
      assert.doesNotMatch(line, /\$\{\{\s*github\.(event\.|head_ref)/, `${name}: ${line.trim()}`);
    }
    assert.doesNotMatch(text, /^\s*run:\s*[|>]/m, `${name}: keep run steps to one line, so the check above sees all of each`);
    // A required workflow that a filter skips stays "Pending" and blocks merging.
    assert.doesNotMatch(text, /^\s*(paths|paths-ignore|branches-ignore):/m, name);
    assert.match(text, new RegExp(`^  ${name.replace(/\.ya?ml$/, '')}:$`, 'm'), `${name}: ends with a job named after the workflow`);
    assert.match(text, /cancel-in-progress: true/, name);
  }
});

test('lab-gate: runs main\'s copy, with the least it needs, and never touches PR code', () => {
  const text = code('lab-gate.yml');
  assert.match(text, /^on:\n  pull_request_target:\n    types: \[opened, synchronize, reopened, ready_for_review, labeled, unlabeled, edited\]\n/m);
  assert.doesNotMatch(text, /^\s*(pull_request|push|workflow_run|workflow_dispatch|schedule|issue_comment):/m);
  assert.match(text, /^permissions:\n  contents: read\n  pull-requests: write\n\n/m);
  assert.equal(text.match(/: write\b/g).length, 1, 'one write permission: PR comments');
  // The checkout takes no ref, so it is the default branch. Nothing names the PR's code.
  assert.doesNotMatch(text, /^\s*(ref|repository):/m);
  assert.doesNotMatch(text, /github\.event\.pull_request\.head/);
  assert.doesNotMatch(text, /github\.head_ref|refs\/pull/);
  assert.match(text, /fetch-depth: 0/);
  assert.match(text, /persist-credentials: false/);
  // No install, no build, no test: the only command is the gate script from main.
  const runs = text.split('\n').filter((line) => /^\s*(-\s+)?run:/.test(line)).map((line) => line.replace(/^\s*(-\s+)?run:\s*/, ''));
  assert.deepEqual(runs, ['node .lab/bin/lab.mjs gate --verdict-file "$RUNNER_TEMP/lab-gate/verdict.json"', 'test "$RESULT" = "success"']);
  // Nothing carried over from a PR run.
  assert.doesNotMatch(text, /actions\/cache|download-artifact|restore-keys/);
  assert.match(text, /upload-artifact/);
  // A draft is skipped, in both jobs; a per-PR group cancels older runs.
  assert.equal(text.match(/github\.event\.pull_request\.draft == false/g).length, 2);
  assert.match(text, /group: lab-gate-\$\{\{ github\.event\.pull_request\.number \}\}/);
  assert.doesNotMatch(text, /environment:/, 'a pull_request_target workflow may not name an environment');
  assert.doesNotMatch(text, /secrets\./);
});
