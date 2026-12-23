// `lab.mjs rollout <owner/name>`: the kit update of a project from a clone of its own.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { buildRelease, kitVersion, writeKit } from '../bin/installer.mjs';
import { rollout } from '../bin/rollout.mjs';
import { checkKitReceipt } from '../files/.lab/lib/gate-run.mjs';
import { digestText } from '../files/.lab/lib/receipt.mjs';
import { homebaseClone, makeRepo } from './helpers.mjs';

// A project on GitHub that holds an older kit, and a run function that does what the command
// line's own does for git, and stands in for npm and for `lab pr`.
function onGitHub(t, { npm = '11.6.2', answers = {} } = {}) {
  const repo = makeRepo(t);
  repo.write('package.json', `${JSON.stringify({ name: 'pilot', private: true, version: '1.0.0' }, null, 2)}\n`);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  const lock = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'lock.json'), 'utf8'));
  repo.write('.lab/lock.json', `${JSON.stringify({ ...lock, kitVersion: '0.0.1', files: { ...lock.files, '.lab/rules.json': digestText('{}\n') } }, null, 2)}\n`);
  repo.write('.lab/rules.json', '{}\n');
  repo.commit('the app, with an old kit');
  const homebase = homebaseClone(t);
  const ran = [];
  const seen = {};
  const run = (command, cwd) => {
    ran.push(/^git [\w-]+/.exec(command)?.[0] ?? command);
    if (command === 'npm --version') return { status: 0, stdout: `${npm}\n`, stderr: '' };
    if (command.startsWith('git ls-remote')) {
      const [, from, ref] = /^git ls-remote --exit-code --heads "([^"]+)" "([^"]+)"$/.exec(command);
      return spawnSync('git', ['ls-remote', '--exit-code', '--heads', from, ref], { env: repo.env, encoding: 'utf8' });
    }
    if (command.startsWith('git clone')) {
      const [, from, to] = /"([^"]+)" "([^"]+)"$/.exec(command);
      Object.assign(seen, { from, to });
      if (answers.clone) return answers.clone;
      execFileSync('git', ['clone', '--quiet', from, to], { env: repo.env });
      return { status: 0, stdout: '', stderr: '' };
    }
    if (command.includes(' pr --kit-update')) {
      const git = (...args) => execFileSync('git', args, { cwd, env: repo.env, encoding: 'utf8' }).trim();
      Object.assign(seen, { subject: git('log', '-1', '--format=%s'), branch: git('branch', '--show-current'), dirty: git('status', '--porcelain') });
      seen.changed = git('diff', '--name-only', 'main', 'HEAD').split('\n').map((file) => ({ path: file, content: git('show', `HEAD:${file}`) + '\n' }));
      seen.lock = JSON.parse(git('show', 'HEAD:.lab/lock.json'));
      return answers.pr ?? { status: 0, stdout: 'Kit PR ready: https://github.com/o/app/pull/8\nGitHub merges it by itself once its checks are green.\n', stderr: '' };
    }
    return answers[command] ?? { status: 0, stdout: '', stderr: '' };
  };
  // The session's own mark: `update` refuses to run beside it, a rollout does not.
  const go = (options = {}) => rollout({ repo: 'o/app', homebase: homebase.root, run, env: { ...repo.env, CLAUDECODE: '1' }, from: repo.root, ...options });
  t.after(() => { if (seen.to) rmSync(path.dirname(seen.to), { recursive: true, force: true }); });
  return { repo, homebase, ran, seen, go };
}

test('a rollout updates a clone of its own, opens the kit PR and leaves nothing behind', (t) => {
  const { repo, homebase, ran, seen, go } = onGitHub(t);
  const before = repo.git('rev-parse', 'HEAD');
  const result = go();
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.match(result.lines[0], new RegExp(`^o/app: Lab kit ${kitVersion()} written on branch lab/kit-${kitVersion()}: `));
  assert.deepEqual(result.lines.slice(1), ['Kit PR ready: https://github.com/o/app/pull/8', 'GitHub merges it by itself once its checks are green.']);
  // Only the lockfile is brought up to date: no package is installed, no install script runs,
  // and doctor, which looks at the laptop, is left out.
  assert.deepEqual(ran, ['npm --version', 'git ls-remote', 'git clone', 'npm install --package-lock-only --ignore-scripts', 'node .lab/bin/lab.mjs pr --kit-update']);
  assert.deepEqual([seen.subject, seen.branch, seen.dirty], [`Update to lab kit ${kitVersion()}`, `lab/kit-${kitVersion()}`, '']);
  assert.equal(seen.lock.kitCommit, homebase.git('rev-parse', 'HEAD'));
  assert.equal(existsSync(path.dirname(seen.to)), false, 'the clone is gone');
  assert.deepEqual([repo.git('rev-parse', 'HEAD'), repo.git('branch', '--show-current'), repo.git('status', '--porcelain')], [before, 'main', ''], 'the project itself is not touched');
  // What the gate checks on GitHub: every file of the PR is the release's own.
  const release = buildRelease();
  const receipt = { kind: 'kit-update', kitVersion: release.kitVersion, kitCommit: seen.lock.kitCommit, files: seen.lock.files };
  assert.deepEqual(checkKitReceipt({ receipt, source: { merged: true, release }, lockVersion: '0.0.1', changed: seen.changed }), { ok: true });
});

test('a rollout stops with its reason, and says where the clone is', (t) => {
  const old = onGitHub(t, { npm: '10.9.9' });
  assert.deepEqual(old.go(), { ok: false, lines: ['A rollout needs npm 11 or newer, and this is npm 10.9.9.', 'Run `npm install --global npm@11` first.'] });
  assert.deepEqual(old.ran, ['npm --version'], 'nothing was cloned');

  const denied = onGitHub(t, { answers: { clone: { status: 128, stdout: '', stderr: 'fatal: repository not found\n' } } });
  const noClone = denied.go();
  assert.deepEqual([noClone.ok, noClone.lines.slice(0, 2)], [false, ['o/app could not be cloned:', 'fatal: repository not found']]);

  const offline = onGitHub(t, { answers: { pr: { status: 1, stdout: '', stderr: 'lab pr: gh: Not Found (HTTP 404)\n' } } });
  const noPr = offline.go();
  assert.equal(noPr.ok, false);
  assert.deepEqual(noPr.lines.slice(1), ['Its PR could not be opened:', 'lab pr: gh: Not Found (HTTP 404)', `The clone is kept: ${offline.seen.to}`]);
  assert.equal(existsSync(offline.seen.to), true);

  // The installer's own conditions hold here too: homebase has to be GitHub's main.
  const behind = onGitHub(t);
  behind.homebase.publish('a newer kit');
  const outdated = behind.go();
  assert.equal(outdated.ok, false);
  assert.match(outdated.lines.join('\n'), /^The installer cannot run:\n- homebase is out of date: GitHub has a newer main\./);
  assert.equal(behind.ran.includes('node .lab/bin/lab.mjs pr --kit-update'), false);
});

test('a project that holds the release already gets no PR', (t) => {
  const { repo, homebase, ran, seen, go } = onGitHub(t);
  writeKit({ project: repo.root, kitCommit: homebase.git('rev-parse', 'HEAD') });
  writeFileSync(path.join(repo.root, '.gitignore'), readFileSync(path.join(repo.root, '.gitignore'), 'utf8'));
  repo.commit('the new kit');
  const result = go();
  assert.deepEqual([result.ok, result.lines], [true, [`o/app: Nothing to change: the project already holds kit ${kitVersion()}.`]]);
  assert.equal(ran.includes('node .lab/bin/lab.mjs pr --kit-update'), false);
  assert.equal(existsSync(path.dirname(seen.to)), false);
});

test('a second rollout finds the first one\'s branch, and does nothing', (t) => {
  const { repo, ran, go } = onGitHub(t);
  repo.git('branch', `lab/kit-${kitVersion()}`);
  const result = go();
  assert.deepEqual([result.ok, result.lines.slice(0, 2)], [false, [`o/app has the branch lab/kit-${kitVersion()} already, from an earlier rollout.`, 'Look at its PR first: https://github.com/o/app/pulls']]);
  assert.deepEqual(ran, ['npm --version', 'git ls-remote'], 'nothing was cloned');
});

test('a rollout says what it overwrote, and keeps the clone that holds the patch', (t) => {
  const { repo, seen, go } = onGitHub(t);
  repo.write('.lab/rules.json', '{ "ours": true }\n');
  repo.commit('our own rules');
  const result = go();
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.equal(result.lines[1], 'Your own edits to 1 kit files were overwritten. They are saved as a patch in .lab/tmp/kit-local-edits-0.0.1.patch: .lab/rules.json');
  assert.equal(result.lines.at(-1), `The clone is kept for that patch: ${seen.to}`);
  assert.match(readFileSync(path.join(seen.to, '.lab', 'tmp', 'kit-local-edits-0.0.1.patch'), 'utf8'), /^\+\{ "ours": true \}$/m);
  assert.equal(seen.dirty, '', 'the patch is not in the PR');
});
