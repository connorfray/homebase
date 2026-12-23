// `lab.mjs setup` and `lab.mjs uninstall` (PROTOCOL.md sections 0, 12 and Stage 5a).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { installProblems, kitVersion, runInstall, writeKit } from '../bin/installer.mjs';
import { ACTIONS_APP_ID, MERGE_OPTIONS, rulesetBody, RULESET_NAME, setupRepo } from '../bin/setup.mjs';
import { mergeClaudeMd, mergeLines, mergeSettings, unmergeClaudeMd, unmergeLines, unmergeSettings } from '../files/.lab/lib/merge.mjs';
import { homebaseClone, makeRepo } from './helpers.mjs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const lab = JSON.parse(read('../merge/settings.lab.json'));

//   existing  its rulesets;  settings  .lab/project.json on its main, or null
function fakeApi(existing = [], settings = null) {
  const calls = [];
  return {
    calls,
    projectSettings: () => settings,
    getRuleset: (id) => existing.find((ruleset) => ruleset.id === id),
    patchRepo: (body) => calls.push(['patchRepo', body]),
    enableAlerts: () => calls.push(['enableAlerts']),
    enableSecurityFixes: () => calls.push(['enableSecurityFixes']),
    listRulesets: () => existing,
    createRuleset: (body) => calls.push(['createRuleset', body]),
    updateRuleset: (id, body) => calls.push(['updateRuleset', id, body]),
  };
}

test('the ruleset is the one Stage 5a describes', () => {
  const body = rulesetBody(['lab-checks']);
  assert.deepEqual([body.name, body.target, body.enforcement, body.bypass_actors], ['lab-main', 'branch', 'active', []]);
  // On the default branch and on main by name, so the rules stay if the default changes.
  assert.deepEqual(body.conditions.ref_name, { include: ['~DEFAULT_BRANCH', 'refs/heads/main'], exclude: [] });
  assert.deepEqual(body.rules.map((rule) => rule.type), ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks']);
  const pr = body.rules[2].parameters;
  assert.equal(pr.required_approving_review_count, 0, 'an author cannot approve their own PR');
  assert.deepEqual(pr.allowed_merge_methods, ['squash']);
  const checks = body.rules[3].parameters;
  // Not "branch must be up to date": that would force a new head on every other open PR.
  assert.equal(checks.strict_required_status_checks_policy, false);
  // Each check names GitHub Actions as its source, so a posted commit status cannot stand in.
  assert.deepEqual(checks.required_status_checks, [{ context: 'lab-checks', integration_id: ACTIONS_APP_ID }]);
  assert.deepEqual(rulesetBody(['lab-checks', 'lab-gate']).rules[3].parameters.required_status_checks.map((c) => c.context), ['lab-checks', 'lab-gate']);
});

test('rulesets/lab-main.json is the ruleset setup applies with both checks required', () => {
  // The file for importing by hand into a later repo (Stage 5a). It is held equal to
  // what `setup --enforce` sends, so the two cannot drift apart.
  const file = JSON.parse(read('../rulesets/lab-main.json'));
  assert.deepEqual(file, rulesetBody(['lab-checks', 'lab-gate']));
  assert.deepEqual(file.bypass_actors, []);
  assert.deepEqual(file.rules.at(-1).parameters.required_status_checks.map((check) => check.context), ['lab-checks', 'lab-gate']);
  // Only what an import needs: no id, dates or links from one repository's copy.
  assert.deepEqual(Object.keys(file), ['name', 'target', 'enforcement', 'bypass_actors', 'conditions', 'rules']);
});

test('setup: merge options, Dependabot, and a new ruleset requiring lab-checks', () => {
  const api = fakeApi();
  const lines = setupRepo({ api });
  assert.deepEqual(api.calls.map((c) => c[0]), ['patchRepo', 'enableAlerts', 'enableSecurityFixes', 'createRuleset']);
  assert.deepEqual(api.calls[0][1], MERGE_OPTIONS);
  assert.deepEqual(MERGE_OPTIONS, { allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false, allow_auto_merge: true, delete_branch_on_merge: true });
  assert.deepEqual(api.calls[3][1], rulesetBody(['lab-checks']));
  assert.match(lines.join('\n'), /Ruleset lab-main: created, requiring lab-checks\./);
  assert.match(lines.at(-1), /must be rejected/);
});

test('setup again updates the ruleset in place; --enforce adds lab-gate; a Dependabot refusal is reported, not fatal', () => {
  const api = fakeApi([{ id: 7, name: 'other' }, { id: 42, ...rulesetBody(['lab-checks']) }]);
  api.enableSecurityFixes = () => { throw new Error('HTTP 422: alerts must be enabled first'); };
  const lines = setupRepo({ api, enforce: true });
  assert.deepEqual(api.calls.map((c) => c[0]), ['patchRepo', 'enableAlerts', 'updateRuleset']);
  assert.equal(api.calls[2][1], 42);
  assert.deepEqual(api.calls[2][2], rulesetBody(['lab-checks', 'lab-gate']));
  assert.match(lines.join('\n'), /Dependabot security updates: could not be turned on \(HTTP 422: alerts must be enabled first\)/);
  assert.match(lines.join('\n'), /Ruleset lab-main: updated, requiring lab-checks and lab-gate\./);
});

test('setup takes the required checks from the settings on main, and never drops one', () => {
  const checksOf = (api) => {
    setupRepo({ api });
    return api.calls.at(-1).at(-1).rules.at(-1).parameters.required_status_checks.map((check) => check.context);
  };
  assert.deepEqual(checksOf(fakeApi([], { gateMode: 'observe' })), ['lab-checks']);
  assert.deepEqual(checksOf(fakeApi([], { gateMode: 'enforce', requiredChecks: ['CI result'] })), ['lab-checks', 'lab-gate', 'CI result']);
  // One that is required already stays, whatever the settings say: a run cannot weaken main.
  const held = { id: 42, ...rulesetBody(['lab-checks', 'lab-gate', 'Deploy preview']) };
  assert.deepEqual(checksOf(fakeApi([held], { gateMode: 'observe' })), ['lab-checks', 'lab-gate', 'Deploy preview']);
  assert.deepEqual(checksOf(fakeApi([held], null)), ['lab-checks', 'lab-gate', 'Deploy preview']);
  // GitHub could not say what the settings are: nothing is changed on a guess.
  const offline = fakeApi([held]);
  offline.projectSettings = () => { throw new Error('HTTP 502'); };
  assert.throws(() => setupRepo({ api: offline }), /HTTP 502/);
  assert.deepEqual(offline.calls, []);
});

test('setup adds to a ruleset that exists, and takes nothing from it', () => {
  const template = rulesetBody(['lab-checks']);
  const [deletion, force, pr, checks] = template.rules;
  const his = {
    ...template,
    id: 42,
    source: 'o/app',
    bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
    conditions: { ref_name: { include: ['refs/heads/release', '~DEFAULT_BRANCH'], exclude: ['refs/heads/main', 'refs/heads/release/old'] } },
    rules: [
      deletion,
      { type: 'required_signatures' },
      { type: 'pull_request', parameters: { ...pr.parameters, allowed_merge_methods: ['merge', 'squash'], required_approving_review_count: 1, required_review_thread_resolution: true, required_reviewers: [] } },
      {
        type: 'required_status_checks',
        parameters: {
          strict_required_status_checks_policy: true,
          do_not_enforce_on_create: true,
          required_status_checks: [{ context: 'lab-checks' }, { context: 'Workers Builds: app', integration_id: 1234 }, { context: 'by hand' }],
        },
      },
    ],
  };
  const api = fakeApi([his], { gateMode: 'enforce', requiredChecks: ['CI result'] });
  setupRepo({ api });
  const [call, id, body] = api.calls.at(-1);
  assert.deepEqual([call, id], ['updateRuleset', 42]);
  assert.deepEqual(body, {
    ...template,
    // Nobody passes it by, and main is in it.
    bypass_actors: [],
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH', 'refs/heads/main', 'refs/heads/release'], exclude: ['refs/heads/release/old'] } },
    rules: [
      deletion,
      force,
      { type: 'pull_request', parameters: { ...pr.parameters, required_approving_review_count: 1, required_review_thread_resolution: true, required_reviewers: [] } },
      {
        type: checks.type,
        parameters: {
          strict_required_status_checks_policy: true,
          do_not_enforce_on_create: true,
          // The lab's two come from GitHub Actions. His own come from where he said.
          required_status_checks: [
            { context: 'lab-checks', integration_id: ACTIONS_APP_ID }, { context: 'lab-gate', integration_id: ACTIONS_APP_ID },
            { context: 'CI result', integration_id: ACTIONS_APP_ID }, { context: 'Workers Builds: app', integration_id: 1234 }, { context: 'by hand' },
          ],
        },
      },
      { type: 'required_signatures' },
    ],
  });
  // Run again on what it has set, it sets the same.
  const again = fakeApi([{ ...body, id: 42 }], { gateMode: 'enforce', requiredChecks: ['CI result'] });
  setupRepo({ api: again });
  assert.deepEqual(again.calls.at(-1), ['updateRuleset', 42, body]);
});

test('command line: setup refuses inside a Claude Code shell', () => {
  const script = fileURLToPath(new URL('../bin/lab.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, 'setup'], { env: { ...process.env, CLAUDECODE: '1' }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /setup changes repository protection\. Close every session/);
  // A repository's name goes into a shell line, so only a plain one is taken. `--enforce` is
  // for the window: with `--repo` the settings on main decide.
  for (const args of [['frobnicate'], ['rollout'], ['rollout', 'o/app; rm x'], ['rollout', 'app'], ['setup', '--repo'], ['setup', '--repo', 'o/app"'], ['setup', '--repo', 'o/app', '--enforce'], ['setup', '--enforce', '--repo', 'o/app']]) {
    const usage = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(usage.status, 2, args.join(' '));
    assert.match(usage.stderr, /Usage: lab\.mjs install \[--new\] \[--yes\] \| update \| repair \| uninstall \| setup \[--enforce \| --repo <owner\/name>\] \| rollout <owner\/name> \| install-managed \| release/);
  }
});

test('unmerge is the reverse of merge, and leaves the project\'s own settings alone', () => {
  const own = {
    model: 'opus',
    permissions: { allow: ['Bash(npm test)'], deny: ['Bash(rm -rf /*)'] },
    env: { MY_FLAG: '1' },
    hooks: { Notification: [{ hooks: [{ type: 'command', command: 'node', args: ['scripts/my-hook.mjs'] }] }] },
  };
  assert.deepEqual(unmergeSettings(mergeSettings(own, lab), lab), own);
  assert.deepEqual(unmergeSettings(mergeSettings({}, lab), lab), {});
  // A switch the project has since set differently is the project's: it stays.
  const changed = { ...mergeSettings(own, lab), includeGitInstructions: true };
  assert.equal(unmergeSettings(changed, lab).includeGitInstructions, true);

  const block = read('../merge/CLAUDE.lab.md');
  assert.equal(unmergeClaudeMd(mergeClaudeMd('# App\n\nUse npm.\n', block)), '# App\n\nUse npm.\n');
  assert.equal(unmergeClaudeMd(mergeClaudeMd('', block)), '');
  assert.equal(unmergeClaudeMd(`# App\n\n${block.trim()}\n\n## After\nKept.\n`), '# App\n\n## After\nKept.\n');
  assert.equal(unmergeClaudeMd('# App\n\nNo block here.\n'), '# App\n\nNo block here.\n');
  const ignore = read('../merge/gitignore.lab');
  assert.equal(unmergeLines(mergeLines('node_modules/\ndist/\n', ignore)), 'node_modules/\ndist/\n');
  assert.equal(unmergeLines(mergeLines('', ignore)), '');
});

test('uninstall removes the kit on its own branch and keeps what is the project\'s', (t) => {
  const repo = makeRepo(t);
  repo.write('package.json', `${JSON.stringify({ name: 'pilot', private: true, scripts: { test: 'vitest' }, devDependencies: { vitest: '5.1.2' } }, null, 2)}\n`);
  repo.write('.gitignore', 'node_modules/\n');
  repo.write('CLAUDE.md', '# Pilot\n\nUse npm.\n');
  repo.write('.claude/settings.json', `${JSON.stringify({ permissions: { allow: ['Bash(npm test)'] } }, null, 2)}\n`);
  repo.commit('the app');
  const before = Object.fromEntries(['package.json', '.gitignore', 'CLAUDE.md', '.claude/settings.json'].map((file) => [file, readFileSync(path.join(repo.root, file), 'utf8')]));
  const homebase = homebaseClone(t);
  const { CLAUDECODE: _c, ...env } = repo.env;
  runInstall({ project: repo.root, homebase: homebase.root, mode: 'install', env });
  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--ff-only', `lab/install-kit-${kitVersion()}`);
  repo.write('docs/lab/standards.md', '# Standards\n\nOurs.\n');
  repo.commit('our notebook');
  // The lab's working files, which only the kit's own lines in .gitignore keep out of git.
  repo.write('.lab/work/lab-x/state.json', '{}\n');
  repo.write('.lab/tmp/list.json', '[]\n');
  assert.equal(repo.git('status', '--porcelain'), '');

  const result = runInstall({ project: repo.root, homebase: homebase.root, mode: 'uninstall', env });
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.deepEqual([result.branch, repo.git('log', '-1', '--format=%s')], ['lab/uninstall-kit', 'Uninstall the lab kit']);
  assert.deepEqual(repo.git('status', '--porcelain', '--untracked-files=all').split('\n'), ['?? .lab/tmp/list.json', '?? .lab/work/canary.json', '?? .lab/work/lab-x/state.json'], 'they stay, and are not committed');
  assert.match(result.lines.join('\n'), /stay in this folder and are not committed: \.lab\/work\/, \.lab\/tmp\/\./);
  // The merged files are back to what they were before the install.
  for (const [file, text] of Object.entries(before)) assert.equal(readFileSync(path.join(repo.root, file), 'utf8'), text, file);
  assert.equal(existsSync(path.join(repo.root, '.gitattributes')), false, 'it held only the kit\'s lines');
  // Kit files and the lock are gone; the project's own lab files stay.
  for (const file of ['.lab/bin/lab.mjs', '.lab/hooks/guard.mjs', '.lab/rules.json', '.lab/lock.json', '.claude/skills/lab/SKILL.md', '.github/workflows/lab-gate.yml']) {
    assert.equal(existsSync(path.join(repo.root, file)), false, file);
  }
  for (const file of ['.lab/project.json', '.lab/quarantine.json', '.dependency-cruiser.cjs', 'docs/lab/index.md']) assert.equal(existsSync(path.join(repo.root, file)), true, file);
  assert.equal(readFileSync(path.join(repo.root, 'docs/lab/standards.md'), 'utf8'), '# Standards\n\nOurs.\n');
  assert.match(result.lines.join('\n'), /Open the PR yourself \(the lab script is gone from this branch\)/);
  assert.match(result.lines.join('\n'), /cloud sessions on this app no longer show in the session widget/);

  repo.git('switch', '-q', 'main');
  repo.git('merge', '-q', '--ff-only', 'lab/uninstall-kit');
  repo.git('branch', '-q', '-d', 'lab/uninstall-kit');
  assert.deepEqual(installProblems({ project: repo.root, homebase: homebase.root, mode: 'uninstall', env }), ['the kit is not installed here']);
  // Uninstall does not need an up-to-date homebase: it only removes.
  homebase.write('scratch.txt', 'x');
  homebase.commit('ahead');
  assert.deepEqual(installProblems({ project: repo.root, homebase: homebase.root, mode: 'install', env }).filter((p) => p.startsWith('homebase')).length, 1);
  assert.deepEqual(installProblems({ project: repo.root, homebase: homebase.root, mode: 'uninstall', env }), ['the kit is not installed here']);
});

test('uninstall leaves the working files out, also where the project ignores them itself', (t) => {
  const left = ['.lab/work/lab-x/state.json', '.lab/tmp/list.json', 'lab-repro/a.test.ts', 'lab-reviews/r.md'];
  // [the project's own .gitignore, a file of such a folder that is tracked all the same]
  for (const [ignore, tracked] of [['tmp/\n'], ['.lab/tmp/\nlab-reviews/\n'], ['lab-*/\n'], ['lab-reviews/*.md\n'], ['lab-reviews/\n', 'lab-reviews/kept.md']]) {
    const repo = makeRepo(t);
    repo.write('.gitignore', ignore);
    if (tracked) {
      repo.write(tracked, 'ours\n');
      repo.git('add', '--force', tracked);
    }
    repo.commit('the app');
    writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
    repo.commit('install the kit');
    for (const file of left) repo.write(file, 'left\n');
    const { CLAUDECODE: _c, ...env } = repo.env;
    const result = runInstall({ project: repo.root, homebase: repo.root, mode: 'uninstall', env });
    assert.equal(result.ok, true, `${ignore}: ${result.lines.join('\n')}`);
    assert.equal(repo.git('log', '-1', '--format=%s'), 'Uninstall the lab kit');
    const files = repo.git('ls-files').split('\n');
    assert.deepEqual(files.filter((file) => left.includes(file)), [], ignore);
    assert.equal(files.includes('lab-reviews/kept.md'), tracked !== undefined);
    assert.equal(readFileSync(path.join(repo.root, '.gitignore'), 'utf8'), ignore);
    for (const file of left) assert.equal(existsSync(path.join(repo.root, file)), true, file);
  }
});
