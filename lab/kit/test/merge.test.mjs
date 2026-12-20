import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { mergeClaudeMd, mergeLines, mergeSettings } from '../files/.lab/lib/merge.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const lab = JSON.parse(read('../merge/settings.lab.json'));
const block = read('../merge/CLAUDE.lab.md');
const ignore = read('../merge/gitignore.lab');
const attributes = read('../merge/gitattributes.lab');
const protocol = read('../../PROTOCOL.md');

test('the kit settings are the ones PROTOCOL.md section 12 prints', () => {
  const start = protocol.indexOf('{"hooks": {');
  const end = protocol.indexOf('\n```', start);
  assert.deepEqual(lab, JSON.parse(protocol.slice(start, end)));
});

test('the CLAUDE.md block is the one PROTOCOL.md section 12 prints, and stays small', () => {
  const start = protocol.indexOf('<!-- lab-kit -->');
  const end = protocol.indexOf('<!-- /lab-kit -->') + '<!-- /lab-kit -->'.length;
  assert.equal(block.replace(/\r\n/g, '\n').trim(), protocol.slice(start, end).replace(/\r\n/g, '\n'));
  assert.ok(block.split('\n').length < 20);
  assert.ok(block.length < 3000 * 3, 'far under 3K tokens');
});

test('tools for text Connor did not type are denied by the kit settings', () => {
  const { deny } = lab.permissions;
  for (const tool of [
    'CronCreate', 'ScheduleWakeup', 'SendMessage', 'ListAgents', 'Workflow', 'RemoteTrigger',
    'AskUserQuestion', 'Agent(fork)', 'Agent(run_in_background:true)', 'mcp__claude-code-remote',
  ]) {
    assert.ok(deny.includes(tool), tool);
  }
  assert.deepEqual(lab.env, {
    CLAUDE_CODE_FORK_SUBAGENT: '0',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    CLAUDE_CODE_DISABLE_CRON: '1',
  });
  assert.equal(lab.crossSessionInbound, 'refuse');
  assert.equal(lab.includeGitInstructions, false);
  assert.equal(lab.disableAllHooks, false);
  assert.equal(lab.disableSkillShellExecution, true);
  assert.equal(lab.autoContinueAtUsageLimit, false);
});

test('every Bash deny rule has a PowerShell twin of the same shape', () => {
  const { deny } = lab.permissions;
  const bash = deny.filter((rule) => rule.startsWith('Bash('));
  assert.ok(bash.length >= 4);
  for (const rule of bash) {
    assert.ok(deny.includes(rule.replace(/^Bash\(/, 'PowerShell(')), rule);
  }
});

test('the guard hook covers every guarded tool, blocks on failure and has a timeout', () => {
  const pre = lab.hooks.PreToolUse;
  const matchers = pre.map((group) => group.matcher).join('|');
  for (const tool of ['Bash', 'PowerShell', 'Monitor', 'Edit', 'Write', 'NotebookEdit', 'Agent', 'WebFetch', 'WebSearch', 'SubagentHandback', 'Read', 'Grep', 'Glob', '^mcp__']) {
    assert.ok(matchers.split('|').includes(tool), tool);
  }
  for (const group of pre) {
    assert.equal(group.hooks.length, 1);
    const [hook] = group.hooks;
    assert.deepEqual([hook.type, hook.command, hook.timeout, hook.onFailure], ['command', 'node', 20, 'block']);
    assert.deepEqual(hook.args, ['${CLAUDE_PROJECT_DIR}/.lab/hooks/guard.mjs']);
  }
});

test('every hook script the settings name exists in the kit, or is on the short list still to come', () => {
  // Hooks not built yet. This list only shrinks: a script that exists may not stay on it.
  const pending = ['session-start.mjs', 'prompt.mjs', 'handback.mjs', 'subagent-stop.mjs', 'stop.mjs', 'config-change.mjs'];
  const named = new Set();
  for (const groups of Object.values(lab.hooks)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        assert.equal(hook.command, 'node', 'hooks use the exec form: a command and its args');
        const m = /^\$\{CLAUDE_PROJECT_DIR\}\/\.lab\/hooks\/([a-z-]+\.mjs)$/.exec(hook.args[0]);
        assert.ok(m, hook.args[0]);
        named.add(m[1]);
      }
    }
  }
  for (const name of named) {
    const exists = existsSync(new URL(`../files/.lab/hooks/${name}`, import.meta.url));
    assert.equal(exists, !pending.includes(name), `${name}: built ${exists}, listed as pending ${pending.includes(name)}`);
  }
  for (const name of pending) assert.ok(named.has(name), `${name} is pending but no setting names it`);
});

test('mergeSettings into an empty file gives the kit settings', () => {
  assert.deepEqual(mergeSettings({}, lab), lab);
});

test('mergeSettings keeps the project\'s own settings and adds the kit\'s', () => {
  const ownHook = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['scripts/my-hook.mjs'] }] };
  const existing = {
    model: 'opus',
    permissions: { allow: ['Bash(npm test)'], deny: ['Bash(rm -rf /*)', 'Bash(gh pr merge *)'], defaultMode: 'acceptEdits' },
    env: { MY_FLAG: '1', CLAUDE_CODE_DISABLE_CRON: '0' },
    hooks: { PreToolUse: [ownHook], Notification: [ownHook] },
    disableAllHooks: true,
    includeGitInstructions: true,
  };
  const merged = mergeSettings(existing, lab);
  assert.equal(merged.model, 'opus');
  assert.deepEqual(merged.permissions.allow, ['Bash(npm test)']);
  assert.equal(merged.permissions.defaultMode, 'acceptEdits');
  // Every kit deny rule is there once; the project's own come first.
  assert.equal(merged.permissions.deny[0], 'Bash(rm -rf /*)');
  for (const rule of lab.permissions.deny) {
    assert.equal(merged.permissions.deny.filter((r) => r === rule).length, 1, rule);
  }
  // The kit's values win where a wrong value would switch the lab off.
  assert.equal(merged.disableAllHooks, false);
  assert.equal(merged.includeGitInstructions, false);
  assert.deepEqual(merged.env, { MY_FLAG: '1', ...lab.env });
  // The project's hooks stay, and the kit's are added after them.
  assert.deepEqual(merged.hooks.Notification, [ownHook]);
  assert.deepEqual(merged.hooks.PreToolUse, [ownHook, ...lab.hooks.PreToolUse]);
  assert.deepEqual(merged.hooks.Stop, lab.hooks.Stop);
  // The input is not changed.
  assert.equal(existing.disableAllHooks, true);
  assert.deepEqual(existing.hooks.PreToolUse, [ownHook]);
});

test('mergeSettings is idempotent, and an update replaces the old kit hooks', () => {
  const once = mergeSettings({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['x.mjs'] }] }] } }, lab);
  assert.deepEqual(mergeSettings(once, lab), once);

  const oldGuard = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.lab/hooks/guard.mjs'], timeout: 5 }] };
  const oldShellForm = { matcher: 'Edit', hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR"/.lab/hooks/old-guard.mjs' }] };
  const updated = mergeSettings({ hooks: { PreToolUse: [oldGuard, oldShellForm], OldEvent: [oldGuard] } }, lab);
  assert.deepEqual(updated.hooks.PreToolUse, lab.hooks.PreToolUse);
  assert.equal('OldEvent' in updated.hooks, false);
  assert.throws(() => mergeSettings([], lab));
  assert.throws(() => mergeSettings({}, null));
});

test('mergeClaudeMd adds the block, replaces it on update and keeps the rest', () => {
  const kit = block.trim();
  assert.equal(mergeClaudeMd('', block), `${kit}\n`);
  assert.equal(mergeClaudeMd(undefined, block), `${kit}\n`);
  const own = '# My app\n\nUse pnpm.\n';
  const merged = mergeClaudeMd(own, block);
  assert.equal(merged, `# My app\n\nUse pnpm.\n\n${kit}\n`);
  assert.equal(mergeClaudeMd(merged, block), merged, 'idempotent');
  const old = `# My app\n\n<!-- lab-kit -->\n## Lab\n- old rule\n<!-- /lab-kit -->\n\n## After\nKept.\n`;
  assert.equal(mergeClaudeMd(old, block), `# My app\n\n${kit}\n\n## After\nKept.\n`);
  assert.equal(mergeClaudeMd(own.replace(/\n/g, '\r\n'), block), merged, 'CRLF files merge to the same text');
  assert.throws(() => mergeClaudeMd('text\n<!-- lab-kit -->\nno end', block), /half a lab-kit block/);
  assert.throws(() => mergeClaudeMd('text\n<!-- /lab-kit -->', block), /half a lab-kit block/);
  assert.throws(() => mergeClaudeMd('', '## Lab\nno markers'), /markers/);
});

test('mergeLines adds a marked section to .gitignore and .gitattributes', () => {
  const section = '# lab-kit: begin\n.lab/work/\n.lab/tmp/\nlab-repro/\nlab-reviews/\n# lab-kit: end';
  assert.equal(mergeLines('', ignore), `${section}\n`);
  const own = 'node_modules/\ndist/\n';
  const merged = mergeLines(own, ignore);
  assert.equal(merged, `node_modules/\ndist/\n\n${section}\n`);
  assert.equal(mergeLines(merged, ignore), merged, 'idempotent');
  const old = 'node_modules/\n\n# lab-kit: begin\n.lab/work/\n# lab-kit: end\n\n*.log\n';
  assert.equal(mergeLines(old, ignore), `node_modules/\n\n${section}\n\n*.log\n`);
  assert.equal(
    mergeLines('* text=auto\n', attributes),
    '* text=auto\n\n# lab-kit: begin\n.lab/** text eol=lf\n.claude/** text eol=lf\n# lab-kit: end\n',
  );
  assert.throws(() => mergeLines('# lab-kit: begin\n.lab/work/\n', ignore), /half a lab-kit section/);
});
