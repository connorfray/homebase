// `update` and `repair` save the project's own edits to kit files as a patch before they
// overwrite them (PROTOCOL.md section 12).

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { KIT, kitVersion, runInstall, saveLocalEdits } from '../bin/installer.mjs';
import { makeRepo } from './helpers.mjs';

const GUARD = '.lab/hooks/guard.mjs';
const RULES = '.lab/rules.json';
const kitFile = (file) => readFileSync(path.join(KIT, 'files', file), 'utf8');

// A project with the kit installed and merged, and a homebase clone whose history holds
// the release's own copies of two kit files, as the real clone does.
function installed(t, { withHistory = true } = {}) {
  const homebase = makeRepo(t);
  if (withHistory) {
    for (const file of [GUARD, RULES]) homebase.write(`lab/kit/files/${file}`, kitFile(file));
    homebase.commit('the kit');
  }
  homebase.git('update-ref', 'refs/remotes/origin/main', 'main');
  const repo = makeRepo(t);
  repo.write('package.json', '{"name": "pilot", "private": true}\n');
  repo.commit('the app');
  const { CLAUDECODE: _c, ...env } = repo.env;
  runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env });
  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--ff-only', `lab/install-kit-${kitVersion()}`);
  const lock = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'lock.json'), 'utf8'));
  return { repo, homebase, env, lock };
}

test('with no local edits there is nothing to save', (t) => {
  const { repo, homebase, env, lock } = installed(t);
  assert.equal(saveLocalEdits({ project: repo.root, homebase: homebase.root, lock, env }), null);
  assert.equal(existsSync(path.join(repo.root, '.lab', 'tmp')), false);
});

test('repair saves the edits it overwrites as a patch against the locked release', (t) => {
  const { repo, homebase, env } = installed(t);
  repo.write(GUARD, `${kitFile(GUARD)}// our own note at the end\n`);
  repo.write(RULES, kitFile(RULES).replace('"G1"', '"G1-ours"'));
  repo.commit('local edits to the kit');
  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'repair', env });
  assert.equal(result.ok, true, result.lines.join('\n'));
  const file = `.lab/tmp/kit-local-edits-${kitVersion()}.patch`;
  assert.ok(result.lines.includes(`Your own edits to 2 kit files were overwritten. They are saved as a patch in ${file}: ${GUARD}, ${RULES}`), result.lines.join('\n'));
  const patch = readFileSync(path.join(repo.root, file), 'utf8');
  // One diff per file, with the paths as they are in the project.
  assert.deepEqual(patch.split('\n').filter((line) => line.startsWith('diff --git ')), [`diff --git a/${GUARD} b/${GUARD}`, `diff --git a/${RULES} b/${RULES}`]);
  assert.ok(patch.includes(`--- a/${GUARD}\n+++ b/${GUARD}\n`));
  assert.match(patch, /^\+\/\/ our own note at the end$/m);
  assert.match(patch, /^-.*"G1"/m);
  assert.match(patch, /^\+.*"G1-ours"/m);
  // Only the edits are in it, not the whole file.
  assert.ok(patch.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++')).length <= 3);
  // The files themselves are the release's again, and the patch is not committed.
  assert.equal(readFileSync(path.join(repo.root, GUARD), 'utf8'), kitFile(GUARD));
  assert.equal(repo.git('status', '--porcelain'), '');
  assert.equal(repo.git('diff', '--name-only', 'main...HEAD').split('\n').sort().join(','), [GUARD, RULES].sort().join(','));
  // git accepts it on the restored files: applying it would bring the edits back.
  repo.git('apply', '--check', file);
});

test('when the clone cannot show the locked release, the whole local file is saved and said so', (t) => {
  const { repo, homebase, env, lock } = installed(t, { withHistory: false });
  repo.write(GUARD, 'process.exit(0);\n');
  repo.commit('replace the guard');
  const saved = saveLocalEdits({ project: repo.root, homebase: homebase.root, lock, env });
  assert.deepEqual(saved, { file: `.lab/tmp/kit-local-edits-${kitVersion()}.patch`, paths: [GUARD] });
  const patch = readFileSync(path.join(repo.root, saved.file), 'utf8');
  assert.match(patch, /^# \.lab\/hooks\/guard\.mjs: the locked release's copy could not be read from the homebase clone, so the whole local file follows\.\n/);
  assert.match(patch, /^\+process\.exit\(0\);$/m);
});

test('a kit file that was deleted is not an edit to save', (t) => {
  const { repo, homebase, env, lock } = installed(t);
  repo.git('rm', '-q', GUARD);
  repo.commit('delete the guard');
  assert.equal(saveLocalEdits({ project: repo.root, homebase: homebase.root, lock, env }), null);
});
