// The installer and the release step (PROTOCOL.md sections 12 and 14).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { buildRelease, installProblems, KIT, kitVersion, listTree, outOfDate, proposeCommands, runInstall, widgetHooksDiffer, writeKit } from '../bin/installer.mjs';
import { checkKitReceipt } from '../files/.lab/lib/gate-run.mjs';
import { MERGE_TARGETS } from '../files/.lab/lib/merge.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { kitDrift, MIN_CLAUDE_CODE } from '../files/.lab/lib/start.mjs';
import { homebaseClone, makeRepo } from './helpers.mjs';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const schema = (name) => readJson(path.join(KIT, 'files', '.lab', 'schemas', `${name}.schema.json`));
const lab = readJson(path.join(KIT, 'merge', 'settings.lab.json'));
const NOW = new Date('2026-12-19T17:31:36.123Z');
const COMMIT = 'a'.repeat(40);
const PACKAGE = {
  name: 'pilot',
  private: true,
  scripts: { typecheck: 'tsc -b', lint: 'eslint .', build: 'vite build', test: 'vitest' },
  devDependencies: { vitest: '5.1.2', '@playwright/test': '1.60.0' },
};

// An existing project: its own settings, CLAUDE.md and .gitignore, on main.
function project(t, { packageJson = PACKAGE } = {}) {
  const repo = makeRepo(t);
  if (packageJson) repo.write('package.json', `${JSON.stringify(packageJson, null, 2)}\n`);
  repo.write('.gitignore', 'node_modules/\ndist/\n');
  repo.write('CLAUDE.md', '# Pilot\n\nUse npm.\n');
  repo.write('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(npm test)'], deny: ['Bash(rm -rf /*)'] }, disableAllHooks: true }));
  repo.commit('the app');
  return repo;
}
const plainEnv = (repo) => {
  const { CLAUDECODE: _c, ...env } = repo.env;
  return env;
};

test('buildRelease describes the kit as it is in this folder', () => {
  const release = buildRelease();
  assert.deepEqual(validate(schema('release'), release), []);
  assert.equal(release.kitVersion, kitVersion());
  assert.equal(release.minClaudeCode, MIN_CLAUDE_CODE);
  assert.deepEqual(Object.keys(release.files), listTree(path.join(KIT, 'files')));
  for (const file of ['.lab/bin/lab.mjs', '.lab/hooks/guard.mjs', '.lab/rules.json', '.lab/lanes.json', '.claude/agents/lab-reviewer.md', '.claude/skills/lab/SKILL.md', '.github/workflows/lab-gate.yml']) {
    assert.match(release.files[file], /^[0-9a-f]{64}$/, file);
  }
  assert.deepEqual(Object.keys(release.merged), ['.claude/settings.json', 'CLAUDE.md', '.gitignore', '.gitattributes']);
  assert.ok(release.seeded.includes('.lab/project.json') && release.seeded.includes('docs/lab/index.md'));
  assert.ok(release.workflows.every((file) => file.startsWith('.github/workflows/')) && release.workflows.includes('.github/workflows/lab-gate.yml'));
  assert.deepEqual(release.devDependencies, { 'dependency-cruiser': '18.9.1' });
});

test('a committed release.json is never stale', () => {
  // release.json is written by `lab.mjs release` in the release PR. Once it exists, any
  // later change to a kit file without a new release fails here.
  const file = path.join(KIT, 'release.json');
  if (existsSync(file)) assert.deepEqual(readJson(file), buildRelease());
});

test('a release asks for the session widget\'s hooks as homebase has them', (t) => {
  const homebase = makeRepo(t);
  assert.equal(widgetHooksDiffer(homebase.root), false, 'homebase does not carry them');
  homebase.write('.claude/settings.json', '{"model": "opus"}');
  assert.equal(widgetHooksDiffer(homebase.root), false, 'and has no hooks at all');
  const own = { hooks: [{ type: 'command', command: 'node', args: ['x.mjs'] }] };
  const settings = { model: 'opus', hooks: { ...lab.hooks, Stop: [own, ...lab.hooks.Stop] } };
  homebase.write('.claude/settings.json', JSON.stringify(settings));
  assert.equal(widgetHooksDiffer(homebase.root), false, 'the same block, beside other hooks');
  homebase.write('.claude/settings.json', JSON.stringify(settings).replaceAll('/v1/hooks', '/v2/hooks'));
  assert.equal(widgetHooksDiffer(homebase.root), true, 'a renewed block');
  const { Interrupt: _i, ...fewer } = settings.hooks;
  homebase.write('.claude/settings.json', JSON.stringify({ hooks: fewer }));
  assert.equal(widgetHooksDiffer(homebase.root), true, 'an event less');

  // The command itself, in a homebase of its own.
  const copy = path.join(homebase.root, 'lab', 'kit');
  for (const name of ['bin', 'files', 'merge', 'seed', 'VERSION']) cpSync(path.join(KIT, name), path.join(copy, name), { recursive: true });
  const release = () => spawnSync(process.execPath, [path.join(copy, 'bin', 'lab.mjs'), 'release'], { cwd: homebase.root, encoding: 'utf8' });
  const refused = release();
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /has other hooks for the session widget than the kit\. Copy them, unedited, into merge\/settings\.lab\.json/);
  assert.equal(existsSync(path.join(copy, 'release.json')), false, 'nothing was written');
  homebase.write('.claude/settings.json', JSON.stringify(settings));
  const written = release();
  assert.equal(written.status, 0, written.stderr);
  assert.deepEqual(readJson(path.join(copy, 'release.json')), buildRelease());
});

test('proposeCommands maps what the project has, and tests straight to their runners', () => {
  assert.deepEqual(proposeCommands(PACKAGE), {
    typecheck: 'npm run typecheck', lint: 'npm run lint', build: 'npm run build', unit: 'npx vitest run', e2e: 'npx playwright test',
  });
  assert.deepEqual(proposeCommands({ scripts: { check: 'tsc -p .' } }), { typecheck: 'npm run check' });
  assert.deepEqual(proposeCommands({}), {});
  assert.deepEqual(proposeCommands(null), {});
});

test('end-to-end tests are proposed only with a Playwright config at the project root', (t) => {
  const repo = makeRepo(t);
  // Playwright is installed, and its config lives in a subfolder: the bare command would
  // find no config, so nothing is proposed.
  repo.write('tests/e2e/playwright.config.ts', 'export default {};\n');
  assert.equal(proposeCommands(PACKAGE, repo.root).e2e, undefined);
  assert.equal(proposeCommands(PACKAGE, repo.root).unit, 'npx vitest run');
  repo.write('playwright.config.mjs', 'export default {};\n');
  assert.equal(proposeCommands(PACKAGE, repo.root).e2e, 'npx playwright test');
});

test('writeKit copies, merges and seeds, and the lock matches what is on disk', (t) => {
  const repo = project(t);
  const result = writeKit({ project: repo.root, kitCommit: COMMIT, now: NOW });
  const at = (file) => path.join(repo.root, file);
  // Kit files: copied as they are, and none drifts from the lock.
  const lock = readJson(at('.lab/lock.json'));
  assert.deepEqual(validate(schema('lock'), lock), []);
  assert.deepEqual([lock.kitVersion, lock.kitCommit, lock.installedAt], [kitVersion(), COMMIT, '2026-12-19T17:31:36Z']);
  assert.deepEqual(kitDrift(repo.root, lock), []);
  assert.deepEqual(result.written, Object.keys(lock.files));
  // Merged files keep the project's own content and gain the kit's.
  const settings = readJson(at('.claude/settings.json'));
  assert.deepEqual(settings.permissions.allow, ['Bash(npm test)']);
  assert.equal(settings.permissions.deny[0], 'Bash(rm -rf /*)');
  for (const rule of lab.permissions.deny) assert.ok(settings.permissions.deny.includes(rule), rule);
  assert.deepEqual([settings.disableAllHooks, settings.includeGitInstructions], [false, false]);
  assert.deepEqual(settings.hooks, lab.hooks);
  assert.match(readFileSync(at('CLAUDE.md'), 'utf8'), /^# Pilot\n\nUse npm\.\n\n<!-- lab-kit -->\n## Lab\n/);
  assert.match(readFileSync(at('.gitignore'), 'utf8'), /^node_modules\/\ndist\/\n\n# lab-kit: begin\n\.lab\/work\/\n/);
  assert.match(readFileSync(at('.gitattributes'), 'utf8'), /\.lab\/\*\* text eol=lf/);
  // Seeds, with the commands proposed from package.json.
  const projectJson = readJson(at('.lab/project.json'));
  assert.deepEqual(validate(schema('project'), projectJson), []);
  assert.deepEqual(projectJson.commands, proposeCommands(PACKAGE, repo.root));
  assert.equal(projectJson.commands.e2e, undefined, 'no Playwright config at the root');
  assert.deepEqual([projectJson.reviews, projectJson.gateMode], ['off', 'observe']);
  for (const file of ['.lab/quarantine.json', '.dependency-cruiser.cjs', 'docs/lab/index.md', 'docs/lab/decisions/0001-adopt-lab.md']) assert.ok(existsSync(at(file)), file);
  // package.json: the lab script and the pinned devDependency, nothing else touched.
  const pkg = readJson(at('package.json'));
  assert.equal(pkg.scripts.lab, 'node .lab/bin/lab.mjs');
  assert.deepEqual(pkg.scripts.test, 'vitest');
  // The release's pin, and the coverage package at the project's own Vitest version.
  assert.deepEqual(pkg.devDependencies, { vitest: '5.1.2', '@playwright/test': '1.60.0', 'dependency-cruiser': '18.9.1', '@vitest/coverage-istanbul': '5.1.2' });
});

test('writing the kit again changes nothing, and seeded files stay the project\'s own', (t) => {
  const repo = project(t);
  writeKit({ project: repo.root, kitCommit: COMMIT, now: NOW });
  repo.commit('install');
  repo.write('docs/lab/standards.md', '# Standards\n\nOurs now.\n');
  repo.write('.lab/project.json', readFileSync(path.join(repo.root, '.lab/project.json'), 'utf8').replace('"observe"', '"enforce"'));
  repo.commit('our edits');
  const again = writeKit({ project: repo.root, kitCommit: COMMIT, now: NOW });
  assert.equal(repo.git('status', '--porcelain'), '', 'idempotent');
  assert.ok(again.kept.includes('docs/lab/standards.md') && again.kept.includes('.lab/project.json'));
  assert.deepEqual(again.seeded, []);
  // A kit file the project edited is restored: kit files are the kit's.
  writeFileSync(path.join(repo.root, '.lab', 'rules.json'), '{"rules": [], "mcpReadOnly": []}');
  writeKit({ project: repo.root, kitCommit: COMMIT, now: NOW });
  assert.equal(repo.git('status', '--porcelain'), '');
});

test('a project without a package.json still gets the kit, with nothing mapped', (t) => {
  const repo = project(t, { packageJson: null });
  writeKit({ project: repo.root, kitCommit: COMMIT, now: NOW });
  assert.equal(existsSync(path.join(repo.root, 'package.json')), false);
  assert.deepEqual(readJson(path.join(repo.root, '.lab/project.json')).commands, {});
});

test('install makes one commit on its own branch, and the installed kit works', (t) => {
  const repo = project(t);
  const homebase = homebaseClone(t);
  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env: plainEnv(repo) });
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.equal(result.branch, `lab/install-kit-${kitVersion()}`);
  assert.equal(repo.git('branch', '--show-current'), result.branch);
  assert.equal(repo.git('status', '--porcelain'), '');
  assert.equal(repo.git('log', '-1', '--format=%s'), `Install lab kit ${kitVersion()}`);
  assert.equal(repo.git('rev-list', '--count', 'main..HEAD'), '1');
  assert.match(result.lines.join('\n'), /Check the commands in \.lab\/project\.json/);
  assert.match(result.lines.at(-1), /^npm run lab -- pr --kit-install$/);
  assert.equal(readJson(path.join(repo.root, '.lab/lock.json')).kitCommit, homebase.git('rev-parse', 'HEAD'));

  // The installed command line and guard hook run from the project.
  const env = plainEnv(repo);
  const size = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'size'], { cwd: repo.root, env, encoding: 'utf8' });
  assert.match(size.stdout, /^Lane: critical /, size.stderr);
  const guard = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'hooks', 'guard.mjs')], {
    cwd: repo.root, env, encoding: 'utf8',
    input: JSON.stringify({ session_id: 's', cwd: repo.root, tool_name: 'Bash', tool_input: { command: 'git push origin main' } }),
  });
  assert.equal(guard.status, 2);
  assert.match(guard.stderr, /^lab guard G1: /);
  // .lab/work/ is ignored from the start, so the canary the hook left is not a change.
  assert.equal(repo.git('status', '--porcelain'), '');
});

test('the gate\'s kit-receipt check accepts exactly what the installer wrote', (t) => {
  const repo = project(t);
  const homebase = homebaseClone(t);
  runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env: plainEnv(repo) });
  const release = buildRelease();
  const changed = repo.git('diff', '--name-only', 'main...HEAD').split('\n').map((file) => ({ path: file, content: readFileSync(path.join(repo.root, file), 'utf8') }));
  const receipt = { kind: 'kit-install', kitVersion: release.kitVersion, kitCommit: readJson(path.join(repo.root, '.lab/lock.json')).kitCommit, files: release.files };
  // What the gate reads from homebase at the kit commit, and from main.
  const mergeSources = Object.fromEntries(Object.entries(MERGE_TARGETS).map(([target, m]) => [target, readFileSync(path.join(KIT, 'merge', m.source), 'utf8')]));
  const onMain = new Set(repo.git('ls-tree', '-r', '--name-only', 'main').split('\n'));
  const baseContent = (file) => (onMain.has(file) ? repo.git('show', `main:${file}`) : null);
  const check = (files) => checkKitReceipt({ receipt, source: { merged: true, release, mergeSources }, lockVersion: null, changed: files, baseContent });
  assert.deepEqual(check(changed), { ok: true });
  // A merged file with one more line than the merge gives does not hold.
  const loosened = changed.map((file) => (file.path === '.claude/settings.json' ? { ...file, content: file.content.replace('"disableAllHooks": false', '"disableAllHooks": true') } : file));
  assert.match(check(loosened).reason, /\.claude\/settings\.json is not what merging the release into main's copy gives/);
  // One extra file, or one kit file altered, and it does not hold.
  assert.match(check([...changed, { path: 'src/backdoor.ts', content: 'x' }]).reason, /not part of the kit release/);
  const tampered = changed.map((file) => (file.path === '.lab/rules.json' ? { ...file, content: '{}' } : file));
  assert.match(check(tampered).reason, /\.lab\/rules\.json differs from the release/);
});

test('the installer refuses from a session, from a stale homebase and on a project that is not ready', (t) => {
  const repo = project(t);
  const homebase = homebaseClone(t);
  const problems = (overrides = {}) => installProblems({ project: repo.root, homebase: homebase.root, mode: 'install', env: plainEnv(repo), ...overrides });
  assert.deepEqual(problems(), []);
  assert.match(problems({ env: { ...plainEnv(repo), CLAUDECODE: '1' } }).join('\n'), /close every session and use a plain PowerShell window/);
  assert.match(problems({ mode: 'update' }).join('\n'), /the kit is not installed here: use `install`/);
  assert.match(problems({ mode: 'repair' }).join('\n'), /not installed here/);

  repo.write('notes.txt', 'x');
  assert.match(problems().join('\n'), /the project has uncommitted changes/);
  repo.commit('notes');
  repo.git('switch', '-q', '-c', 'feature');
  assert.match(problems().join('\n'), /the project is not on main/);
  repo.git('switch', '-q', 'main');

  homebase.write('lab/kit/VERSION', '9.9.9\n');
  assert.match(problems().join('\n'), /homebase has local changes under lab\/kit/);
  homebase.commit('unmerged kit work');
  assert.match(problems().join('\n'), /homebase main is not at origin\/main/);
  homebase.git('switch', '-q', '-c', 'lab/kit-work');
  assert.match(problems().join('\n'), /homebase is not on main/);
  // Taking the kit out needs nothing of homebase's.
  assert.deepEqual(problems({ mode: 'uninstall' }), ['the kit is not installed here']);
  const notARepo = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'lab-kit-none-')));
  t.after(() => rmSync(notARepo, { recursive: true, force: true }));
  assert.match(problems({ project: notARepo }).join('\n'), /not a git repository with a first commit/);
  assert.match(problems({ homebase: notARepo }).join('\n'), /homebase cannot be read as a git clone/);
  const refused = runInstall({ project: notARepo, homebase: homebase.root, mode: 'install', env: plainEnv(repo) });
  assert.deepEqual([refused.ok, refused.lines[0]], [false, 'The installer cannot run:']);
});

test('install and update ask GitHub whether homebase is up to date, and change nothing in it', (t) => {
  const repo = project(t);
  const homebase = homebaseClone(t);
  const env = plainEnv(repo);
  const problems = (mode) => installProblems({ project: repo.root, homebase: homebase.root, mode, env });
  runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env });
  repo.git('switch', '-q', 'main');
  assert.deepEqual(problems('install'), [`the branch lab/install-kit-${kitVersion()} is there from an earlier run. If its pull request is still open, go on with that one. If not, delete the branch: git branch -D lab/install-kit-${kitVersion()}`]);
  repo.git('merge', '-q', '--ff-only', `lab/install-kit-${kitVersion()}`);
  repo.git('branch', '-q', '-D', `lab/install-kit-${kitVersion()}`);
  assert.deepEqual([problems('update'), problems('repair')], [[], []]);

  // A release that the clone does not have yet. The command names the folder, since the
  // installer is run from another one.
  homebase.publish('a newer kit');
  const refs = homebase.git('show-ref');
  const behind = `homebase is out of date: GitHub has a newer main. Run \`git -C "${homebase.root}" pull\`, then this command again`;
  assert.deepEqual(problems('update'), [behind]);
  assert.ok(problems('install').includes(behind));
  // The branch of the last update has the name that the old clone gives to this one.
  repo.git('branch', `lab/kit-${kitVersion()}`);
  assert.deepEqual(problems('update'), [behind]);
  repo.git('branch', '-q', '-D', `lab/kit-${kitVersion()}`);
  // Repair puts back the release that is installed, so an older clone is the right one.
  assert.deepEqual([problems('repair'), problems('uninstall')], [[], []]);
  assert.equal(homebase.git('show-ref'), refs);
  homebase.git('pull', '--quiet');
  assert.deepEqual(problems('update'), []);
  // A branch whose name ends like main's is not main.
  homebase.git('-C', homebase.github, 'branch', 'claude/refs/heads/main', 'main~1');
  assert.deepEqual(problems('update'), []);

  // With no answer nobody knows how old the clone is.
  homebase.git('remote', 'set-url', 'origin', `${homebase.github}-gone`);
  const [unanswered, ...others] = problems('update');
  assert.match(unanswered, /^homebase may be out of date: GitHub could not be asked \(fatal: .*github\.git-gone.*\)\. Run `git -C ".*" pull`, then this command again$/);
  assert.deepEqual([others, problems('repair')], [[], []]);
});

test('homebase may be out of date when GitHub does not answer in time', async (t) => {
  // The system takes the connection, and nothing ever comes back.
  const connections = [];
  const silent = createServer((connection) => connections.push(connection)).listen(0, '127.0.0.1');
  // On Windows the time limit ends the program that started git, not git itself. That one
  // stays in the clone until its connection ends, so this comes before the clone is removed.
  t.after(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    for (const connection of connections) connection.destroy();
    silent.close();
  });
  const homebase = homebaseClone(t);
  await once(silent, 'listening');
  homebase.git('remote', 'set-url', 'origin', `git://127.0.0.1:${silent.address().port}/homebase.git`);
  assert.match(outOfDate(homebase.root, homebase.env, 1), /^homebase may be out of date: GitHub could not be asked \(no answer in 1 seconds\)\. /);
});

test('a file the kit has a part in and cannot read stops the installer before it changes anything', (t) => {
  const homebase = homebaseClone(t);
  for (const [file, text, reason] of [
    ['.claude/settings.json', '{\n  // mine\n  "model": "opus"\n}\n', /^the installer cannot read \.claude\/settings\.json: .+\. JSON has no comments and no comma after the last entry: take them out and commit that first$/],
    ['.claude/settings.json', '["model"]\n', /^the installer cannot read \.claude\/settings\.json: settings must be objects/],
    ['package.json', '{"name": "app",}\n', /^the installer cannot read package\.json: .+\. JSON has no comments/],
    ['CLAUDE.md', '# App\n\n<!-- lab-kit -->\nno end\n', /^the installer cannot read CLAUDE\.md: CLAUDE\.md holds half a lab-kit block: fix it by hand first$/],
  ]) {
    const repo = project(t);
    repo.write(file, text);
    repo.commit('a file of the project');
    const options = { project: repo.root, homebase: homebase.root, mode: 'install', env: plainEnv(repo) };
    const problems = installProblems(options);
    assert.equal(problems.length, 1, `${file}: ${problems.join('; ')}`);
    assert.match(problems[0], reason);
    assert.equal(runInstall(options).ok, false);
    assert.equal(repo.git('branch', '--show-current'), 'main');
    assert.equal(repo.git('status', '--porcelain'), '');
  }
});

test('a mistake in one of the kit\'s own two files stops an update before it changes anything', (t) => {
  const repo = project(t);
  const homebase = homebaseClone(t);
  const options = { project: repo.root, homebase: homebase.root, env: plainEnv(repo) };
  const { branch } = runInstall({ ...options, mode: 'install' });
  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--ff-only', branch);
  repo.git('branch', '-q', '-d', branch);
  for (const file of ['.lab/project.json', '.lab/lock.json']) {
    const text = readFileSync(path.join(repo.root, file), 'utf8');
    repo.write(file, text.replace(/\n\}\n$/, ',\n}\n'));
    repo.commit('a comma too many');
    for (const mode of ['update', 'repair', 'install']) {
      const { ok, lines } = runInstall({ ...options, mode });
      assert.equal(ok, false);
      const about = lines.filter((line) => line.includes(`the installer cannot read ${file}: `));
      assert.equal(about.length, 1, lines.join('\n'));
      assert.match(about[0], /no comma after the last entry: take them out and commit that first$/);
      // Without the lock nothing can be said of the kit that is there.
      if (file.endsWith('lock.json')) assert.equal(lines.length, 2, lines.join('\n'));
      assert.deepEqual([repo.git('branch', '--show-current'), repo.git('status', '--porcelain')], ['main', '']);
    }
    // What the project keeps is no reason to keep the kit.
    const left = installProblems({ ...options, mode: 'uninstall' });
    assert.equal(left.length, file.endsWith('lock.json') ? 1 : 0, left.join('\n'));
    repo.write(file, text);
    repo.commit('without it');
  }
  assert.deepEqual(installProblems({ ...options, mode: 'update' }), []);
});

test('a byte order mark, which some Windows editors write, stops nothing', (t) => {
  const repo = project(t);
  const homebase = homebaseClone(t);
  const env = plainEnv(repo);
  const read = (file) => readFileSync(path.join(repo.root, file), 'utf8');
  const mark = (file, text) => repo.write(file, `\ufeff${text}`);
  mark('.claude/settings.json', '{"model": "opus"}\n');
  mark('package.json', read('package.json'));
  const base = repo.commit('written by an editor that marks its files');
  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env });
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.equal(JSON.parse(read('.claude/settings.json')).model, 'opus');
  assert.equal(JSON.parse(read('package.json')).scripts.lab, 'node .lab/bin/lab.mjs');
  // The gate reads main's marked files the same way.
  const files = ['.claude/settings.json', 'package.json'];
  const release = buildRelease();
  const mergeSources = { '.claude/settings.json': readFileSync(path.join(KIT, 'merge', 'settings.lab.json'), 'utf8') };
  assert.deepEqual(
    checkKitReceipt({
      receipt: { kind: 'kit-install', kitVersion: kitVersion(), kitCommit: 'a'.repeat(40) },
      source: { merged: true, release, mergeSources },
      lockVersion: null,
      changed: files.map((file) => ({ path: file, content: read(file) })),
      baseContent: (file) => repo.git('show', `${base}:${file}`),
    }),
    { ok: true },
  );
  // And uninstall reads them too.
  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--ff-only', result.branch);
  const own = ['.claude/settings.json', 'package.json', '.lab/lock.json', '.lab/project.json'];
  for (const file of own) mark(file, read(file));
  repo.commit('marked again');
  const again = runInstall({ project: repo.root, homebase: homebase.root, mode: 'repair', env });
  assert.equal(again.ok, true, again.lines.join('\n'));
  repo.git('switch', '-q', 'main');
  assert.equal(runInstall({ project: repo.root, homebase: homebase.root, mode: 'uninstall', env }).ok, true);
  assert.deepEqual(JSON.parse(read('.claude/settings.json')), { model: 'opus' });
});

test('update: same version changes nothing, an older kit is refused, and install twice is refused', (t) => {
  const repo = project(t);
  const homebase = homebaseClone(t);
  const env = plainEnv(repo);
  runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env });
  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--ff-only', `lab/install-kit-${kitVersion()}`);
  assert.match(installProblems({ project: repo.root, homebase: homebase.root, mode: 'install', env }).join('\n'), new RegExp(`already installed \\(${kitVersion()}\\): use \`update\``));
  const same = runInstall({ project: repo.root, homebase: homebase.root, mode: 'update', env });
  assert.equal(same.ok, true);
  assert.match(same.lines[0], /^Nothing to change: the project already holds kit /);
  assert.deepEqual([repo.git('branch', '--show-current'), repo.git('branch', '--list', 'lab/kit-*')], ['main', ''], 'no empty branch stays behind');
  // The branch of the update is often still there after the merge.
  repo.git('branch', `lab/kit-${kitVersion()}`);
  const left = installProblems({ project: repo.root, homebase: homebase.root, mode: 'update', env });
  assert.deepEqual(left, [`the project already holds kit ${kitVersion()}, the release in homebase. The branch lab/kit-${kitVersion()} is left from that update. To delete it: git branch -D lab/kit-${kitVersion()}`]);
  // On the branch of an update that is not merged yet, main does not hold the release.
  repo.git('switch', '-q', `lab/kit-${kitVersion()}`);
  assert.deepEqual(installProblems({ project: repo.root, homebase: homebase.root, mode: 'update', env }), [
    'the project is not on main: run `git switch main; git pull`',
    `the branch lab/kit-${kitVersion()} is there from an earlier run. If its pull request is still open, go on with that one. If not, delete the branch: git branch -D lab/kit-${kitVersion()}`,
  ]);
  repo.git('switch', '-q', 'main');
  repo.git('branch', '-q', '-D', `lab/kit-${kitVersion()}`);
  // An older kit in the homebase clone: a downgrade.
  const old = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'lab-kit-old-')));
  t.after(() => rmSync(old, { recursive: true, force: true }));
  writeFileSync(path.join(old, 'VERSION'), '0.0.9\n');
  assert.match(installProblems({ project: repo.root, homebase: homebase.root, mode: 'update', env, kit: old }).join('\n'), new RegExp(`kit 0\\.0\\.9 is older than the installed ${kitVersion()}: downgrades are refused`));
  assert.match(installProblems({ project: repo.root, homebase: homebase.root, mode: 'repair', env, kit: old }).join('\n'), new RegExp(`repair restores the locked release \\(${kitVersion()}\\)`));
});

test('repair restores a kit file that was changed, on its own branch', (t) => {
  const repo = project(t);
  const homebase = homebaseClone(t);
  const env = plainEnv(repo);
  runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env });
  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--ff-only', `lab/install-kit-${kitVersion()}`);
  repo.write('.lab/hooks/guard.mjs', 'process.exit(0);\n');
  repo.commit('break the guard');
  const lock = readJson(path.join(repo.root, '.lab/lock.json'));
  assert.deepEqual(kitDrift(repo.root, lock).map((d) => d.path), ['.lab/hooks/guard.mjs']);
  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'repair', env });
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.deepEqual([result.branch, repo.git('log', '-1', '--format=%s')], ['lab/repair', `Repair lab kit ${kitVersion()}`]);
  assert.deepEqual(kitDrift(repo.root, lock), []);
  assert.equal(repo.git('diff', '--name-only', 'main...HEAD'), '.lab/hooks/guard.mjs');
  // The branch of that run is in the way of the next one, and git's own error says little.
  repo.git('switch', '-q', 'main');
  const again = runInstall({ project: repo.root, homebase: homebase.root, mode: 'repair', env });
  assert.deepEqual([again.ok, again.lines.slice(1)], [false, ['- the branch lab/repair is there from an earlier run. If its pull request is still open, go on with that one. If not, delete the branch: git branch -D lab/repair']]);
  assert.equal(repo.git('branch', '--show-current'), 'main');
});

test('files the lab left behind do not count as uncommitted changes', (t) => {
  const repo = project(t);
  const homebase = homebaseClone(t);
  const env = plainEnv(repo);
  const problems = () => installProblems({ project: repo.root, homebase: homebase.root, mode: 'install', env });
  assert.deepEqual(problems(), []);
  // What an abandoned install leaves on main: a doctor run's canary record and reports.
  repo.write('.lab/work/canary.json', '{}\n');
  repo.write('.lab/tmp/report-unit.json', '{}\n');
  repo.write('lab-repro/R1-1-1.test.ts', 'it("x", () => {});\n');
  repo.write('lab-reviews/2026-12-21-stage-1.docx', 'x');
  assert.deepEqual(problems(), []);
  // Anything else untracked still stops it, a file elsewhere under .lab/ included.
  repo.write('.lab/project.json', '{}\n');
  assert.deepEqual(problems(), ['the project has uncommitted changes']);
  rmSync(path.join(repo.root, '.lab', 'project.json'));
  repo.write('src/new.ts', 'export const x = 1;\n');
  assert.deepEqual(problems(), ['the project has uncommitted changes']);
});
