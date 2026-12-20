// `lab deploy` and the optional deploy workflow (PROTOCOL.md section 7 and Stage 5c).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { writeKit } from '../bin/installer.mjs';
import { deployProblems, migrationsDatabase, runDeploy } from '../files/.lab/lib/deploy.mjs';
import { unpinnedActions } from '../files/.lab/lib/gate-run.mjs';
import { decide } from '../files/.lab/lib/guard.mjs';
import { makeRepo } from './helpers.mjs';

const rules = JSON.parse(readFileSync(new URL('../files/.lab/rules.json', import.meta.url), 'utf8'));
const green = () => [{ name: 'lab-checks', status: 'completed', conclusion: 'success' }];
const projectWith = (commands) => ({ commands });

function onMain(t) {
  const repo = makeRepo(t);
  repo.git('update-ref', 'refs/remotes/origin/main', 'main');
  const problems = (overrides = {}) =>
    deployProblems({ root: repo.root, env: {}, project: projectWith({ deploy: 'npx wrangler deploy' }), mainRuns: green, ...overrides });
  return { repo, problems };
}

test('a deploy needs a clean, green origin/main and a plain shell', (t) => {
  const { repo, problems } = onMain(t);
  assert.deepEqual(problems(), []);
  assert.match(problems({ env: { CLAUDECODE: '1' } }).join('\n'), /close every session and use a plain PowerShell window/);
  assert.match(problems({ project: projectWith({}) }).join('\n'), /no deploy command is mapped/);
  assert.match(problems({ mainRuns: () => [{ name: 'lab-checks', status: 'completed', conclusion: 'failure' }] }).join('\n'), /CI failed at this commit: lab-checks/);
  // A run that is still going is not green: `lab start` may go on, a deploy may not.
  assert.match(problems({ mainRuns: () => [{ name: 'lab-checks', status: 'in_progress', conclusion: null }] }).join('\n'), /needs a finished, green run/);
  assert.match(problems({ mainRuns: () => [] }).join('\n'), /needs a finished, green run/);
  assert.match(problems({ mainRuns: () => { throw new Error('gh: not logged in'); } }).join('\n'), /not finished and green at this commit \(gh: not logged in\)/);

  repo.write('notes.txt', 'x');
  assert.match(problems().join('\n'), /the tree is not clean/);
  repo.commit('ahead of origin');
  assert.match(problems().join('\n'), /HEAD is not origin\/main/);
  repo.git('update-ref', 'refs/remotes/origin/main', 'main');
  repo.git('switch', '-q', '-c', 'lab/x');
  assert.match(problems().join('\n'), /not on main/);
});

test('the deploy installs what CI tested, deploys, and always logs out', () => {
  const ran = [];
  const result = runDeploy({ project: projectWith({ deploy: 'npx wrangler deploy' }), run: (command) => { ran.push(command); return { exit: 0, output: '' }; } });
  assert.deepEqual(ran, ['npm ci', 'npx wrangler deploy', 'npx wrangler logout']);
  assert.deepEqual([result.ok, result.lines.at(-1)], [true, 'Deployed.']);
});

test('with D1, it prints the bookmark and applies migrations before the code', () => {
  assert.equal(migrationsDatabase('npx wrangler d1 migrations apply pilot-db --local'), 'pilot-db');
  assert.equal(migrationsDatabase('npm run migrate'), null);
  assert.equal(migrationsDatabase(undefined), null);
  const ran = [];
  const project = projectWith({ deploy: 'npx wrangler deploy', migrations: 'npx wrangler d1 migrations apply pilot-db --local' });
  const result = runDeploy({
    project,
    run: (command) => {
      ran.push(command);
      return { exit: 0, output: command.includes('time-travel') ? 'database: pilot-db\nbookmark: 00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683' : '' };
    },
  });
  assert.deepEqual(ran, [
    'npm ci',
    'npx wrangler d1 time-travel info pilot-db',
    'npx wrangler d1 migrations apply pilot-db --remote',
    'npx wrangler deploy',
    'npx wrangler logout',
  ]);
  assert.match(result.lines.join('\n'), /bookmark: 00000085-0000024c/);
  assert.equal(result.ok, true);
});

test('a failed step stops the deploy, shows why, and still logs out', () => {
  for (const failing of ['npm ci', 'npx wrangler d1 migrations apply pilot-db --remote', 'npx wrangler deploy']) {
    const ran = [];
    const project = projectWith({ deploy: 'npx wrangler deploy', migrations: 'npx wrangler d1 migrations apply pilot-db --local' });
    const result = runDeploy({ project, run: (command) => { ran.push(command); return command === failing ? { exit: 1, output: 'line one\nthe reason' } : { exit: 0, output: '' }; } });
    assert.equal(result.ok, false, failing);
    assert.equal(ran.at(-1), 'npx wrangler logout', failing);
    assert.equal(ran.at(-2), failing, 'nothing runs after the failed step except the logout');
    assert.match(result.lines.join('\n'), /FAIL .*\n {5}line one\n {5}the reason/);
    assert.match(result.lines.at(-1), /The deploy did not finish\. If the app is broken: `npx wrangler login`, `npx wrangler rollback`/);
  }
  // A throw in a step is not swallowed, and the logout still runs.
  const ran = [];
  assert.throws(() => runDeploy({ project: projectWith({ deploy: 'x' }), run: (command) => { ran.push(command); if (command === 'npm ci') throw new Error('spawn failed'); return { exit: 0, output: '' }; } }), /spawn failed/);
  assert.equal(ran.at(-1), 'npx wrangler logout');
});

test('command line: it refuses inside a Claude Code shell, and the guard denies it first', (t) => {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.commit('install the kit');
  repo.git('update-ref', 'refs/remotes/origin/main', 'main');
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'deploy'], { cwd: repo.root, env: { ...env, CLAUDECODE: '1' }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^Not deploying:\n- this is a Claude Code shell/);
  assert.match(result.stdout, /- no deploy command is mapped/);
  const context = { lane: 'quick', repoAt: () => ({ branch: 'main' }), resolvePath: () => ({ repo: null, userClaude: false }), approvals: {} };
  for (const command of ['npm run lab -- deploy', 'node .lab/bin/lab.mjs deploy']) {
    assert.equal(decide({ tool: 'PowerShell', input: { command } }, context, rules).rule, 'G5', command);
  }
});

test('the optional deploy workflow runs only on a push to main, in the production environment', () => {
  const text = readFileSync(new URL('../optional/.github/workflows/lab-deploy.yml', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n');
  assert.match(text, /^on:\n  push:\n    branches: \[main\]\n/m);
  // Never on a pull request event: a PR's code must not meet the deploy secrets.
  assert.doesNotMatch(text, /pull_request|workflow_run|workflow_dispatch|issue_comment/);
  assert.match(text, /^permissions:\n  contents: read\n\n/m);
  assert.match(text, /^    environment: production$/m);
  assert.deepEqual(unpinnedActions(text), []);
  assert.deepEqual([...text.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]), ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /^  lab-deploy:$/m);
  // It is not installed by default: it sits outside files/.
  assert.throws(() => readFileSync(new URL('../files/.github/workflows/lab-deploy.yml', import.meta.url)));
});
