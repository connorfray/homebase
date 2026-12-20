// `lab.mjs install --new` and the files in seed/new/ (PROTOCOL.md section 12).

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { buildRelease, installProblems, KIT, kitVersion, listTree, NEW_COMMANDS, runInstall } from '../bin/installer.mjs';
import { isEslint } from '../files/.lab/lib/redbase.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { loadSchema } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const seedNew = (file) => readFileSync(path.join(KIT, 'seed', 'new', file), 'utf8');
const pkg = JSON.parse(seedNew('package.json'));

function setup(t) {
  const repo = makeRepo(t);
  repo.write('README.md', '# New\n');
  repo.commit('first commit');
  const homebase = makeRepo(t);
  homebase.git('update-ref', 'refs/remotes/origin/main', 'main');
  const { CLAUDECODE: _c, ...env } = repo.env;
  return { repo, homebase, env };
}

test('seed/new holds the five files section 12 names and a .gitignore, and no others', () => {
  assert.deepEqual(listTree(path.join(KIT, 'seed', 'new')), ['.gitignore', 'eslint.config.js', 'package.json', 'playwright.config.ts', 'tsconfig.json', 'vitest.config.ts']);
  // Without it, the first `git add` in a new repo commits node_modules. It also keeps
  // local secrets out, as the Secrets check of section 5 expects.
  const ignored = seedNew('.gitignore').split('\n');
  for (const line of ['node_modules/', 'dist/', 'test-results/', 'playwright-report/', '.wrangler/', '.dev.vars', '.env', '.env.*']) assert.ok(ignored.includes(line), line);
  // They are not in the release's seeded list: only `install --new` writes them.
  assert.equal(buildRelease().seeded.some((file) => file.startsWith('new/')), false);
});

test('the root package.json: private, workspaces, the five scripts, exact pins', () => {
  assert.equal(pkg.private, true);
  assert.deepEqual(pkg.workspaces, ['apps/*', 'packages/*']);
  assert.deepEqual(Object.keys(pkg.scripts), ['typecheck', 'lint', 'test', 'build', 'e2e']);
  for (const [name, version] of Object.entries(pkg.devDependencies)) assert.match(version, /^\d+\.\d+\.\d+$/, `${name} is pinned exactly`);
  for (const name of ['typescript', 'eslint', 'typescript-eslint', 'eslint-plugin-react-hooks', 'eslint-plugin-jsx-a11y', 'vitest', '@playwright/test']) assert.ok(pkg.devDependencies[name], name);
  // typescript-eslint 8.76.0 supports TypeScript below 6.1 and jsx-a11y 6.10.2 ESLint up
  // to 9: a pin above either breaks `npm install`.
  assert.match(pkg.devDependencies.typescript, /^6\.0\./);
  assert.match(pkg.devDependencies.eslint, /^9\./);
  assert.equal(pkg.devDependencies['@eslint/js'], pkg.devDependencies.eslint);
});

test('the configs: strict types, the three lint rule sets, and forbidOnly', () => {
  const tsconfig = JSON.parse(seedNew('tsconfig.json')).compilerOptions;
  assert.deepEqual([tsconfig.strict, tsconfig.noUncheckedIndexedAccess, tsconfig.noEmit], [true, true, true]);
  const eslint = seedNew('eslint.config.js');
  for (const part of ['tseslint.configs.recommendedTypeChecked', 'projectService: true', 'jsxA11y.flatConfigs.recommended', "'react-hooks/rules-of-hooks': 'error'", "'react-hooks/exhaustive-deps': 'error'"]) assert.ok(eslint.includes(part), part);
  assert.match(seedNew('playwright.config.ts'), /forbidOnly: true,/);
  // Zero tests must fail the unit check, so the config never passes with no tests.
  assert.doesNotMatch(seedNew('vitest.config.ts'), /passWithNoTests/);
});

test('the commands map to the seeded scripts, and lint is one lab check can count', () => {
  assert.deepEqual(Object.keys(NEW_COMMANDS), ['typecheck', 'lint', 'unit', 'build', 'e2e']);
  assert.equal(isEslint(NEW_COMMANDS.lint), true);
  assert.equal(NEW_COMMANDS.unit, 'npx vitest run');
  assert.equal(NEW_COMMANDS.e2e, 'npx playwright test');
  assert.ok(pkg.scripts.typecheck && pkg.scripts.build);
});

test('install --new writes the new-repo files and starts in enforce mode with reviews on', (t) => {
  const { repo, homebase, env } = setup(t);
  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env, fresh: true });
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.equal(result.branch, `lab/install-kit-${kitVersion()}`);
  assert.equal(repo.git('status', '--porcelain'), '');
  for (const file of ['eslint.config.js', 'tsconfig.json', 'vitest.config.ts', 'playwright.config.ts', '.lab/bin/lab.mjs', '.lab/lock.json', 'docs/lab/index.md']) assert.equal(existsSync(path.join(repo.root, file)), true, file);
  const written = JSON.parse(readFileSync(path.join(repo.root, 'package.json'), 'utf8'));
  assert.equal(written.scripts.lab, 'node .lab/bin/lab.mjs');
  assert.equal(written.scripts.typecheck, pkg.scripts.typecheck);
  assert.equal(written.devDependencies['dependency-cruiser'], '18.9.1');
  assert.equal(written.devDependencies.vitest, pkg.devDependencies.vitest);
  const project = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'project.json'), 'utf8'));
  assert.deepEqual(validate(loadSchema('project'), project), []);
  assert.deepEqual(project.commands, NEW_COMMANDS);
  assert.deepEqual([project.gateMode, project.reviews], ['enforce', 'on']);
  assert.match(result.lines.join('\n'), /New repo: it starts with the gate enforcing and reviews on\..*setup --enforce/);
  assert.match(result.lines.join('\n'), /Run `npm install`, commit the lockfile/);
  // The seeded .gitignore keeps its own lines and gets the kit's merged in after them.
  const ignore = readFileSync(path.join(repo.root, '.gitignore'), 'utf8');
  assert.ok(ignore.startsWith(seedNew('.gitignore')), 'the seeded lines come first');
  for (const line of ['node_modules/', '.lab/work/', '.lab/tmp/', 'lab-repro/']) assert.ok(ignore.split('\n').includes(line), line);
  // So a package install leaves nothing for git to pick up.
  repo.write('node_modules/left-pad/index.js', 'module.exports = 1;\n');
  repo.write('.dev.vars', 'TOKEN=x\n');
  assert.equal(repo.git('status', '--porcelain'), '');
});

test('install --new keeps a file the repo already has', (t) => {
  const { repo, homebase, env } = setup(t);
  repo.write('.gitignore', 'my-own-folder/\n');
  repo.write('tsconfig.json', '{"compilerOptions": {"strict": false}}\n');
  repo.commit('own files');
  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env, fresh: true });
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.equal(readFileSync(path.join(repo.root, 'tsconfig.json'), 'utf8'), '{"compilerOptions": {"strict": false}}\n');
  const ignore = readFileSync(path.join(repo.root, '.gitignore'), 'utf8').split('\n');
  assert.ok(ignore.includes('my-own-folder/') && ignore.includes('.lab/work/'));
  assert.equal(ignore.includes('node_modules/'), false, 'its own .gitignore is not replaced');
});

test('install --new refuses a repo with a package.json, and any mode but install', (t) => {
  const { repo, homebase, env } = setup(t);
  assert.deepEqual(installProblems({ project: repo.root, homebase: homebase.root, mode: 'install', env, fresh: true }), []);
  assert.match(installProblems({ project: repo.root, homebase: homebase.root, mode: 'update', env, fresh: true }).join('\n'), /`--new` goes with `install` only/);
  repo.write('package.json', '{"name": "old"}\n');
  repo.commit('an app');
  const refused = runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env, fresh: true });
  assert.equal(refused.ok, false);
  assert.match(refused.lines.join('\n'), /already has a package\.json: `--new` is for a new repo/);
  assert.equal(repo.git('branch', '--show-current'), 'main');
  // A plain install there starts in observe mode with reviews off.
  runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env });
  const project = JSON.parse(readFileSync(path.join(repo.root, '.lab', 'project.json'), 'utf8'));
  assert.deepEqual([project.gateMode, project.reviews], ['observe', 'off']);
  assert.equal(existsSync(path.join(repo.root, 'eslint.config.js')), false);
});
