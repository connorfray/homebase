// The kit installer (PROTOCOL.md section 12): what `lab.mjs install`, `update`, `repair`
// and `release` do. It runs from a homebase clone, in a plain PowerShell window with no
// Claude Code session open, since it writes the paths the guard protects.
//
//   files/   copied as they are (kit-owned; the lock records each file's digest)
//   merge/   merged into the project's own files by key
//   seed/    written once; the project owns them from then on

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { MERGE_TARGETS, parseJson, unmergeClaudeMd, unmergeLines, unmergeSettings } from '../files/.lab/lib/merge.mjs';
import { digestText } from '../files/.lab/lib/receipt.mjs';
import { isCountable } from '../files/.lab/lib/redbase.mjs';
import { assertValid } from '../files/.lab/lib/schema.mjs';
import { kitDrift, MIN_CLAUDE_CODE } from '../files/.lab/lib/start.mjs';

export const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
// The release's own pins. dependency-cruiser 18.9.1 is the version section 5 was tested on.
export const DEV_DEPENDENCIES = { 'dependency-cruiser': '18.9.1' };
// Added at the project's own Vitest version, so it is not a pin of the release.
export const COVERAGE_PACKAGE = '@vitest/coverage-istanbul';
// Where each merge file goes, and how it is merged in.
const MERGES = Object.entries(MERGE_TARGETS).map(([target, m]) => ({ target, ...m }));
// package.json scripts the installer proposes as lab commands, when the project has them.
const PROPOSALS = { typecheck: ['typecheck', 'check', 'tsc'], lint: ['lint'], build: ['build'] };
// The commands of a repo made by `install --new`, mapped to the files in seed/new/. Unit
// and end-to-end tests go straight to their runners, so `lab check` can add a report.
export const NEW_COMMANDS = {
  typecheck: 'npm run typecheck',
  lint: 'npx eslint . --max-warnings 0',
  unit: 'npx vitest run',
  build: 'npm run build --workspaces --if-present',
  e2e: 'npx playwright test',
};

const readJson = (path) => parseJson(readFileSync(path, 'utf8'));
const schemaOf = (name) => readJson(join(KIT, 'files', '.lab', 'schemas', `${name}.schema.json`));

// Every file under a folder, as POSIX paths relative to it, sorted.
export function listTree(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

export const kitVersion = (kit = KIT) => readFileSync(join(kit, 'VERSION'), 'utf8').trim();

// What `lab.mjs release` writes to release.json: the kit as it is in this folder.
export function buildRelease(kit = KIT) {
  const digests = (folder) =>
    Object.fromEntries(listTree(join(kit, folder)).map((path) => [path, digestText(readFileSync(join(kit, folder, path)))]));
  const files = digests('files');
  const release = {
    kitVersion: kitVersion(kit),
    minClaudeCode: MIN_CLAUDE_CODE,
    files,
    merged: Object.fromEntries(MERGES.map((m) => [m.target, digestText(readFileSync(join(kit, 'merge', m.source)))])),
    seeded: listTree(join(kit, 'seed')).filter((path) => !path.startsWith('new/')),
    workflows: Object.keys(files).filter((path) => path.startsWith('.github/workflows/')),
    devDependencies: DEV_DEPENDENCIES,
  };
  return assertValid(schemaOf('release'), release, 'release.json');
}

// The hooks of code-widget, Connor's monitor of running sessions, by event.
const widgetHooks = (settings) =>
  Object.fromEntries(
    Object.entries(settings.hooks ?? {})
      .map(([event, groups]) => [event, groups.filter((group) => JSON.stringify(group).includes('CODE_WIDGET_'))])
      .filter(([, groups]) => groups.length > 0),
  );

// True when homebase carries other widget hooks than the kit does. A renewed block goes into
// homebase first, and the next release takes it along.
export function widgetHooksDiffer(homebase, kit = KIT) {
  const file = join(homebase, '.claude', 'settings.json');
  const theirs = existsSync(file) ? widgetHooks(readJson(file)) : {};
  return Object.keys(theirs).length > 0 && !isDeepStrictEqual(theirs, widgetHooks(readJson(join(kit, 'merge', 'settings.lab.json'))));
}

function compareVersions(a, b) {
  const parts = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

// The Playwright config names `npx playwright test` finds on its own, at the root.
const PLAYWRIGHT_CONFIGS = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => `playwright.config.${ext}`);

// Proposes lab commands from the project's package.json scripts. Unit and end-to-end
// tests are mapped straight to their runners, so `lab check` can add a report.
//   project  the project folder, when there is one to look in. End-to-end tests are
//            proposed only with a Playwright config at its root: a project that keeps
//            the config elsewhere runs its suite its own way, and the bare command
//            would find no config there.
export function proposeCommands(packageJson, project = null) {
  const scripts = packageJson?.scripts ?? {};
  const commands = {};
  for (const [command, names] of Object.entries(PROPOSALS)) {
    const name = names.find((n) => typeof scripts[n] === 'string');
    if (name) commands[command] = `npm run ${name}`;
  }
  const deps = { ...packageJson?.dependencies, ...packageJson?.devDependencies };
  // ESLint and Biome are called directly too, so that lint can be counted per file and
  // rule against the baseline. Another linter keeps the project's own script.
  if (deps.eslint) commands.lint = 'npx eslint . --max-warnings 0';
  else if (deps['@biomejs/biome']) commands.lint = 'npx biome lint .';
  if (deps.vitest) commands.unit = 'npx vitest run';
  const rootConfig = project === null || PLAYWRIGHT_CONFIGS.some((name) => existsSync(join(project, name)));
  if (deps['@playwright/test'] && rootConfig) commands.e2e = 'npx playwright test';
  return commands;
}

// The folders of the lab's working files, which the kit's own .gitignore lines cover.
const WORK_FOLDERS = ['.lab/work', '.lab/tmp', 'lab-repro', 'lab-reviews'];
// An untracked file in one of them, as `git status --porcelain` prints it.
const isLeftover = (line) => WORK_FOLDERS.some((folder) => line.replace('"', '').startsWith(`?? ${folder}/`));

// The commands a project.json may map, in the order the prompt asks about them.
export const COMMAND_NAMES = ['typecheck', 'lint', 'depcruise', 'unit', 'build', 'migrations', 'e2e'];

// What the installer would propose for a project folder that has no project.json yet,
// or null when it has one: the prompt is for a first install only.
export function proposalsFor({ project, fresh = false }) {
  if (existsSync(join(project, '.lab', 'project.json'))) return null;
  if (fresh) return { ...NEW_COMMANDS };
  const file = join(project, 'package.json');
  return proposeCommands(existsSync(file) ? readJson(file) : null, project);
}

// The prompt of section 12: Connor accepts, edits or leaves UNMAPPED each command.
//   proposed  {name: command} from proposalsFor
//   ask       async (question) => the line he typed
// Enter keeps what is shown; a dash leaves the command unmapped; anything else is taken
// as the command. Returns the commands to write.
export async function askCommands({ proposed, ask }) {
  const commands = {};
  for (const name of COMMAND_NAMES) {
    const shown = proposed[name];
    const answer = String(await ask(`${name}: ${shown ?? 'UNMAPPED'}\n  Enter keeps this, - leaves it UNMAPPED, or type the command: `)).trim();
    if (answer === '-') continue;
    if (answer !== '') commands[name] = answer;
    else if (shown !== undefined) commands[name] = shown;
  }
  return commands;
}

// Writes the kit into a project folder. Returns what it did:
// {written, merged, seeded, kept, lock}. It makes no commit and no branch: the caller
// does, so kit-test can run it on a plain folder.
//   kitCommit  the homebase commit being installed
//   now        the install time
//   fresh      true for `install --new`: also writes seed/new/ and starts in enforce mode
//   commands   the commands for a newly seeded project.json; without it the proposals go in
export function writeKit({ project, kit = KIT, kitCommit, now = new Date(), fresh = false, commands }) {
  const result = { written: [], merged: [], seeded: [], kept: [] };
  const write = (path, content) => {
    const full = join(project, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  const read = (path) => (existsSync(join(project, path)) ? readFileSync(join(project, path), 'utf8') : null);

  const release = buildRelease(kit);
  for (const path of Object.keys(release.files)) {
    write(path, readFileSync(join(kit, 'files', path)));
    result.written.push(path);
  }
  // The new-repo files go in before the merges, so that the kit's lines are merged into
  // the seeded .gitignore and not overwritten by it. A file the repo already has stays.
  if (fresh) {
    for (const path of listTree(join(kit, 'seed', 'new'))) {
      if (read(path) !== null) {
        result.kept.push(path);
        continue;
      }
      write(path, readFileSync(join(kit, 'seed', 'new', path)));
      result.seeded.push(path);
    }
  }
  for (const m of MERGES) {
    write(m.target, m.merge(read(m.target), readFileSync(join(kit, 'merge', m.source), 'utf8')));
    result.merged.push(m.target);
  }
  const packageJson = read('package.json') === null ? null : parseJson(read('package.json'));
  for (const path of release.seeded) {
    if (read(path) !== null) {
      result.kept.push(path); // the project's own from the first install on
      continue;
    }
    let content = readFileSync(join(kit, 'seed', path), 'utf8');
    if (path === '.lab/project.json') {
      const seeded = JSON.parse(content);
      // What Connor settled at the prompt, or else the installer's own proposals.
      seeded.commands = commands ?? (fresh ? { ...NEW_COMMANDS } : proposeCommands(packageJson, project));
      // A new repo starts with the gate enforcing and reviews on; an existing one
      // starts in observe mode with reviews off (section 2).
      if (fresh) Object.assign(seeded, { gateMode: 'enforce', reviews: 'on' });
      content = `${JSON.stringify(seeded, null, 2)}\n`;
    }
    write(path, content);
    result.seeded.push(path);
  }
  if (packageJson !== null) {
    packageJson.scripts = { ...packageJson.scripts, lab: 'node .lab/bin/lab.mjs' };
    packageJson.devDependencies = { ...packageJson.devDependencies, ...release.devDependencies };
    // The coverage package a builder's repro is measured with, at the project's own
    // Vitest version: the two must match exactly.
    const vitest = packageJson.devDependencies.vitest ?? packageJson.dependencies?.vitest;
    if (typeof vitest === 'string') packageJson.devDependencies[COVERAGE_PACKAGE] = vitest;
    write('package.json', `${JSON.stringify(packageJson, null, 2)}\n`);
    result.merged.push('package.json');
  }
  // The lock changes only when the kit does: writing the same release again keeps the
  // lock as it is, install time and commit included.
  const existing = read('.lab/lock.json') === null ? null : parseJson(read('.lab/lock.json'));
  const same = existing !== null && existing.kitVersion === release.kitVersion && JSON.stringify(existing.files) === JSON.stringify(release.files);
  const lock = same ? existing : { kitVersion: release.kitVersion, kitCommit, installedAt: now.toISOString().replace(/\.\d+Z$/, 'Z'), files: release.files };
  write('.lab/lock.json', `${JSON.stringify(assertValid(schemaOf('lock'), lock, 'the lock'), null, 2)}\n`);
  result.lock = lock;
  return result;
}

// git with a given environment (kit-test passes one without the machine's own config).
const gitWith = (env, timeout) => (cwd, ...args) => execFileSync('git', args, { cwd, env, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// What is wrong with a homebase clone whose main is GitHub's as far as it knows, or null.
// It asks GitHub, and leaves the clone as it is.
export function outOfDate(homebase, env, seconds = 30) {
  const pull = `Run \`git -C "${homebase}" pull\`, then this command again`;
  try {
    // The answer also names branches whose own name ends in refs/heads/main.
    const answer = gitWith({ ...env, GIT_TERMINAL_PROMPT: '0' }, seconds * 1000)(homebase, 'ls-remote', '--exit-code', 'origin', 'refs/heads/main');
    if (answer.split('\n').includes(`${gitWith(env)(homebase, 'rev-parse', 'HEAD')}\trefs/heads/main`)) return null;
    return `homebase is out of date: GitHub has a newer main. ${pull}`;
  } catch (error) {
    const why = error.code === 'ETIMEDOUT' ? `no answer in ${seconds} seconds` : (error.stderr || error.message).trim().split('\n')[0];
    return `homebase may be out of date: GitHub could not be asked (${why}). ${pull}`;
  }
}

// The branch that each mode puts its commit on.
export const branchOf = (mode, version) => ({ install: `lab/install-kit-${version}`, update: `lab/kit-${version}`, repair: 'lab/repair', uninstall: 'lab/uninstall-kit' })[mode];

// Why the installer may not run: a list of reasons. Empty means go.
//   mode  "install", "update", "repair" or "uninstall"
export function installProblems({ project, homebase, mode, env = process.env, kit = KIT, fresh = false }) {
  const git = gitWith(env);
  const version = kitVersion(kit);
  const branch = branchOf(mode, version);
  const problems = [];
  // Second layer of G5 and G7: never from inside a session.
  if (env.CLAUDECODE === '1') {
    problems.push('this is a Claude Code shell (or an IDE terminal that sets CLAUDECODE): close every session and use a plain PowerShell window');
  }
  let outdated = null;
  // Taking the kit out writes no release, so homebase may then be in any state.
  if (mode !== 'uninstall') {
    try {
      if (git(homebase, 'branch', '--show-current') !== 'main') problems.push('homebase is not on main: run `git switch main; git pull` there');
      else if (git(homebase, 'rev-parse', 'HEAD') !== git(homebase, 'rev-parse', 'origin/main')) problems.push('homebase main is not at origin/main: run `git pull` there');
      // Repair puts back the release that is installed: a newer one on GitHub is no news to it.
      else if (mode !== 'repair') outdated = outOfDate(homebase, env);
      if (outdated !== null) problems.push(outdated);
      if (git(homebase, 'status', '--porcelain', '--', 'lab/kit') !== '') problems.push('homebase has local changes under lab/kit');
    } catch (error) {
      problems.push(`homebase cannot be read as a git clone (${error.message.split('\n')[0]})`);
    }
  }
  let hasBranch = false;
  let isOnMain = false;
  try {
    // Files the lab itself leaves behind (a doctor run's canary record, reports, repro
    // tests) are untracked on a main that does not have the kit's .gitignore lines yet,
    // as after an install that was abandoned. They do not count: the install ignores them.
    const dirty = git(project, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((line) => line !== '' && !isLeftover(line));
    if (dirty.length > 0) problems.push('the project has uncommitted changes');
    isOnMain = git(project, 'branch', '--show-current') === 'main';
    if (!isOnMain) problems.push('the project is not on main: run `git switch main; git pull`');
    hasBranch = git(project, 'branch', '--list', branch) !== '';
  } catch (error) {
    problems.push(`the project folder is not a git repository with a first commit (${error.message.split('\n')[0]})`);
  }
  // Every file of the project that the installer reads is tried now: one that it cannot
  // read would stop it halfway.
  const plain = ['package.json', '.lab/lock.json', ...(mode === 'uninstall' ? [] : ['.lab/project.json'])];
  const held = {};
  for (const { target, source, merge } of [...MERGES, ...plain.map((name) => ({ target: name, merge: parseJson }))]) {
    const file = join(project, target);
    if (!existsSync(file)) continue;
    try {
      held[target] = merge(readFileSync(file, 'utf8'), source && readFileSync(join(KIT, 'merge', source), 'utf8'));
    } catch (error) {
      const hint = target.endsWith('.json') ? '. JSON has no comments and no comma after the last entry: take them out and commit that first' : '';
      problems.push(`the installer cannot read ${target}: ${error.message.split('\n')[0]}${hint}`);
    }
  }
  const lock = held['.lab/lock.json'] ?? null;
  // A lock that cannot be read is in the list already, and the rest depends on it.
  if (lock === null && existsSync(join(project, '.lab', 'lock.json'))) return problems;
  // After a `git pull` in homebase the branch has another name. Only main's lock says that
  // the update is merged.
  if (hasBranch && outdated === null) {
    problems.push(
      mode === 'update' && isOnMain && lock?.kitVersion === version
        ? `the project already holds kit ${version}, the release in homebase. The branch ${branch} is left from that update. To delete it: git branch -D ${branch}`
        : `the branch ${branch} is there from an earlier run. If its pull request is still open, go on with that one. If not, delete the branch: git branch -D ${branch}`,
    );
  }
  if (mode === 'uninstall') return lock === null ? [...problems, 'the kit is not installed here'] : problems;
  if (fresh && mode !== 'install') problems.push('`--new` goes with `install` only');
  if (fresh && existsSync(join(project, 'package.json'))) problems.push('this repo already has a package.json: `--new` is for a new repo. Use `install`');
  if (mode === 'install' && lock !== null) problems.push(`the kit is already installed (${lock.kitVersion}): use \`update\``);
  if (mode !== 'install' && lock === null) problems.push('the kit is not installed here: use `install`');
  if (mode === 'update' && lock !== null && compareVersions(version, lock.kitVersion) < 0) {
    problems.push(`kit ${version} is older than the installed ${lock.kitVersion}: downgrades are refused`);
  }
  if (mode === 'repair' && lock !== null && version !== lock.kitVersion) {
    problems.push(`repair restores the locked release (${lock.kitVersion}), and this homebase clone holds ${version}`);
  }
  return problems;
}

// Takes the kit out of a project folder: the kit files and the lock are deleted, and the
// kit's part is taken out of the merged files. Seeded files (the notebook, project.json,
// the architecture rules) are the project's own and stay. Returns {removed, unmerged}.
export function removeKit({ project, kit = KIT }) {
  const lockPath = join(project, '.lab', 'lock.json');
  const lock = readJson(lockPath);
  const removed = [];
  for (const path of [...Object.keys(lock.files), '.lab/lock.json']) {
    if (existsSync(join(project, path))) {
      rmSync(join(project, path));
      removed.push(path);
    }
  }
  const unmerged = [];
  const rewrite = (path, change) => {
    const full = join(project, path);
    if (!existsSync(full)) return;
    const next = change(readFileSync(full, 'utf8'));
    if (next.trim() === '' || next.trim() === '{}') rmSync(full);
    else writeFileSync(full, next);
    unmerged.push(path);
  };
  const lab = readJson(join(kit, 'merge', 'settings.lab.json'));
  rewrite('.claude/settings.json', (text) => `${JSON.stringify(unmergeSettings(parseJson(text), lab), null, 2)}\n`);
  rewrite('CLAUDE.md', unmergeClaudeMd);
  rewrite('.gitignore', unmergeLines);
  rewrite('.gitattributes', unmergeLines);
  rewrite('package.json', (text) => {
    const pkg = parseJson(text);
    if (pkg.scripts?.lab === 'node .lab/bin/lab.mjs') delete pkg.scripts.lab;
    for (const [name, version] of Object.entries(DEV_DEPENDENCIES)) if (pkg.devDependencies?.[name] === version) delete pkg.devDependencies[name];
    // The coverage package is taken out when it is still at the Vitest version the
    // installer gave it.
    const vitest = pkg.devDependencies?.vitest ?? pkg.dependencies?.vitest;
    if (vitest !== undefined && pkg.devDependencies?.[COVERAGE_PACKAGE] === vitest) delete pkg.devDependencies[COVERAGE_PACKAGE];
    return `${JSON.stringify(pkg, null, 2)}\n`;
  });
  return { removed, unmerged };
}

// Before `update` or `repair` overwrites them, saves the project's own edits to kit files
// as one patch: for each kit file that differs from the lock, the difference between the
// locked release's copy (read from the homebase clone at the lock's commit) and the
// project's. Returns {file, paths}, or null when no kit file was edited.
export function saveLocalEdits({ project, homebase, lock, env = process.env }) {
  const edited = kitDrift(project, lock).filter((d) => d.problem === 'changed').map((d) => d.path);
  if (edited.length === 0) return null;
  const work = mkdtempSync(join(tmpdir(), 'lab-kit-edits-'));
  const parts = [];
  try {
    for (const path of edited) {
      const shown = spawnSync('git', ['show', `${lock.kitCommit}:lab/kit/files/${path}`], { cwd: homebase, env, encoding: 'buffer' });
      const known = shown.status === 0;
      for (const [side, content] of [['old', known ? shown.stdout : Buffer.alloc(0)], ['new', readFileSync(join(project, path))]]) {
        mkdirSync(dirname(join(work, side, path)), { recursive: true });
        writeFileSync(join(work, side, path), content);
      }
      // `git diff --no-index` exits 1 when the files differ, which is the expected case.
      const diff = spawnSync('git', ['diff', '--no-index', '--no-color', '--', `old/${path}`, `new/${path}`], { cwd: work, env, encoding: 'utf8' });
      const text = String(diff.stdout ?? '')
        .split('\n')
        .map((line) => (/^(diff --git|---|\+\+\+) /.test(line) ? line.replaceAll('a/old/', 'a/').replaceAll('b/new/', 'b/') : line))
        .join('\n');
      parts.push(known ? text : `# ${path}: the locked release's copy could not be read from the homebase clone, so the whole local file follows.\n${text}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const file = `.lab/tmp/kit-local-edits-${lock.kitVersion}.patch`;
  mkdirSync(dirname(join(project, file)), { recursive: true });
  writeFileSync(join(project, file), parts.join(''));
  return { file, paths: edited };
}

// Fires the guard that is in the project folder now, twice: a force push must be denied
// by the guard itself (exit 2, with its own message), and a harmless command must pass.
// Returns null when both hold, or what went wrong.
export function guardCanary(project, env = process.env) {
  const hook = join(project, '.lab', 'hooks', 'guard.mjs');
  const fire = (command) => spawnSync(process.execPath, [hook], { cwd: project, env, encoding: 'utf8', input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: project }), timeout: 30_000 });
  const denied = fire('git push --force origin main');
  if (denied.status !== 2 || !/^lab guard G\d+: /.test(denied.stderr ?? '')) {
    return `a force push was not denied by a guard rule (exit ${denied.status}: ${String(denied.stderr ?? '').trim().split('\n')[0].slice(0, 160) || 'no message'})`;
  }
  const allowed = fire('git status');
  if (allowed.status !== 0) return `\`git status\` was denied (${String(allowed.stderr ?? '').trim().split('\n')[0].slice(0, 160)})`;
  return null;
}

// install, update, repair and uninstall: checks, a branch, the kit files and one commit.
// Returns {ok, lines, branch?}.
//   run  (command, cwd) => {status, stdout, stderr}: given by the command line, so that
//        the installer runs `npm install`, `lab baseline` and doctor itself. Without it
//        those steps are printed for Connor to run.
//   commands  what Connor settled at the prompt (see askCommands), for a first install
//   throwaway  true for a clone that is deleted afterwards (`rollout`): npm brings only its
//        lockfile up to date, and doctor, which looks at the laptop, does not run
export function runInstall({ project, homebase, mode, env = process.env, kit = KIT, fresh = false, run = null, commands, throwaway = false }) {
  const git = gitWith(env);
  const problems = installProblems({ project, homebase, mode, env, kit, fresh });
  if (problems.length > 0) return { ok: false, lines: ['The installer cannot run:', ...problems.map((p) => `- ${p}`)] };
  const branch = branchOf(mode, kitVersion(kit));
  git(project, 'switch', '--quiet', '--create', branch);
  // What a run says that stops from here on. Main had no changes, so the way back loses none.
  // The clean is told to leave the lab's working files, which main may not ignore yet.
  const keeps = WORK_FOLDERS.map((folder) => `-e ${folder}`).join(' ');
  const stopped = (...reasons) => ({
    ok: false,
    branch,
    lines: [...reasons, `Nothing was committed. The files are on branch ${branch}.`, `To go back: git reset --hard ; git clean -fd ${keeps} ; git switch main ; git branch -D ${branch}`],
  });
  try {
    if (mode === 'uninstall') return takeOut({ project, kit, git, branch });
    return putIn({ project, homebase, mode, env, kit, fresh, run, commands, throwaway, git, branch, stopped });
  } catch (error) {
    // A file that another program holds open, a full disk, a hook of the project's own.
    return stopped('The installer stopped:', ...String(error.message).trim().split('\n').slice(0, 8));
  }
}

// The part of runInstall that takes the kit out.
function takeOut({ project, kit, git, branch }) {
  const isIgnored = (folder) => {
    try {
      git(project, 'check-ignore', '--no-index', '--quiet', folder);
      return true;
    } catch {
      return false;
    }
  };
  const result = removeKit({ project, kit });
  // With the kit's lines gone from .gitignore, `git add` would take the working files too.
  // It fails on a folder that the project's own .gitignore names and that is left out here.
  git(project, 'add', '--all', '--', '.', ...WORK_FOLDERS.filter((folder) => !isIgnored(folder)).map((folder) => `:(exclude)${folder}`));
  git(project, 'commit', '--quiet', '--message', 'Uninstall the lab kit');
  const left = WORK_FOLDERS.filter((folder) => existsSync(join(project, folder)));
  return {
    ok: true,
    branch,
    lines: [
      `Lab kit removed on branch ${branch}: ${result.removed.length} files deleted, ${result.unmerged.length} files unmerged.`,
      "Kept, since they are the project's own: .lab/project.json, .lab/quarantine.json, .dependency-cruiser.cjs and docs/lab/.",
      ...(left.length > 0 ? [`The lab's working files stay in this folder and are not committed: ${left.map((folder) => `${folder}/`).join(', ')}. Delete them once you need none of them.`] : []),
      "The kit's hooks are gone, so cloud sessions on this app no longer show in the session widget. To keep them there, add code-widget's hooks to .claude/settings.json.",
      "Open the PR yourself (the lab script is gone from this branch) and merge it. Then remove the repo's ruleset if you no longer want it.",
    ],
  };
}

// The part of runInstall that writes the kit.
function putIn({ project, homebase, mode, env, kit, fresh, run, commands, throwaway, git, branch, stopped }) {
  const version = kitVersion(kit);
  // The project's own edits to kit files are about to be overwritten: keep them as a patch.
  const lockPath = join(project, '.lab', 'lock.json');
  const saved = mode !== 'install' && existsSync(lockPath) ? saveLocalEdits({ project, homebase, lock: readJson(lockPath), env }) : null;
  const result = writeKit({ project, kit, kitCommit: git(homebase, 'rev-parse', 'HEAD'), fresh, commands });
  // The guard that was just written must answer before anything is committed: a kit
  // whose guard crashes, or lets a force push through, does not go into a PR.
  const broken = guardCanary(project, env);
  if (broken !== null) return stopped(`The guard just written does not answer as it should: ${broken}`);
  // With a runner (the command line gives one), the installer finishes the job itself:
  // packages, the lint baseline and a doctor run.
  const steps = [];
  if (run !== null && existsSync(join(project, 'package.json'))) {
    const install = `npm install${throwaway ? ' --package-lock-only --ignore-scripts' : ''}`;
    const npm = run(install, project);
    if (npm.status !== 0) return stopped(`\`${install}\` failed (exit ${npm.status}):`, ...String(npm.stderr ?? '').trim().split('\n').slice(-3));
    steps.push(`\`${install}\` ran, and the lockfile is in the commit.`);
    const mapped = existsSync(join(project, '.lab', 'project.json')) ? readJson(join(project, '.lab', 'project.json')).commands ?? {} : {};
    // The lint baseline records the project's problems on the day the kit came in. An
    // update leaves it alone: it is not a kit file, so lab-gate fails a kit PR that
    // changes it, and taking it again would also hide the problems added since.
    if (mode === 'install' && isCountable(mapped.lint)) {
      const baseline = run('node .lab/bin/lab.mjs baseline', project);
      steps.push(baseline.status === 0 ? String(baseline.stdout ?? '').trim().split('\n').pop() : `\`lab baseline\` failed (exit ${baseline.status}): run \`npm run lab -- baseline\` and add it to the PR.`);
    }
    const doctor = throwaway ? null : run('node .lab/bin/lab.mjs doctor', project);
    // What is not ok, each with its fix, and the last line.
    const report = String(doctor?.stdout ?? '').trim().split('\n');
    steps.push(...report.filter((line, i) => /^(FAIL|Doctor:)/.test(line) || line.includes('Fix:') || report[i + 1]?.includes('Fix:')));
  }
  git(project, 'add', '--all');
  if (git(project, 'status', '--porcelain') === '') {
    git(project, 'switch', '--quiet', 'main');
    git(project, 'branch', '--quiet', '--delete', branch);
    return { ok: true, lines: [`Nothing to change: the project already holds kit ${version}.`] };
  }
  git(project, 'commit', '--quiet', '--message', `${mode === 'install' ? 'Install' : mode === 'update' ? 'Update to' : 'Repair'} lab kit ${version}`);
  const next = mode === 'install' ? 'pr --kit-install' : 'pr --kit-update';
  const edits = saved ? [`Your own edits to ${saved.paths.length} kit files were overwritten. They are saved as a patch in ${saved.file}: ${saved.paths.slice(0, 3).join(', ')}${saved.paths.length > 3 ? ', ...' : ''}`] : [];
  return {
    ok: true,
    branch,
    edits,
    lines: [
      `Lab kit ${version} written on branch ${branch}: ${result.written.length} kit files, ${result.merged.length} merged, ${result.seeded.length} seeded.`,
      ...edits,
      ...(fresh ? ['New repo: it starts with the gate enforcing and reviews on. After the merge, add the ruleset with both required checks: `lab.mjs setup --enforce`.'] : []),
      ...(result.seeded.includes('.lab/project.json') ? ['Check the commands in .lab/project.json: a command the lane needs and that is not mapped fails `lab check`.'] : []),
      ...steps,
      ...(steps.length === 0 && existsSync(join(project, 'package.json')) ? ['Run `npm install`, commit the lockfile, then:'] : ['Then:']),
      `npm run lab -- ${next}`,
    ],
  };
}
