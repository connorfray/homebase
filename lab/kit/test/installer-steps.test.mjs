// What the installer does after writing the kit (PROTOCOL.md section 12): it fires the new
// guard before committing, and with a runner it installs packages, writes the lint
// baseline and runs doctor.

import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { askCommands, buildRelease, COMMAND_NAMES, guardCanary, KIT, kitVersion, proposalsFor, runInstall, writeKit } from '../bin/installer.mjs';
import { checkKitReceipt } from '../files/.lab/lib/gate-run.mjs';
import { MERGE_TARGETS } from '../files/.lab/lib/merge.mjs';
import { makeRepo } from './helpers.mjs';

const BRANCH = `lab/install-kit-${kitVersion()}`;

function setup(t, pkg = { name: 'pilot', private: true, scripts: { lint: 'eslint .' } }) {
  const repo = makeRepo(t);
  repo.write('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
  repo.commit('the app');
  const homebase = makeRepo(t);
  homebase.git('update-ref', 'refs/remotes/origin/main', 'main');
  const { CLAUDECODE: _c, ...env } = repo.env;
  return { repo, homebase, env };
}
// A stand-in for the command line's runner: it records each command and answers as told.
function runner(answers = {}) {
  const ran = [];
  const run = (command, cwd) => {
    ran.push(command);
    const answer = answers[command] ?? {};
    if (answer.write) for (const [file, text] of Object.entries(answer.write)) writeFileSync(path.join(cwd, file), text);
    return { status: answer.status ?? 0, stdout: answer.stdout ?? '', stderr: answer.stderr ?? '' };
  };
  return { ran, run };
}

test('the guard canary: the installed guard denies a force push and lets a harmless command through', (t) => {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.commit('install the kit');
  const { CLAUDECODE: _c, ...env } = repo.env;
  assert.equal(guardCanary(repo.root, env), null);
  // A guard that lets everything through.
  repo.write('.lab/hooks/guard.mjs', 'process.exit(0);\n');
  assert.match(guardCanary(repo.root, env), /^a force push was not denied by a guard rule \(exit 0: no message\)$/);
  // A guard that crashes: exit 1 is not a denial by a rule.
  repo.write('.lab/hooks/guard.mjs', "throw new Error('boom');\n");
  assert.match(guardCanary(repo.root, env), /^a force push was not denied by a guard rule \(exit 1: /);
  // A guard that denies everything.
  repo.write('.lab/hooks/guard.mjs', "process.stderr.write('lab guard G1: no\\n');\nprocess.exit(2);\n");
  assert.equal(guardCanary(repo.root, env), '`git status` was denied (lab guard G1: no)');
});

test('a kit whose guard does not answer is not committed', (t) => {
  const { repo, homebase, env } = setup(t);
  // A copy of the kit with a guard that lets everything through.
  const brokenKit = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'lab-kit-broken-')));
  t.after(() => rmSync(brokenKit, { recursive: true, force: true }));
  for (const part of ['VERSION', 'files', 'merge', 'seed']) cpSync(path.join(KIT, part), path.join(brokenKit, part), { recursive: true });
  writeFileSync(path.join(brokenKit, 'files', '.lab', 'hooks', 'guard.mjs'), 'process.exit(0);\n');
  const { ran, run } = runner();
  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env, kit: brokenKit, run });
  assert.equal(result.ok, false);
  assert.match(result.lines[0], /^The guard just written does not answer as it should: a force push was not denied by a guard rule/);
  assert.equal(result.lines[1], `Nothing was committed. The files are on branch ${BRANCH}.`);
  assert.equal(result.lines[2], `To go back: git reset --hard ; git clean -fd -e .lab/work -e .lab/tmp -e lab-repro -e lab-reviews ; git switch main ; git branch -D ${BRANCH}`);
  assert.equal(repo.git('log', '-1', '--format=%s'), 'the app');
  assert.deepEqual(ran, [], 'no package was installed for a kit that is refused');
});

test('with a runner the installer installs packages, writes the baseline and runs doctor, then commits', (t) => {
  // The project has ESLint, so the installer maps it directly and a baseline is due.
  const { repo, homebase, env } = setup(t, { name: 'pilot', private: true, scripts: { lint: 'eslint .' }, devDependencies: { eslint: '9.39.5' } });
  const { ran, run } = runner({
    'npm install': { write: { 'package-lock.json': '{"lockfileVersion": 3, "packages": {}}\n' } },
    'node .lab/bin/lab.mjs baseline': { stdout: 'Baseline written: 2 known lint problems in .lab/baseline.json. Commit it by PR.\n', write: { '.lab/baseline.json': '{"mainSha": "x", "entries": []}\n' } },
    'node .lab/bin/lab.mjs doctor': { status: 1, stdout: 'ok   kit files: kit 0.1.0\nFAIL gitleaks: gitleaks was not found\n       Fix: Laptop: winget install --id Gitleaks.Gitleaks.\nnote project agents: the guard blocks 1 of 1\n       Fix: list it.\n?    fork mode: not in a Claude Code session\nDoctor: 1 checks failed.\n' },
  });
  const first = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env, run });
  assert.equal(first.ok, true, first.lines.join('\n'));
  assert.deepEqual(ran, ['npm install', 'node .lab/bin/lab.mjs baseline', 'node .lab/bin/lab.mjs doctor']);
  assert.equal(JSON.parse(readFileSync(path.join(repo.root, '.lab', 'project.json'), 'utf8')).commands.lint, 'npx eslint . --max-warnings 0');
  assert.ok(first.lines.includes('`npm install` ran, and the lockfile is in the commit.'));
  assert.ok(first.lines.includes('Baseline written: 2 known lint problems in .lab/baseline.json. Commit it by PR.'));
  // A failing doctor is reported with its fix, and does not stop the install.
  assert.ok(first.lines.includes('FAIL gitleaks: gitleaks was not found') && first.lines.includes('       Fix: Laptop: winget install --id Gitleaks.Gitleaks.') && first.lines.includes('Doctor: 1 checks failed.'));
  assert.equal(first.lines.some((line) => line.startsWith('ok ')), false, 'the passing checks are not repeated');
  // A note is shown with its fix; a check that could not run and has no fix is not.
  assert.equal(first.lines[first.lines.indexOf('       Fix: list it.') - 1], 'note project agents: the guard blocks 1 of 1');
  assert.equal(first.lines.some((line) => line.startsWith('?')), false);
  assert.equal(first.lines.at(-2), 'Then:');
  assert.equal(first.lines.some((line) => line.includes('Run `npm install`')), false);
  assert.equal(repo.git('status', '--porcelain'), '');
  const committed = repo.git('diff', '--name-only', 'main...HEAD').split('\n');
  assert.ok(committed.includes('package-lock.json') && committed.includes('.lab/baseline.json'), 'the lockfile and the baseline are in the commit');

  // A project on Biome gets Biome mapped directly, and a baseline too.
  const biome = setup(t, { name: 'pilot', private: true, scripts: { lint: 'biome check' }, devDependencies: { '@biomejs/biome': '2.6.11' } });
  const withBiome = runner();
  runInstall({ project: biome.repo.root, homebase: biome.homebase.root, mode: 'install', env: biome.env, run: withBiome.run });
  assert.deepEqual(withBiome.ran, ['npm install', 'node .lab/bin/lab.mjs baseline', 'node .lab/bin/lab.mjs doctor']);
  assert.equal(JSON.parse(readFileSync(path.join(biome.repo.root, '.lab', 'project.json'), 'utf8')).commands.lint, 'npx biome lint .');

  // A project on a linter the lab cannot count keeps its own script, and no baseline
  // is taken.
  const other = setup(t, { name: 'pilot', private: true, scripts: { lint: 'oxlint' }, devDependencies: { oxlint: '1.0.0' } });
  const second = runner();
  runInstall({ project: other.repo.root, homebase: other.homebase.root, mode: 'install', env: other.env, run: second.run });
  assert.deepEqual(second.ran, ['npm install', 'node .lab/bin/lab.mjs doctor']);
  assert.equal(JSON.parse(readFileSync(path.join(other.repo.root, '.lab', 'project.json'), 'utf8')).commands.lint, 'npm run lint');
});

test('the prompt: Enter accepts, a dash leaves a command unmapped, text replaces it', async () => {
  const proposed = { typecheck: 'npm run typecheck', lint: 'npm run lint', unit: 'npx vitest run', build: 'npm run build' };
  // The answers, in the order the commands are asked about.
  const answers = { typecheck: '', lint: 'npx biome check', depcruise: '  npx depcruise apps packages  ', unit: '', build: '-', migrations: '', e2e: '-' };
  const asked = [];
  const commands = await askCommands({ proposed, ask: async (question) => { asked.push(question); return answers[question.split(':')[0]]; } });
  assert.deepEqual(asked.map((question) => question.split('\n')[0]), [
    'typecheck: npm run typecheck', 'lint: npm run lint', 'depcruise: UNMAPPED', 'unit: npx vitest run', 'build: npm run build', 'migrations: UNMAPPED', 'e2e: UNMAPPED',
  ]);
  assert.equal(asked.length, COMMAND_NAMES.length);
  assert.match(asked[0], /Enter keeps this, - leaves it UNMAPPED, or type the command: $/);
  assert.deepEqual(commands, {
    typecheck: 'npm run typecheck',            // Enter: accepted
    lint: 'npx biome check',                   // replaced
    depcruise: 'npx depcruise apps packages',  // typed where nothing was proposed
    unit: 'npx vitest run',                    // Enter: accepted
    // build: a dash left it UNMAPPED; migrations and e2e were unmapped and stay so
  });
  assert.deepEqual(await askCommands({ proposed: {}, ask: async () => '' }), {});
});

test('the prompt is for a first install, and what Connor settles is what gets written', (t) => {
  const { repo, homebase, env } = setup(t, { name: 'pilot', private: true, scripts: { typecheck: 'tsc -b', build: 'vite build' }, devDependencies: { vitest: '5.1.2' } });
  assert.deepEqual(proposalsFor({ project: repo.root }), { typecheck: 'npm run typecheck', build: 'npm run build', unit: 'npx vitest run' });
  assert.deepEqual(Object.keys(proposalsFor({ project: repo.root, fresh: true })), ['typecheck', 'lint', 'unit', 'build', 'e2e']);
  const settled = { typecheck: 'npx tsc -b', unit: 'npx vitest run' };
  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env, commands: settled });
  assert.equal(result.ok, true, result.lines.join('\n'));
  const project = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'project.json'), 'utf8'));
  assert.deepEqual(project.commands, settled);
  // Once the project has its project.json there is nothing to ask: it is the project's own.
  assert.equal(proposalsFor({ project: repo.root }), null);
  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--ff-only', BRANCH);
  repo.write('.lab/hooks/guard.mjs', `${readFileSync(path.join(repo.root, '.lab', 'hooks', 'guard.mjs'), 'utf8')}// drift\n`);
  repo.commit('drift');
  runInstall({ project: repo.root, homebase: homebase.root, mode: 'repair', env, commands: { unit: 'something else' } });
  assert.deepEqual(JSON.parse(readFileSync(path.join(repo.root, '.lab', 'project.json'), 'utf8')).commands, settled, 'a repair does not touch the commands');
});

test('a run that anything stops halfway says so, and the way back that it names leads back', (t) => {
  const { repo, homebase, env } = setup(t);
  // What an install that was given up has left. Main does not ignore it.
  const kept = ['.lab/work/plan.md', '.lab/tmp/doctor.json', 'lab-repro/a.test.mjs', 'lab-reviews/r1.md'];
  for (const file of kept) repo.write(file, 'kept\n');
  // The installer's own try of the guard leaves its record there too.
  const seen = () => [repo.git('status', '--porcelain', '--untracked-files=all').replace('?? .lab/work/canary.json\n', ''), repo.git('branch', '--list'), repo.git('log', '-1', '--format=%s')];
  const before = seen();
  // A hook of the project's own that turns the commit down, when all the files are staged.
  const hook = path.join(repo.root, '.git', 'hooks', 'pre-commit');
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, '#!/bin/sh\necho "no commits on a Friday" >&2\nexit 1\n', { mode: 0o755 });
  const { run } = runner();
  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env, run });
  assert.deepEqual([result.ok, result.branch, result.lines[0]], [false, BRANCH, 'The installer stopped:']);
  assert.match(result.lines.join('\n'), /no commits on a Friday/);
  assert.ok(result.lines.includes(`Nothing was committed. The files are on branch ${BRANCH}.`));
  assert.equal(repo.git('branch', '--show-current'), BRANCH);
  const back = result.lines.at(-1);
  assert.match(back, /^To go back: git reset --hard ; /);
  for (const command of back.replace('To go back: ', '').split(' ; ')) repo.git(...command.split(' ').slice(1));
  assert.deepEqual(seen(), before);
  assert.deepEqual(readdirSync(repo.root).sort(), ['.git', '.lab', 'README.md', 'lab-repro', 'lab-reviews', 'package.json']);
  for (const file of kept) assert.equal(readFileSync(path.join(repo.root, file), 'utf8'), 'kept\n', file);
});

test('a failed npm install stops before the commit; without a runner the steps are printed', (t) => {
  const { repo, homebase, env } = setup(t);
  const { ran, run } = runner({ 'npm install': { status: 1, stderr: 'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/nope\n' } });
  const failed = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env, run });
  assert.equal(failed.ok, false);
  assert.equal(failed.lines[0], '`npm install` failed (exit 1):');
  assert.ok(failed.lines.includes('npm error code E404'));
  assert.ok(failed.lines.includes(`Nothing was committed. The files are on branch ${BRANCH}.`));
  assert.deepEqual(ran, ['npm install']);
  assert.equal(repo.git('log', '-1', '--format=%s'), 'the app');

  const other = setup(t);
  const printed = runInstall({ project: other.repo.root, homebase: other.homebase.root, mode: 'install', env: other.env });
  assert.equal(printed.ok, true);
  assert.ok(printed.lines.includes('Run `npm install`, commit the lockfile, then:'));
});

test('an update keeps the project\'s lint baseline, and its commit passes the gate\'s kit check', (t) => {
  // Found on the pilot app: the update to 0.1.2 took the baseline again, and lab-gate
  // failed the PR for changing a file that is not the kit's.
  const { repo, homebase, env } = setup(t, { name: 'pilot', private: true, scripts: { lint: 'eslint .' }, devDependencies: { eslint: '9.39.5' } });
  repo.write('.gitignore', 'node_modules/\n');
  repo.commit('ignore packages');
  const baseline = (mainSha) => ({ 'node .lab/bin/lab.mjs baseline': { stdout: 'Baseline written.\n', write: { '.lab/baseline.json': `${JSON.stringify({ mainSha, entries: [] })}\n` } } });
  assert.equal(runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env, run: runner(baseline('a'.repeat(40))).run }).ok, true);
  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--ff-only', BRANCH);
  // The project's own edits to its files, which an update must keep.
  const projectFile = path.join(repo.root, '.lab', 'project.json');
  writeFileSync(projectFile, `${JSON.stringify({ ...JSON.parse(readFileSync(projectFile, 'utf8')), extraAgents: ['music-theorist'] }, null, 2)}\n`);
  repo.commit('allow our own agent');

  // A later release of the kit: one file changed, and its version.
  const newer = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'lab-kit-newer-')));
  t.after(() => rmSync(newer, { recursive: true, force: true }));
  for (const part of ['files', 'merge', 'seed']) cpSync(path.join(KIT, part), path.join(newer, part), { recursive: true });
  writeFileSync(path.join(newer, 'VERSION'), '9.0.0\n');
  const changed = path.join(newer, 'files', '.lab', 'lib', 'glob.mjs');
  writeFileSync(changed, `${readFileSync(changed, 'utf8')}// changed\n`);
  const second = runner(baseline('b'.repeat(40)));
  const update = runInstall({ project: repo.root, homebase: homebase.root, mode: 'update', env, kit: newer, run: second.run });
  assert.equal(update.ok, true, update.lines.join('\n'));
  assert.deepEqual(second.ran, ['npm install', 'node .lab/bin/lab.mjs doctor'], 'the baseline is not taken again');

  // Every file the update's commit changed, as the gate reads them.
  const paths = repo.git('diff', '--name-only', 'main...HEAD').split('\n').filter(Boolean);
  assert.deepEqual(paths.sort(), ['.lab/lib/glob.mjs', '.lab/lock.json']);
  const lock = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'lock.json'), 'utf8'));
  const show = (ref, file) => {
    try {
      return repo.git('show', `${ref}:${file}`);
    } catch {
      return null;
    }
  };
  const text = (file) => `${show('HEAD', file)}\n`;
  const verdict = (files) => checkKitReceipt({
    receipt: { kind: 'kit-update', kitVersion: lock.kitVersion, kitCommit: lock.kitCommit, files: lock.files },
    source: { merged: true, release: buildRelease(newer), mergeSources: Object.fromEntries(Object.entries(MERGE_TARGETS).map(([target, m]) => [target, readFileSync(path.join(newer, 'merge', m.source), 'utf8')])) },
    lockVersion: kitVersion(),
    changed: files.map((file) => ({ path: file, content: text(file) })),
    baseContent: (file) => show('main', file),
  });
  assert.deepEqual(verdict(paths), { ok: true });
  // The gate was right to fail it: a kit PR that does change the baseline is refused.
  assert.match(verdict([...paths, '.lab/baseline.json']).reason, /^\.lab\/baseline\.json is not part of the kit release$/);
});
