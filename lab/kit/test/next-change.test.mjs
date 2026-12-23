// From one change to the next, as Connor types it: the real hooks and the real command line,
// in an installed app, with a repository on disk and a few answers in GitHub's place.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { digestText } from '../files/.lab/lib/receipt.mjs';
import { MIN_CLAUDE_CODE, pendingTask } from '../files/.lab/lib/start.mjs';
import { readState, updateState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const KIT_FILES = fileURLToPath(new URL('../files/', import.meta.url));
const project = {
  commands: {}, extraRiskGlobs: [], oneWayDoorGlobs: [], trustBoundaryGlobs: [], contractGlobs: [], ignoreForSize: [],
  regressionDir: 'test/regression', githubPlan: 'pro', gateMode: 'observe', reviews: 'off',
  outsideReview: { providers: [], tiers: [], mode: 'off', spotRate: 0 },
  budgets: {
    docs: { targetUsd: 0.4, ceilingUsd: 1.5 }, quick: { targetUsd: 0.85, ceilingUsd: 3 },
    standard: { targetUsd: 3.55, ceilingUsd: 10 }, critical: { targetUsd: 7.7, ceilingUsd: 22 },
  },
  deploy: { mode: 'none' },
};

// Loaded before the lab's own command: `gh api <path>` answers from a file.
const FAKE_GH = `
import childProcess from 'node:child_process';
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const real = childProcess.execFileSync;
childProcess.execFileSync = (file, args, options) => {
  if (file !== 'gh') return real(file, args, options);
  const { prs, runs } = JSON.parse(readFileSync(process.env.TEST_GITHUB, 'utf8'));
  const call = args.find((arg) => arg.startsWith('repos/o/r/')).slice('repos/o/r/'.length);
  const list = /^pulls\\?state=(open|all)&head=o:([^&]+)/.exec(call);
  if (list) {
    const found = prs.filter((pr) => pr.head.ref === decodeURIComponent(list[2]) && (list[1] === 'all' || pr.state === 'open'));
    return JSON.stringify(found.sort((a, b) => b.number - a.number));
  }
  const one = /^pulls\\/(\\d+)$/.exec(call);
  if (one) return JSON.stringify(prs.find((pr) => pr.number === Number(one[1])));
  const sha = /^actions\\/runs\\?head_sha=([0-9a-f]{40})/.exec(call);
  if (sha) return JSON.stringify({ workflow_runs: runs[sha[1]] ?? [] });
  throw new Error('no answer for ' + args.join(' '));
};
syncBuiltinESMExports();
`;

// An installed app on Connor's laptop, with its repository on "GitHub".
function laptop(t) {
  const repo = makeRepo(t, { kit: true });
  const files = {};
  for (const entry of readdirSync(KIT_FILES, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    files[path.relative(KIT_FILES, full).split(path.sep).join('/')] = digestText(readFileSync(full));
  }
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n');
  repo.write('.lab/project.json', JSON.stringify(project));
  repo.write('.lab/lock.json', JSON.stringify({ kitVersion: '0.1.0', kitCommit: 'a'.repeat(40), installedAt: '2026-12-19T17:31:36Z', files }));
  repo.commit('install the kit');

  const base = path.dirname(repo.root);
  const github = path.join(base, 'github.com', 'o', 'r.git').replaceAll('\\', '/');
  mkdirSync(path.dirname(github), { recursive: true });
  repo.git('clone', '-q', '--bare', repo.root, github);
  repo.git('remote', 'add', 'origin', github);
  const answers = path.join(base, 'github.json');
  const preload = path.join(base, 'fake-gh.mjs');
  writeFileSync(preload, FAKE_GH);
  const data = { prs: [], runs: {} };
  const save = () => writeFileSync(answers, JSON.stringify(data));
  save();

  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _p, CLAUDE_CODE_REMOTE: _c, ...env } = repo.env;
  let session;
  const transcript = () => path.join(base, `${session}.jsonl`);
  const run = (args, input) => spawnSync(process.execPath, args, {
    cwd: repo.root,
    env: { ...env, CLAUDE_CODE_SESSION_ID: session, CLAUDE_CODE_FORK_SUBAGENT: '0', TEST_GITHUB: answers },
    input,
    encoding: 'utf8',
  });
  const hook = (name, input) => run(
    [path.join(repo.root, '.lab', 'hooks', `${name}.mjs`)],
    JSON.stringify({ session_id: session, transcript_path: transcript(), cwd: repo.root, permission_mode: 'auto', ...input }),
  );
  return {
    repo,
    // A new session, or the one after `/clear`.
    open(name) {
      session = name;
      hook('session-start', { source: 'startup' });
    },
    // Claude Code writes the prompt, and with it its version, after the prompt hook has run.
    type(prompt) {
      const result = hook('prompt', { prompt });
      assert.deepEqual([result.status, result.stderr], [0, ''], prompt);
      appendFileSync(transcript(), `${JSON.stringify({ type: 'user', version: MIN_CLAUDE_CODE, message: { role: 'user', content: prompt } })}\n`);
    },
    // The lead's `npm run lab -- <args>`: the guard first, then the command.
    lab(...args) {
      const guard = hook('guard', { tool_name: 'Bash', tool_input: { command: `npm run lab -- ${args.join(' ')}` } });
      assert.equal(guard.status, 0, guard.stderr);
      const result = run(['--import', pathToFileURL(preload).href, path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args]);
      return `${result.stdout}${result.stderr}`;
    },
    // The change on a branch is built, and its PR is out.
    ship(number, branch) {
      repo.write(`src/change-${number}.ts`, `export const change = ${number};\n`);
      const sha = repo.commit(`Change ${number}`);
      repo.git('push', '-q', 'origin', `${branch}:${branch}`);
      data.prs.push({ number, html_url: `https://github.com/o/r/pull/${number}`, state: 'open', merged_at: null, body: '', head: { ref: branch, sha } });
      save();
      updateState(repo.root, branch, (state) => {
        state.phase = 'ci';
      });
    },
    // GitHub squashes the PR into main by itself and deletes its branch.
    merge(number) {
      const pr = data.prs.find((one) => one.number === number);
      const at = (...args) => repo.git('-C', github, ...args);
      const commit = at('commit-tree', `${pr.head.sha}^{tree}`, '-p', 'main', '-m', `Change ${number} (#${number})`);
      at('update-ref', 'refs/heads/main', commit);
      at('update-ref', '-d', `refs/heads/${pr.head.ref}`);
      Object.assign(pr, { state: 'closed', merged_at: new Date().toISOString() });
      save();
      return commit;
    },
    state: (branch) => readState(repo.root, branch),
    branch: () => repo.git('branch', '--show-current'),
  };
}

test('/lab, a merge by GitHub, /lab-resume, and /lab again', (t) => {
  const { repo, open, type, lab, ship, merge, state, branch } = laptop(t);
  // The first message of a new session: no transcript yet, so no version either.
  open('s1');
  type('/lab Show a first run');
  assert.equal(lab('next'), 'Started on `lab/show-a-first-run`. Run `npm run lab -- next`.\n');
  assert.match(lab('next'), /^Step 2, brief\./);
  ship(3, 'lab/show-a-first-run');
  const main = merge(3);

  open('s2');
  type('/lab-resume');
  assert.equal(lab('resume'), [
    'PR #3 on `lab/show-a-first-run` is merged.',
    'For the next change, Connor types `/clear`, then `/lab` and what he wants.',
    'SHIPPED https://github.com/o/r/pull/3',
    '',
  ].join('\n'));
  assert.equal(state('lab/show-a-first-run').phase, 'shipped');

  // Still on the branch of the change that is done.
  open('s3');
  type('/lab Build your own track');
  assert.equal(lab('next'), 'Started on `lab/build-your-own-track`. Run `npm run lab -- next`.\n');
  assert.deepEqual([branch(), repo.git('rev-parse', 'HEAD'), state('lab/build-your-own-track').base], ['lab/build-your-own-track', main, main], "from GitHub's main as it is now");
  assert.ok(existsSync(path.join(repo.root, 'src', 'change-3.ts')));
  assert.equal(pendingTask(repo.root), null);
});

test('/lab without a /lab-resume before it, and a task typed while another change goes on', (t) => {
  const { repo, open, type, lab, ship, merge, branch } = laptop(t);
  open('s1');
  type('/lab Show a first run');
  lab('next');
  ship(3, 'lab/show-a-first-run');
  merge(3);
  type('/lab Build your own track');
  assert.equal(lab('next'), 'The last change is merged: https://github.com/o/r/pull/3\nStarted on `lab/build-your-own-track`. Run `npm run lab -- next`.\n');

  // A third one, while this one is at its brief: nothing starts until Connor says so.
  type('/lab Add sounds');
  const card = lab('next');
  assert.match(card, /^NEEDS CONNOR: another change is still in progress here, so the new task has not started\.\nIn progress: "Build your own track" on `lab\/build-your-own-track`, step brief\.\nHis new task is kept: "Add sounds"\./);
  assert.equal(lab('next'), card);
  assert.match(lab('status'), /A new task waits until this change is merged: "Add sounds"\./);
  type('/lab-resume');
  assert.equal(lab('resume'), 'This change has no PR yet. Run `npm run lab -- next`.\n');
  assert.match(lab('next'), /^Step 2, brief\./);

  // Its PR is out: a bare `/lab` asks GitHub each time, and starts the task after the merge.
  ship(4, 'lab/build-your-own-track');
  type('/lab');
  assert.match(lab('next'), /^NEEDS CONNOR: the last change is not merged yet, so the new task has not started\.\nLast change: https:\/\/github\.com\/o\/r\/pull\/4: its checks are still running\./);
  merge(4);
  assert.match(lab('resume'), /A new task is waiting: "Add sounds"\. Connor types `\/clear`, then `\/lab` to start it\.\nSHIPPED/);
  type('/lab');
  assert.equal(lab('next'), 'Started on `lab/add-sounds`. Run `npm run lab -- next`.\n');
  assert.equal(branch(), 'lab/add-sounds');
  assert.equal(pendingTask(repo.root), null);
});
