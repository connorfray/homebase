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
  requiredChecks: ['CI result'],
};

// Loaded before the lab's own command: `gh` answers from a file, and keeps there what it was
// told to change (`told` lists those calls).
const FAKE_GH = `
import childProcess from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const real = childProcess.execFileSync;
const refuse = (text) => { throw Object.assign(new Error('Command failed: gh'), { stderr: 'gh: ' + text }); };
childProcess.execFileSync = (file, args, options) => {
  if (file !== 'gh') return real(file, args, options);
  const data = JSON.parse(readFileSync(process.env.TEST_GITHUB, 'utf8'));
  const { prs, runs } = data;
  const said = args.join(' ');
  const change = (pr, fields) => {
    Object.assign(pr, fields);
    data.told.push(said);
    writeFileSync(process.env.TEST_GITHUB, JSON.stringify(data));
    return JSON.stringify(pr);
  };
  const numbered = (pattern) => prs.find((pr) => pr.number === Number(pattern.exec(said)?.[1]));
  // GraphQL behind the gh commands, which a cloud session's proxy refuses.
  const auto = numbered(process.env.CLAUDE_CODE_REMOTE === 'true'
    ? /^api --method PUT repos\\/o\\/r\\/pulls\\/(\\d+)\\/ccr\\/auto_merge -f merge_method=squash$/
    : /^pr merge (\\d+) --auto --squash --repo o\\/r$/);
  if (auto) return data.autoMergeAllowed ? change(auto, { auto: true }) : refuse('Auto merge is not allowed for this repository');
  const cloud = process.env.CLAUDE_CODE_REMOTE === 'true';
  const draft = numbered(cloud ? /^api --method POST repos\\/o\\/r\\/pulls\\/(\\d+)\\/ccr\\/convert_to_draft$/ : /^pr ready (\\d+) --undo --repo o\\/r$/);
  if (draft) return change(draft, { draft: true });
  const ready = numbered(cloud ? /^api --method POST repos\\/o\\/r\\/pulls\\/(\\d+)\\/ccr\\/ready_for_review$/ : /^pr ready (\\d+) --repo o\\/r$/);
  if (ready) return change(ready, { draft: false });
  const edited = numbered(/^api --method PATCH repos\\/o\\/r\\/pulls\\/(\\d+) --input -$/);
  if (edited) return change(edited, JSON.parse(options.input));
  const merged = numbered(/^api --method PUT repos\\/o\\/r\\/pulls\\/(\\d+)\\/merge -f merge_method=squash -f sha=[0-9a-f]{40}$/);
  if (merged) {
    if (merged.draft) refuse('Pull Request is still a draft (HTTP 405)');
    if (!said.endsWith(merged.head.sha)) refuse('Head branch was modified. Review and try the merge again. (HTTP 409)');
    return change(merged, { state: 'closed', merged_at: new Date().toISOString() });
  }
  const again = /^api --method POST repos\\/o\\/r\\/actions\\/runs\\/(\\d+)\\/rerun-failed-jobs$/.exec(said);
  if (again) return change(Object.values(runs).flat().find((run) => run.id === Number(again[1])), { status: 'queued', conclusion: null, run_attempt: 2 });
  if (said === 'api --method POST repos/o/r/pulls --input -') {
    const { title, body, head, base, draft } = JSON.parse(options.input);
    const number = Math.max(0, ...prs.map((pr) => pr.number)) + 1;
    const sha = real('git', ['-C', process.env.TEST_GITHUB_FOLDER, 'rev-parse', head], { encoding: 'utf8' }).trim();
    prs.push({ number, html_url: 'https://github.com/o/r/pull/' + number, state: 'open', merged_at: null });
    return change(prs.at(-1), { title, body, base, draft, head: { ref: head, sha } });
  }
  if (said === 'api repos/o/r/rules/branches/main') return JSON.stringify([{ type: 'required_status_checks', parameters: { required_status_checks: data.required.map((context) => ({ context })) } }]);
  const call = args.find((arg) => arg.startsWith('repos/o/r/')).slice('repos/o/r/'.length);
  const list = /^pulls\\?state=(open|all)&head=o:([^&]+)/.exec(call);
  if (list) {
    const found = prs.filter((pr) => pr.head.ref === decodeURIComponent(list[2]) && (list[1] === 'all' || pr.state === 'open'));
    return JSON.stringify(found.sort((a, b) => b.number - a.number));
  }
  const one = /^pulls\\/(\\d+)$/.exec(call);
  if (one) {
    const pr = prs.find((pr) => pr.number === Number(one[1]));
    pr.mergeable_state = data.mergeable.shift() ?? 'clean';
    writeFileSync(process.env.TEST_GITHUB, JSON.stringify(data));
    return JSON.stringify(pr);
  }
  const sha = /^actions\\/runs\\?head_sha=([0-9a-f]{40})/.exec(call);
  if (sha) return JSON.stringify({ workflow_runs: runs[sha[1]] ?? [] });
  throw new Error('no answer for ' + said);
};
syncBuiltinESMExports();
`;

// An installed app on Connor's laptop, with its repository on "GitHub".
//   place  the environment of another place, a cloud session say
function laptop(t, place = {}) {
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
  const data = { prs: [], runs: {}, required: ['lab-checks', 'lab-gate', 'CI result'], autoMergeAllowed: true, mergeable: [], told: [] };
  const save = () => writeFileSync(answers, JSON.stringify(data));
  save();

  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _p, CLAUDE_CODE_REMOTE: _c, ...env } = repo.env;
  let session;
  let said;
  const transcript = () => path.join(base, `${session}.jsonl`);
  const run = (args, input) => spawnSync(process.execPath, args, {
    cwd: repo.root,
    env: { ...env, ...place, CLAUDE_CODE_SESSION_ID: session, CLAUDE_CODE_FORK_SUBAGENT: '0', TEST_GITHUB: answers, TEST_GITHUB_FOLDER: github },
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
      said = result.stdout;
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
    // What GitHub holds now, after `edit` has changed it.
    github(edit = () => {}) {
      Object.assign(data, JSON.parse(readFileSync(answers, 'utf8')));
      edit(data);
      save();
      return data;
    },
    // What the prompt hook told the lead about the last thing he typed.
    said: () => said,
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

test('a change from `lab pr` to its merge: by GitHub, or by /lab-resume where GitHub does not', (t) => {
  for (const [where, place] of [['laptop', {}], ['cloud', { CLAUDE_CODE_REMOTE: 'true' }]]) {
    const { repo, open, type, said, lab, github, state, branch } = laptop(t, place);
    // Builds a change up to its PR, and returns what the lab printed for it.
    const build = (session, task, file, text) => {
      open(session);
      type(`/lab ${task}`);
      lab('next');
      repo.write(file, text);
      repo.commit(task);
      updateState(repo.root, branch(), (s) => {
        s.phase = 'receipt';
        s.checks = [{ name: 'unit', cmd: 'npx vitest run', failKind: 'none', exit: 0, testsRun: 4, skipped: 0, tree: repo.git('rev-parse', 'HEAD^{tree}'), flaky: false }];
      });
      assert.match(lab('next'), /^Step 8, receipt \(lane docs\)\./, where);
      lab('note', '--handoff', 'done: all of it. next: wait for CI');
      return lab('pr');
    };
    const pr = () => github().prs.at(-1);
    const green = (...names) => {
      const { number, head: { sha } } = pr();
      github((data) => { data.runs[sha] = names.map((name, i) => ({ id: number * 10 + i, name, event: 'pull_request', status: 'completed', conclusion: 'success', run_attempt: 1 })); });
    };

    // GitHub takes it from here: the PR is opened ready, once, and set to merge by itself.
    assert.equal(build('s1', 'Say hello', 'docs/hello.md', 'Hello.\n'), [
      'PR ready: https://github.com/o/r/pull/1',
      'GitHub merges it by itself once its checks are green.',
      'Type `/clear`. When CI finishes, type `/lab-resume`.',
      '',
    ].join('\n'), where);
    assert.deepEqual([pr().title, pr().base, pr().draft, pr().auto, pr().head.sha], ['Say hello', 'main', false, true, repo.git('rev-parse', 'HEAD')]);
    assert.match(pr().body, /<!-- lab-receipt:v1 /);
    assert.equal(github().told.length, 2);
    // He has second thoughts while the checks run. The PR is a draft until he types `merge`.
    type('stop');
    assert.match(said(), /Run `npm run lab -- resume` now: it holds the PR\./);
    assert.match(lab('next'), /it may not merge yet\.\nRun `npm run lab -- resume` now/);
    assert.match(lab('resume'), /he typed `stop`\.\nIt is a draft now, so GitHub does not merge it\./);
    assert.equal(pr().draft, true, where);
    assert.match(lab('next'), /^NEEDS CONNOR: this change is ready, and waits for his OK to merge: he typed `stop`\.\n/);
    type('merge');
    assert.match(lab('next'), /^Step 8, receipt/);
    assert.match(lab('pr'), /^PR ready: .*\nGitHub merges it by itself once its checks are green\.\n/);
    assert.deepEqual([pr().draft, pr().auto], [false, true], where);
    const told = github().told.length;
    // The checks are green and GitHub is a moment behind: resume merges it, once.
    open('s2');
    type('/lab-resume');
    assert.match(lab('resume'), /CI is still running, so the PR is not merged yet\./);
    green('lab-checks', 'lab-gate', 'CI');
    assert.match(lab('resume'), /^PR #1 on `lab\/say-hello` is merged\.\n.*\nSHIPPED https:\/\/github\.com\/o\/r\/pull\/1\n$/);
    assert.match(lab('resume'), /SHIPPED/);
    assert.deepEqual([github().told.length - told, pr().state, state('lab/say-hello').phase], [1, 'closed', 'shipped']);

    // A cloud session holds one change: the next one needs a session of its own.
    if (where === 'cloud') continue;
    // A repository without the ruleset: nothing is set to merge there, and resume does it.
    github((data) => { data.required = ['lab-checks']; });
    repo.git('push', '-q', 'origin', 'HEAD:main');
    assert.match(build('s3', 'Say goodbye', 'docs/bye.md', 'Bye.\n'), /\nGitHub's auto-merge is not on for it \(main does not require lab-gate and CI result\)\.\nType `\/clear`\. When CI finishes, type `\/lab-resume`: that merges it once its checks are green\.\n$/);
    assert.equal(pr().auto, undefined);
    green('lab-checks');
    assert.match(lab('resume'), /\nThe PR is not merged yet: lab-gate has not started at this commit\. /);
    // One of the app's own jobs fails by chance: it is started again, once, and passes.
    green('lab-checks', 'lab-gate', 'CI');
    const ci = (fields) => github((data) => { Object.assign(data.runs[data.prs.at(-1).head.sha].at(-1), fields); });
    ci({ conclusion: 'failure' });
    assert.match(lab('resume'), /\nCI failed: CI\.\n/);
    assert.equal(state('lab/say-goodbye').phase, 'check');
    assert.match(lab('resume', '--rerun'), /\nThe failed jobs are starting again, this once: CI\. /);
    assert.match(github().told.at(-1), /actions\/runs\/22\/rerun-failed-jobs$/);
    assert.match(lab('resume'), /\nCI is still running/);
    ci({ status: 'completed', conclusion: 'success' });
    // Another change got to main first, and GitHub needs a moment to see that this one conflicts.
    github((data) => { data.mergeable = ['unknown', 'dirty']; });
    assert.match(lab('resume'), /\nThe PR conflicts with main, so GitHub starts no checks for it\.\n/);
    assert.equal(state('lab/say-goodbye').phase, 'check');
    updateState(repo.root, 'lab/say-goodbye', (s) => { s.phase = 'ci'; });
    assert.match(lab('resume'), /SHIPPED https:\/\/github\.com\/o\/r\/pull\/2\n$/);
  }
});

test('/lab-resume <number> leaves a PR to the kit on its branch', (t) => {
  const { repo, open, type, lab, github, branch } = laptop(t);
  open('s1');
  type('/lab Say hello');
  lab('next');
  const change = branch();
  // The change began under the kit before the last update.
  repo.write('.lab/lock.json', JSON.stringify({ kitVersion: '0.0.9' }));
  repo.write('.lab/bin/lab.mjs', "console.log(`the kit of the branch: ${process.argv.slice(2).join(' ')}`);\nprocess.exitCode = 3;\n");
  const sha = repo.commit('as the older kit has it');
  repo.git('push', '-q', 'origin', change);
  github((data) => { data.prs.push({ number: 1, html_url: 'https://github.com/o/r/pull/1', state: 'open', merged_at: null, body: '', head: { ref: change, sha } }); });
  repo.git('switch', '-q', 'main');
  assert.equal(lab('resume', '1'), 'the kit of the branch: resume\n');
  assert.equal(branch(), change);
});
