// The guard hook, end to end: the real script in a real repository that has the kit's
// files, given the JSON Claude Code hands a PreToolUse hook on stdin.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { validate } from '../files/.lab/lib/schema.mjs';
import {
  approvalsOf,
  canaryPath,
  loadSchema,
  readCanaries,
  readState,
  recordCanary,
  statePath,
  updateState,
  withLock,
  writeState,
} from '../files/.lab/lib/state.mjs';
import { ISO, makeRepo, newState, SHA256 } from './helpers.mjs';

const SHA = 'a'.repeat(40);


// Runs the hook as Claude Code would. Returns {code, err}.
function hook(repo, toolName, toolInput, extra = {}) {
  const input = {
    session_id: 'session-1',
    transcript_path: path.join(repo.root, 'no-transcript.jsonl'),
    cwd: repo.root,
    permission_mode: 'auto',
    hook_event_name: 'PreToolUse',
    tool_name: toolName,
    tool_input: toolInput,
    ...extra,
  };
  const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'hooks', 'guard.mjs')], {
    cwd: repo.root,
    env: repo.env,
    input: typeof extra.raw === 'string' ? extra.raw : JSON.stringify(input),
    encoding: 'utf8',
  });
  return { code: result.status, err: result.stderr, out: result.stdout };
}
const bash = (repo, command, extra) => hook(repo, 'Bash', { command }, extra);

function labRepo(t) {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\ndist/\n');
  repo.commit('add the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  return repo;
}

test('allowed calls exit 0 and print nothing', (t) => {
  const repo = labRepo(t);
  for (const command of ['git status', 'npm test', 'git commit -m "work"', 'git push origin lab/x', 'git push -u origin HEAD']) {
    assert.deepEqual(bash(repo, command), { code: 0, err: '', out: '' }, command);
  }
  assert.equal(hook(repo, 'Write', { file_path: path.join(repo.root, 'src', 'a.ts'), content: 'x' }).code, 0);
  assert.equal(hook(repo, 'Edit', { file_path: 'src/a.ts' }).code, 0);
});

test('denied calls exit 2 and say which rule and why', (t) => {
  const repo = labRepo(t);
  for (const [command, rule] of [
    ['git push origin main', 'G1'],
    ['git push origin HEAD:main', 'G1'],
    ['git push --force origin lab/x', 'G2'],
    ['gh pr merge 3 --squash', 'G4'],
    ['npx wrangler deploy', 'G5'],
    ['claude -p hi', 'G6'],
    ['echo x > .lab/rules.json', 'G7'],
    ['node .lab/hooks/prompt.mjs', 'G8'],
    ['git -c core.hooksPath=x status', 'GC1'],
  ]) {
    const result = bash(repo, command);
    assert.equal(result.code, 2, command);
    assert.match(result.err, new RegExp(`^lab guard ${rule}: `), command);
  }
  const write = hook(repo, 'Write', { file_path: '.lab/rules.json', content: '{}' });
  assert.equal(write.code, 2);
  assert.match(write.err, /^lab guard G7: /);
  assert.equal(hook(repo, 'Agent', { subagent_type: 'general-purpose', prompt: 'x' }).code, 2);
  assert.equal(hook(repo, 'mcp__github__merge_pull_request', {}).code, 2);
});

test('G3 reads the real branch: a commit is denied on main and allowed on a lab branch', (t) => {
  const repo = labRepo(t);
  assert.equal(bash(repo, 'git commit -m x').code, 0);
  repo.git('switch', '-q', 'main');
  const onMain = bash(repo, 'git commit -m x');
  assert.equal(onMain.code, 2);
  assert.match(onMain.err, /^lab guard G3: no commits on main/);
  // On main, HEAD is main, so a HEAD push is a push to main.
  assert.match(bash(repo, 'git push origin HEAD').err, /^lab guard G1: /);
  // A command that names a folder that is no repository cannot be judged.
  assert.match(bash(repo, 'git -C .. commit -m x').err, /^lab guard G3: cannot tell/);
});

test('G1 and G3 find the branch of a folder in Git Bash\'s spelling', (t) => {
  const repo = labRepo(t);
  const above = path.dirname(repo.root);
  repo.git('worktree', 'add', '-q', path.join(above, 'session'), '-b', 'claude/session');
  repo.git('switch', '-q', 'main');
  // On Windows Git Bash writes C:\x as /c/x. Elsewhere a path has one spelling.
  const folders = process.platform === 'win32' ? `/${above[0].toLowerCase()}${above.slice(2).replaceAll('\\', '/')}` : above;
  for (const command of [`git -C ${folders}/session commit -m x`, `cd ${folders}/session && git push origin HEAD`, `git --git-dir=${folders}/session/.git commit -m x`]) {
    assert.deepEqual(bash(repo, command), { code: 0, err: '', out: '' }, command);
  }
  assert.match(bash(repo, `git -C ${folders}/repo commit -m x`).err, /^lab guard G3: no commits on main/);
  assert.match(bash(repo, `cd ${folders}/repo && git push origin HEAD`).err, /^lab guard G1: /);
  assert.match(bash(repo, `git -C ${folders}/gone commit -m x`).err, /^lab guard G3: cannot tell/);
  // Where `~` leads is for the shell to say: quoted, or after `--git-dir=`, it is a name.
  const atHome = { ...repo, env: { ...repo.env, HOME: above, USERPROFILE: above } };
  for (const command of ["git -C '~/session' commit -m x", 'git --git-dir=~/session/.git commit -m x']) {
    assert.match(bash(atHome, command).err, /^lab guard G3: cannot tell/, command);
  }
});

test('paths are resolved from the folder the session is in', (t) => {
  const repo = labRepo(t);
  repo.write('apps/web/index.ts', 'x');
  const inApp = { cwd: path.join(repo.root, 'apps', 'web') };
  assert.match(hook(repo, 'Write', { file_path: '../../.lab/rules.json' }, inApp).err, /^lab guard G7: /);
  assert.equal(hook(repo, 'Write', { file_path: 'index.ts' }, inApp).code, 0);
  assert.match(bash(repo, 'rm ../../.github/workflows/lab-gate.yml', inApp).err, /^lab guard G7: /);
  assert.match(hook(repo, 'Write', { file_path: path.join(repo.root, '.LAB', 'Rules.json') }).err, /^lab guard G7: /);
});

test('a recorded `gate change` lifts G7, and a denial without one writes the card', (t) => {
  const repo = labRepo(t);
  writeState(repo.root, 'lab/x', newState());
  const denied = hook(repo, 'Write', { file_path: '.lab/rules.json' });
  assert.equal(denied.code, 2);
  assert.match(denied.err, /Connor can lift this by typing `gate change` as his whole message\.$/m);
  assert.deepEqual(readState(repo.root, 'lab/x').pendingCard, { id: 'guard-G7', replies: ['gate change', 'stop'] });

  updateState(repo.root, 'lab/x', (state) => {
    state.approvals.push({ kind: 'reply', value: 'gate change', promptSha256: SHA256, at: ISO });
  });
  assert.equal(hook(repo, 'Write', { file_path: '.lab/rules.json' }).code, 0);
  // G9 is not lifted by it.
  assert.match(hook(repo, 'Write', { file_path: '.claude/settings.local.json' }).err, /^lab guard G9: /);
  // Another branch's approval does not count here.
  repo.git('switch', '-q', '-c', 'lab/y');
  assert.equal(hook(repo, 'Write', { file_path: '.lab/rules.json' }).code, 2);
});

test('the lane, the budget and outside text come from the state of the current branch', (t) => {
  const repo = labRepo(t);
  // No change in progress: web tools pass.
  assert.equal(hook(repo, 'WebSearch', { query: 'vitest json reporter' }).code, 0);

  writeState(repo.root, 'lab/x', newState());
  assert.equal(hook(repo, 'WebSearch', { query: 'vitest json reporter' }).code, 0);
  assert.equal(hook(repo, 'WebFetch', { url: 'https://example.com/docs' }).code, 0);
  assert.deepEqual(readState(repo.root, 'lab/x').outsideText, [
    'WebSearch vitest json reporter',
    'WebFetch https://example.com/docs',
  ]);

  updateState(repo.root, 'lab/x', (state) => {
    state.lane.effective = 'critical';
  });
  const critical = hook(repo, 'WebSearch', { query: 'x' });
  assert.match(critical.err, /^lab guard G12: .*`allow web`/);
  assert.deepEqual(readState(repo.root, 'lab/x').pendingCard, { id: 'guard-G12', replies: ['allow web', 'stop'] });
  // An MCP tool that is not on the list gets no card: `allow web` would not lift it.
  const mcp = hook(repo, 'mcp__github__add_issue_comment', {});
  assert.equal(mcp.code, 2);
  assert.doesNotMatch(mcp.err, /Connor can lift this/);

  updateState(repo.root, 'lab/x', (state) => {
    state.budget.prSpendUsd = 3.5;
  });
  const paused = bash(repo, 'npm test');
  assert.match(paused.err, /^lab guard G13: Budget pause: summarize the state for Connor\./);
  assert.match(paused.err, /`budget \+<N>`/);
  assert.equal(hook(repo, 'Read', { file_path: 'README.md' }).code, 0, 'reads still work during a pause');
});

test('a lab-reviewer is held to the repository, its brief and its diff', (t) => {
  const repo = labRepo(t);
  writeState(repo.root, 'lab/x', newState());
  repo.write('.lab/work/lab/x/review-brief-1-1.md', 'INPUT abc\n');
  repo.write('dist/app.js', 'x');
  const reviewer = { agent_type: 'lab-reviewer' };
  const read = (file, extra = reviewer) => hook(repo, 'Read', { file_path: file }, extra);
  assert.equal(read('README.md').code, 0);
  assert.equal(read('.lab/work/lab/x/review-brief-1-1.md').code, 0);
  assert.equal(read(path.join(repo.root, '.lab', 'rules.json')).code, 0);
  for (const file of ['.lab/work/lab/x/state.json', '.git/HEAD', 'dist/app.js', path.join(repo.root, '..', 'gitconfig')]) {
    const result = read(file);
    assert.equal(result.code, 2, file);
    assert.match(result.err, /^lab guard GC5: /);
  }
  assert.match(hook(repo, 'Grep', { pattern: 'go', path: '.lab/work' }, reviewer).err, /^lab guard GC5: /);
  // The lead and other agents read freely.
  assert.equal(read('.lab/work/lab/x/state.json', {}).code, 0);
  assert.equal(read('.git/HEAD', { agent_type: 'lab-scout' }).code, 0);
});

test('each guarded call leaves a canary for this session', (t) => {
  const repo = labRepo(t);
  assert.equal(existsSync(canaryPath(repo.root)), false);
  const transcript = path.join(repo.root, 'transcript.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'attachment', version: '2.1.337' })}\n`);
  bash(repo, 'git status', { session_id: 'session-7', permission_mode: 'default', transcript_path: transcript });
  let [canary] = readCanaries(repo.root);
  assert.deepEqual(
    { ...canary, at: 'x' },
    { event: 'PreToolUse', cliVersion: '2.1.337', permissionMode: 'default', sessionId: 'session-7', at: 'x' },
  );
  assert.ok(Math.abs(Date.now() - Date.parse(canary.at)) < 60_000);
  // A denied call fires it too, and the latest fire replaces the one before.
  bash(repo, 'git push origin main', { session_id: 'session-8' });
  assert.equal(readCanaries(repo.root).length, 1);
  [canary] = readCanaries(repo.root);
  assert.deepEqual([canary.sessionId, canary.cliVersion], ['session-8', 'unknown']);
  assert.deepEqual(validate(loadSchema('canary'), readCanaries(repo.root)), []);
});

test('it fails closed: unreadable input, rules or state is a denial', (t) => {
  const repo = labRepo(t);
  const garbage = hook(repo, 'Bash', {}, { raw: 'not json' });
  assert.equal(garbage.code, 2);
  assert.match(garbage.err, /^lab guard: denied, because the guard could not decide/);
  assert.equal(hook(repo, 'Bash', {}, { raw: '{}' }).code, 2);
  assert.equal(hook(repo, 'Bash', {}).code, 2, 'a Bash call with no command');

  writeState(repo.root, 'lab/x', newState());
  writeFileSync(statePath(repo.root, 'lab/x'), '{"approvals": [{"value": "gate change"}]}');
  const forged = hook(repo, 'Write', { file_path: '.lab/rules.json' });
  assert.equal(forged.code, 2);
  assert.match(forged.err, /does not fit its schema/);
  writeState(repo.root, 'lab/x', newState());

  const rulesPath = path.join(repo.root, '.lab', 'rules.json');
  const rules = JSON.parse(readFileSync(rulesPath, 'utf8'));
  writeFileSync(rulesPath, JSON.stringify({ ...rules, rules: [...rules.rules, { ...rules.rules[0], id: 'G99' }] }));
  assert.match(bash(repo, 'git status').err, /unknown rule G99/);
  writeFileSync(rulesPath, '{}');
  assert.equal(bash(repo, 'git status').code, 2);
});

test('state: approvals, locked updates and canaries', (t) => {
  const repo = labRepo(t);
  assert.equal(readState(repo.root, 'lab/x'), null);
  assert.equal(updateState(repo.root, 'lab/x', () => assert.fail('no state to update')), null);
  assert.deepEqual(approvalsOf(null), { gateChange: false, allowWeb: false });
  writeState(repo.root, 'lab/x', newState());
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work', 'lab', 'x', 'state.json')), true);
  const approval = (value) => ({ kind: 'reply', value, promptSha256: SHA256, at: ISO });
  const next = updateState(repo.root, 'lab/x', (state) => ({ ...state, approvals: [approval('allow web'), approval('go')] }));
  assert.deepEqual(approvalsOf(next), { gateChange: false, allowWeb: true });
  assert.throws(() => writeState(repo.root, 'lab/x', { ...newState(), surprise: 1 }), /unknown key "surprise"/);
  assert.throws(() => updateState(repo.root, 'lab/x', (state) => ({ ...state, phase: 7 })), /does not fit its schema/);
  assert.equal(readState(repo.root, 'lab/x').phase, 'build', 'a refused write changes nothing');

  // The lock is released after a throw, and a stale one is not needed for the next call.
  assert.throws(() => withLock(repo.root, () => { throw new Error('boom'); }), /boom/);
  assert.equal(withLock(repo.root, () => 'free'), 'free');
  assert.equal(existsSync(path.join(repo.root, '.lab', 'work', '.lock')), false);

  const canary = (event, sessionId) => ({ event, cliVersion: '2.1.337', permissionMode: 'auto', sessionId, at: ISO });
  recordCanary(repo.root, canary('SessionStart', 's1'));
  recordCanary(repo.root, canary('PreToolUse', 's1'));
  recordCanary(repo.root, canary('SessionStart', 's2'));
  assert.deepEqual(readCanaries(repo.root).map((c) => [c.event, c.sessionId]), [['PreToolUse', 's1'], ['SessionStart', 's2']]);
  writeFileSync(canaryPath(repo.root), 'broken');
  recordCanary(repo.root, canary('Stop', 's3'));
  assert.deepEqual(readCanaries(repo.root).map((c) => c.event), ['Stop']);
});

// The project file of a fresh install, with the given keys added.
const projectWith = (extra) => `${JSON.stringify({ ...JSON.parse(readFileSync(new URL('../seed/.lab/project.json', import.meta.url), 'utf8')), ...extra }, null, 2)}\n`;

test('the project file says which of its own agents and MCP tools a session may use', (t) => {
  const repo = labRepo(t);
  const agent = (type) => hook(repo, 'Agent', { subagent_type: type, prompt: 'x', description: 'x' });
  const card = () => hook(repo, 'mcp__ccd_session__start_session', { title: 'Next' });
  repo.write('.lab/project.json', projectWith({}));
  assert.equal(agent('music-theorist').code, 2);
  assert.equal(card().code, 2);

  repo.write('.lab/project.json', projectWith({ extraAgents: ['music-theorist'], extraMcpTools: ['mcp__ccd_session__start_session'] }));
  assert.deepEqual(agent('music-theorist'), { code: 0, err: '', out: '' });
  assert.deepEqual(card(), { code: 0, err: '', out: '' });
  assert.match(agent('general-purpose').err, /^lab guard G10: only lab-reviewer, lab-scout and the agents listed under extraAgents/);
  // A session cannot add to the list itself.
  assert.match(hook(repo, 'Write', { file_path: path.join(repo.root, '.lab', 'project.json'), content: '{}' }).err, /^lab guard G7: /);

  // A list with a name it may not hold, or a broken file, allows nobody, and every
  // other rule still decides as before.
  for (const text of [projectWith({ extraAgents: ['music-theorist', 'lab-reviewer'] }), projectWith({ extraMcpTools: ['mcp__*'] }), '{ not json']) {
    repo.write('.lab/project.json', text);
    const denied = agent('music-theorist');
    assert.equal(denied.code, 2);
    assert.match(denied.err, /^lab guard G10: .*\(\.lab\/project\.json could not be read: /);
    assert.equal(card().code, 2);
    assert.equal(agent('lab-scout').code, 0);
    assert.equal(bash(repo, 'git status').code, 0);
    assert.match(bash(repo, 'git push origin main').err, /^lab guard G1: /);
  }
});

test('a builder in its own checkout can edit, commit and push nothing but its own work', (t) => {
  const repo = labRepo(t);
  repo.write('src/a.ts', 'export const a = 1;\n');
  repo.commit('a file');
  // What Claude Code does for an agent with `isolation: worktree`.
  const checkout = path.join(repo.root, '.claude', 'worktrees', 'agent-1');
  repo.git('worktree', 'add', '-q', checkout, '-b', 'worktree-agent-1');
  const extra = { cwd: checkout, agent_type: 'frontend-engineer', agent_id: 'a1' };
  for (const file of [path.join(checkout, 'src', 'a.ts'), path.join(checkout, 'src', 'new.test.ts'), 'src/a.ts']) {
    assert.deepEqual(hook(repo, 'Edit', { file_path: file, old_string: 'a', new_string: 'b' }, extra), { code: 0, err: '', out: '' }, file);
  }
  assert.equal(bash(repo, 'git add -A && git commit -m "work"', extra).code, 0);
  assert.equal(bash(repo, 'cp src/a.ts src/b.ts', extra).code, 0);
  for (const file of ['CLAUDE.md', '.lab/rules.json', '.claude/settings.json']) assert.match(hook(repo, 'Write', { file_path: path.join(checkout, file), content: 'x' }, extra).err, /^lab guard G7: /, file);
  assert.match(bash(repo, 'git push', extra).err, /^lab guard G1: /);
  assert.match(bash(repo, 'git push origin worktree-agent-1', extra).err, /^lab guard G1: /);
  assert.match(bash(repo, 'git push origin HEAD:main', extra).err, /^lab guard G1: /);
  // The lead takes the work into its own branch.
  assert.equal(bash(repo, 'git merge worktree-agent-1').code, 0);
});

test('wildcards with full paths, on this machine\'s own kind of path', (t) => {
  const repo = labRepo(t);
  const checkout = path.join(repo.root, '.claude', 'worktrees', 'agent-1');
  repo.git('worktree', 'add', '-q', checkout, '-b', 'worktree-agent-1');
  const extra = { cwd: checkout, agent_type: 'frontend-engineer', agent_id: 'a1' };
  // Quoted, as a shell needs for Windows' backslashes.
  const remove = (file) => hook(repo, 'PowerShell', { command: `Remove-Item -Recurse -Force "${file}"` }, extra);
  assert.deepEqual(remove(path.join(checkout, 'dist', '*')), { code: 0, err: '', out: '' });
  assert.deepEqual(remove(path.join(repo.root, 'dist', '*')), { code: 0, err: '', out: '' });
  assert.match(remove(path.join(checkout, '.lab', '*')).err, /^lab guard G7: /);
  assert.match(remove(path.join(repo.root, '.claude', '*')).err, /^lab guard G7: /);
  assert.match(remove(['..', '..', 'settings.*'].join(path.sep)).err, /^lab guard G7: /);
});

test('another checkout of the repository: its protected files stay protected, and no card is offered', (t) => {
  const repo = labRepo(t);
  const beside = path.join(path.dirname(repo.root), 'repo-session');
  repo.git('worktree', 'add', '-q', beside, '-b', 'claude/session');
  writeState(repo.root, 'lab/x', newState({ approvals: [{ kind: 'reply', value: 'gate change', promptSha256: SHA256, at: ISO }] }));
  const workflow = path.join(beside, '.github', 'workflows', 'lab-gate.yml');
  const edit = (file, extra) => hook(repo, 'Edit', { file_path: file, old_string: 'a', new_string: 'b' }, extra);
  // Named in full, from inside it, and through the shell.
  const there = { cwd: beside };
  for (const denied of [edit(workflow), edit('.github/workflows/lab-gate.yml', there), hook(repo, 'PowerShell', { command: `Remove-Item "${workflow}"` }), bash(repo, 'git restore .github/workflows/lab-gate.yml', there)]) {
    assert.equal(denied.code, 2);
    assert.match(denied.err, /^lab guard G7: .*in another checkout of this repository/);
    assert.ok(denied.err.includes(`started from a terminal in ${beside}`), denied.err);
    assert.doesNotMatch(denied.err, /Connor can lift this/);
  }
  assert.equal(readState(repo.root, 'lab/x').pendingCard, undefined);
  assert.match(edit(path.join(beside, '.claude', 'settings.local.json')).err, /^lab guard G9: /);
  assert.match(edit(path.join(beside, '.lab', 'work', 'canary.json')).err, /^lab guard G8: /);
  // Ordinary work there goes on, and the approval still counts for this checkout.
  assert.deepEqual(edit(path.join(beside, 'src', 'a.ts')), { code: 0, err: '', out: '' });
  assert.equal(bash(repo, 'git add -A && git commit -m "work"', there).code, 0);
  assert.equal(bash(repo, 'git push origin claude/session', there).code, 0);
  assert.equal(edit(path.join(repo.root, '.github', 'workflows', 'lab-gate.yml')).code, 0);
});

test('with no change in progress a denial says so, instead of asking for `gate change`', (t) => {
  const repo = labRepo(t);
  for (const denied of [hook(repo, 'Write', { file_path: 'CLAUDE.md', content: 'x' }), bash(repo, 'rm .lab/*.json'), bash(repo, 'git apply x.patch')]) {
    assert.equal(denied.code, 2);
    assert.match(denied.err, /^lab guard G7: /);
    assert.doesNotMatch(denied.err, /Show Connor the card|Connor can lift this|needs `gate change`/);
  }
  assert.equal(readState(repo.root, 'lab/x'), null);
});

test('a denial that no reply lifts writes no card', (t) => {
  const repo = labRepo(t);
  writeState(repo.root, 'lab/x', newState());
  const link = bash(repo, 'ln -s src other');
  assert.match(link.err, /^lab guard G7: creating a link is not allowed/);
  assert.doesNotMatch(link.err, /Connor can lift this/);
  assert.equal(readState(repo.root, 'lab/x').pendingCard, undefined);
});
