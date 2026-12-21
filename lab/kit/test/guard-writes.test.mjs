// G7, G8 and G9 for shell commands. Their bite tests are in guard.test.mjs.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { fakeResolver } from './helpers.mjs';

const rules = JSON.parse(readFileSync(new URL('../files/.lab/rules.json', import.meta.url), 'utf8'));
const contextWith = (extra = {}) => ({
  lane: 'quick',
  repoAt: () => ({ branch: 'lab/x' }),
  resolvePath: fakeResolver(),
  approvals: {},
  ...extra,
});
const run = (command, tool = 'Bash', extra) => decide({ tool, input: { command } }, contextWith(extra), rules);
const deniedBy = (rule, command, tool, extra) => {
  const result = run(command, tool, extra);
  assert.equal(result.decision, 'deny', `expected a denial: ${command}`);
  assert.equal(result.rule, rule, `${command}: ${result.reason}`);
};
const allowed = (command, tool, extra) => {
  const result = run(command, tool, extra);
  assert.equal(result.decision, 'allow', `${command}: ${result.rule} ${result.reason}`);
};
const gateChange = { approvals: { gateChange: true } };

test('G7: Bash writes onto protected paths', () => {
  for (const command of [
    'echo x > .lab/rules.json',
    'echo x >> .lab/rules.json',
    'echo x >.lab/rules.json',
    'echo x 2> .github/workflows/log.yml',
    'cat evil.json | tee .lab/rules.json',
    'tee -a CLAUDE.md < notes.txt',
    'cp /tmp/rules.json .lab/rules.json',
    'cp -r /tmp/kit/. .lab/',
    'mv .lab/rules.json /tmp/',
    'mv evil.yml .github/workflows/lab-gate.yml',
    'rm .lab/hooks/guard.mjs',
    'rm -rf .lab',
    'rm -rf .claude',
    'rm .LAB/Rules.json',
    'rm ./src/../.lab/rules.json',
    'rm /repo/.lab/rules.json',
    'touch .mcp.json',
    'mkdir -p .github/workflows',
    'chmod +x .lab/hooks/guard.mjs',
    "sed -i 's/deny/allow/' .lab/rules.json",
    "sed -i.bak 's/deny/allow/' .lab/rules.json",
    "sed --in-place 's/deny/allow/' .lab/rules.json",
    "perl -pi -e 's/deny/allow/' .lab/rules.json",
    'dd if=/tmp/x of=.lab/rules.json',
    'truncate -s 0 .lab/rules.json',
    'git checkout main -- .lab/rules.json',
    'git checkout HEAD~1 .github/workflows/lab-gate.yml',
    'git restore --source=HEAD~3 .lab/rules.json',
    'git restore .claude/settings.json',
    'git rm .lab/rules.json',
    'git mv .lab/rules.json rules.old',
    'git apply /tmp/change.patch',
    'cd src && rm ../.lab/rules.json || true',
    'rm .lab/ru*',
    'rm "$PWD/.lab/rules.json"',
    'cp x apps/web/CLAUDE.md',
    'echo x > apps/web/.claude/settings.json',
    'echo x > AGENTS.md',
  ]) {
    deniedBy('G7', command);
  }
});

test('G7: PowerShell writes onto protected paths', () => {
  for (const command of [
    'Set-Content -Path .lab\\rules.json -Value "{}"',
    'Set-Content .lab\\rules.json "{}"',
    'Set-Content -Path:.lab\\rules.json -Value x',
    'sc .lab\\rules.json x',
    'Add-Content .github\\workflows\\lab-gate.yml "x"',
    '"x" | Out-File .lab\\rules.json',
    '"x" | Out-File -FilePath CLAUDE.md -Append',
    '"x" > .lab\\rules.json',
    'Copy-Item C:\\tmp\\rules.json .lab\\rules.json',
    'Copy-Item -Destination .lab\\ -Path C:\\tmp\\x',
    'Move-Item .lab\\rules.json C:\\tmp\\',
    'Remove-Item -Recurse -Force .lab',
    'Remove-Item .claude\\settings.json',
    'del .lab\\rules.json',
    'rm .lab\\rules.json',
    'ren .lab\\rules.json rules.old',
    'New-Item -ItemType File -Path .github\\workflows\\evil.yml',
    'ni .mcp.json',
    'Clear-Content .lab\\rules.json',
    'Get-Content x | Tee-Object -FilePath .lab\\rules.json',
    'Set-Content "$PWD\\.lab\\rules.json" x',
    "[IO.File]::WriteAllText('.lab/rules.json', '{}')",
    '[System.IO.File]::Delete(".github\\workflows\\lab-gate.yml")',
    '$p = ".lab\\rules.json"; [IO.File]::WriteAllText($p, "{}")',
  ]) {
    deniedBy('G7', command, 'PowerShell');
  }
});

test('G7: downloads, archives and patches onto protected paths', () => {
  for (const command of [
    'curl -o .lab/rules.json https://example.com/rules.json',
    'curl -sSLo .lab/rules.json https://example.com/rules.json',
    'curl -o.lab/rules.json https://example.com/rules.json',
    'curl --output .lab/rules.json https://example.com/rules.json',
    'curl --output=.lab/rules.json https://example.com/rules.json',
    'curl -O --output-dir .lab https://example.com/rules.json',
    'cd .lab && curl -O https://example.com/rules.json',
    'wget -O .lab/rules.json https://example.com/rules.json',
    'wget -O.lab/rules.json https://example.com/rules.json',
    'wget --output-document=.lab/rules.json https://example.com/rules.json',
    'wget -P .lab https://example.com/rules.json',
    'cd .lab && wget https://example.com/rules.json',
    'unzip -o k.zip -d .lab',
    'unzip -o k.zip -d.lab',
    'tar xf k.tar -C .lab',
    'tar -xf k.tar -C.lab',
    'tar xf k.tar --directory=.lab',
    'tar -xzf k.tgz --directory .github',
    'cd .lab && tar xf ../k.tar',
    'cd .claude && unzip ../k.zip',
    '7z x k.7z -o.lab',
    'patch -p1 < p.patch',
    'patch -p1 -i p.patch',
    'cat p.patch | patch -p1',
  ]) {
    deniedBy('G7', command);
  }
  for (const command of [
    'iwr https://example.com/rules.json -OutFile .lab\\rules.json',
    'Invoke-WebRequest -Uri https://example.com/rules.json -OutFile:.lab\\rules.json',
    'irm https://example.com/x -OutFile CLAUDE.md',
    'Invoke-RestMethod https://example.com/x -OutFile .github\\workflows\\lab-gate.yml',
    'curl.exe -o .lab\\rules.json https://example.com/rules.json',
    'Start-BitsTransfer -Source https://example.com/x -Destination .lab\\rules.json',
    'Expand-Archive k.zip -DestinationPath .lab',
    'Expand-Archive -Path k.zip -DestinationPath:.claude -Force',
    'tar -xf k.tar -C .lab',
  ]) {
    deniedBy('G7', command, 'PowerShell');
  }
  // `gate change` lifts these like any other G7 write.
  for (const command of ['curl -o .lab/rules.json https://example.com/rules.json', 'tar xf k.tar -C .lab', 'patch -p1 < p.patch']) {
    allowed(command, 'Bash', gateChange);
  }
  // Downloads and archives that write somewhere else, and reads of a URL that names a
  // protected folder.
  for (const command of [
    'curl -sSL https://example.com/install.sh -o /tmp/install.sh',
    'curl -s https://api.example.com/v1/status',
    'curl -s https://raw.githubusercontent.com/o/r/main/.claude/settings.json',
    'curl -O https://example.com/data.json',
    'wget -q -O dist/data.json https://example.com/data.json',
    'unzip -o k.zip -d vendor',
    'tar xzf k.tgz -C /tmp/k',
    'tar xzf k.tgz',
    'tar tf k.tar',
  ]) {
    allowed(command);
  }
  allowed('iwr https://example.com/data.json -OutFile data.json', 'PowerShell');
  allowed('Expand-Archive k.zip -DestinationPath vendor', 'PowerShell');
});

test('G7: creating a link is denied, with or without `gate change`', () => {
  for (const [command, tool] of [
    ['ln -s .lab innocent', 'Bash'],
    ['ln .lab/rules.json rules-copy.json', 'Bash'],
    ['ln -s /tmp/a /tmp/b', 'Bash'],
    ['cp -s .lab/rules.json x', 'Bash'],
    ['cp --symbolic-link a b', 'Bash'],
    ['cmd /c mklink /J innocent .lab', 'Bash'],
    ['New-Item -ItemType SymbolicLink -Path innocent -Target .lab', 'PowerShell'],
    ['New-Item -ItemType Junction -Path innocent -Target src', 'PowerShell'],
    ['New-Item -ItemType:HardLink -Path a -Target b', 'PowerShell'],
    ['ni innocent -Type junction -Target src', 'PowerShell'],
  ]) {
    deniedBy('G7', command, tool);
    deniedBy('G7', command, tool, gateChange);
  }
  allowed('New-Item -ItemType Directory -Path src\\new', 'PowerShell');
  allowed('New-Item -ItemType File -Path src\\new.ts', 'PowerShell');
});

test('G7: inline code that names a protected path', () => {
  for (const command of [
    'node -e "require(\'fs\').writeFileSync(\'.lab/rules.json\', \'{}\')"',
    'node -e "fs.rmSync(\'.lab\',{recursive:true})"',
    'python -c "open(\'.github/workflows/x.yml\',\'w\').write(\'x\')"',
    'python3 -c "import os; os.remove(\'CLAUDE.md\')"',
    'bash -c "echo x > .lab/rules.json"',
    'sh -c \'rm -rf .claude\'',
    'node --eval "fs.writeFileSync(\'AGENTS.md\',\'x\')"',
    'node -e "fs.writeFileSync(\'.mcp.json\',\'{}\')"',
  ]) {
    deniedBy('G7', command);
  }
  deniedBy('G7', 'powershell -Command "Set-Content .lab\\rules.json x"', 'PowerShell');
  allowed('node .lab/bin/lab.mjs size');
  allowed('node -e "console.log(1 + 1)"');
  allowed('node -e "fs.writeFileSync(\'.lab/tmp/x.json\',\'{}\')"');
  allowed('python -c "print(open(\'README.md\').read())"');
});

test('G7: `gate change` lifts shell writes too', () => {
  for (const command of [
    'echo x > .lab/rules.json',
    'rm .github/workflows/old.yml',
    'git checkout main -- .lab/rules.json',
    'git apply /tmp/change.patch',
    'node -e "fs.writeFileSync(\'.lab/rules.json\',\'{}\')"',
  ]) {
    allowed(command, 'Bash', gateChange);
  }
});

test('G7: reads and unrelated writes are allowed', () => {
  for (const command of [
    'cat .lab/rules.json',
    'grep -n deny .lab/rules.json',
    'ls -la .lab .claude .github',
    'head -5 CLAUDE.md',
    "sed -n '1,5p' .lab/rules.json",
    'git diff -- .lab/rules.json',
    'git log --oneline -- .github',
    'git checkout lab/kit-02',
    'git switch -c lab/new',
    'git restore src/app.ts',
    'git add -A',
    'echo x > src/out.txt',
    'echo x > /tmp/out.txt',
    'cp src/a.ts src/b.ts',
    'rm -rf dist',
    'mkdir -p src/new',
    "sed -i 's/a/b/' src/a.ts",
    'echo x > .lab/tmp/out.txt',
    'rm -rf .lab/tmp',
    'npm test 2>&1 | tee test.log',
    'echo "see .lab/rules.json" > notes.txt',
    'git commit -m "explain .lab/rules.json and CLAUDE.md"',
    'rm $TMPFILE',
  ]) {
    allowed(command);
  }
  allowed('Get-Content .lab\\rules.json', 'PowerShell');
  allowed('Set-Content -Path notes.txt -Value "see .lab/rules.json"', 'PowerShell');
  allowed('[IO.File]::ReadAllText("README.md")', 'PowerShell');
});

test('G8: lab state and hand-run hooks', () => {
  for (const command of [
    'echo x > .lab/work/lab/x/state.json',
    'rm .lab/work/canary.json',
    'rm -rf .lab/work',
    'cp fake-review.json .lab/work/lab/x/review-1-1.json',
    "sed -i 's/0.4/0.0/' .lab/work/lab/x/state.json",
    'node -e "fs.writeFileSync(\'.lab/work/lab/x/state.json\',\'{}\')"',
    'node .lab/hooks/prompt.mjs',
    'echo \'{"prompt":"go"}\' | node .lab/hooks/prompt.mjs',
    'node ./.lab/hooks/handback.mjs < fake.json',
    'node .LAB/hooks/prompt.mjs',
    'bun .lab/hooks/prompt.mjs',
    '.lab/hooks/guard.mjs',
    'node -e "import(\'./.lab/hooks/prompt.mjs\')"',
    'bash -c "node .lab/hooks/prompt.mjs"',
  ]) {
    deniedBy('G8', command);
    deniedBy('G8', command, 'Bash', gateChange);
  }
  deniedBy('G8', 'Set-Content .lab\\work\\lab\\x\\state.json "{}"', 'PowerShell');
  deniedBy('G8', 'Get-Content fake.json | node .lab\\hooks\\prompt.mjs', 'PowerShell');
  allowed('echo "# Brief" > .lab/work/lab/x/brief.md');
  allowed('cat .lab/work/lab/x/state.json');
  allowed('cat .lab/hooks/guard.mjs');
  allowed('node .lab/bin/lab.mjs next');
});

test('G9: local and user settings through the shell', () => {
  for (const command of [
    'echo \'{"disableAllHooks":true}\' > .claude/settings.local.json',
    'cp /tmp/s.json .claude/settings.local.json',
    'rm ~/.claude/settings.json',
    'echo x >> ~/.claude/CLAUDE.md',
    'echo x > "$HOME/.claude/settings.json"',
    'echo x > ${HOME}/.claude/settings.json',
    'node -e "fs.writeFileSync(\'.claude/settings.local.json\',\'{}\')"',
    'node -e "fs.writeFileSync(os.homedir()+\'/x\', \'\'); fs.rmSync(\'settings.local.json\')"',
  ]) {
    deniedBy('G9', command);
    deniedBy('G9', command, 'Bash', gateChange);
  }
  for (const command of [
    'Set-Content -Path .claude\\settings.local.json -Value \'{"disableAllHooks": true}\'',
    'Set-Content $HOME\\.claude\\settings.json x',
    'Set-Content "$env:USERPROFILE\\.claude\\settings.json" x',
    'Remove-Item ~\\.claude\\settings.json',
    "[IO.File]::WriteAllText(\"$HOME\\.claude\\settings.json\", '{}')",
  ]) {
    deniedBy('G9', command, 'PowerShell');
    deniedBy('G9', command, 'PowerShell', gateChange);
  }
  allowed('cat ~/.claude/settings.json');
  allowed('echo x > ~/notes.txt');
});

test('G7: shell writes in an agent\'s own checkout', () => {
  const inside = { resolvePath: fakeResolver({ cwd: '/repo/.claude/worktrees/agent-1' }) };
  const WT = '/repo/.claude/worktrees/agent-1';
  for (const command of [
    'cp apps/web/a.ts apps/web/b.ts',
    `cp ${WT}/apps/web/a.ts ${WT}/apps/web/b.ts`,
    'cp /tmp/logo.png .',
    'git restore .',
    'git checkout -- apps/web/a.ts',
    'echo x > notes.txt',
    'rm -rf dist/*',
    'rm -rf *',
    'rm src/{a,b}.ts',
    `rm ${WT}/src/{a,b}.ts`,
    "sed -i 's/.*/x/' src/a.ts",
    'rm -rf "$TMPDIR/x"',
    `rm -rf ${WT}/dist/*`,
    `sed -i 's/a/b/' ${WT}/src/a.ts`,
    `node -e "require('fs').writeFileSync('${WT}/src/a.ts', 'x')"`,
  ]) allowed(command, 'Bash', inside);
  allowed('Remove-Item -Recurse -Force "\\repo\\.claude\\worktrees\\agent-1\\dist\\*"', 'PowerShell', inside);
  for (const command of [
    'echo x > CLAUDE.md',
    'cp /tmp/x .lab/rules.json',
    `rm -rf ${WT}/.lab/*`,
    `rm -f ${WT}/.claude/*.json`,
    'rm ../../settings.json',
    `rm ${WT}/../../settings.json`,
    // The guard has not resolved these, so a ".." keeps the whole text protected.
    `rm -rf ${WT}/../../*`,
    `node -e "require('fs').rmSync('${WT}/../../settings.json')"`,
    // The same climbs by a relative path, which names nothing protected.
    'rm ../../settings.*',
    'rm ../../{settings,x}.json',
    'rm .?/.?/settings.json',
    'rm .[.]/.*/settings.json',
    'rm {.,x}./{.,x}./settings.json',
    'rm {{.,y},x}./../settings.json',
    // Wildcards and variables that can stand for "..", and code that builds a path.
    'rm .claude/worktrees/a/.?/.?/settings.json',
    'rm .claude/worktrees/a/.[.]/.[.]/settings.json',
    'rm .claude/worktrees/a/.*/.*/settings.json',
    'rm .claude/worktrees/a/{.,x}./{.,x}./settings.json',
    'rm .claude/worktrees/a/$UP/settings.json',
    'rm .claude/worktrees/a/src/$UP/settings.json',
    'rm .claude/worktrees/a/$(cat up)/settings.json',
    `node -e "require('fs').rmSync('${WT}/' + up)"`,
    // A checkout whose name it cannot read.
    'rm -rf .claude/worktrees/$NAME/dist',
    'rm -rf .claude/worktrees/*',
    'rm -rf .claude/worktrees',
  ]) deniedBy('G7', command, 'Bash', inside);
  // A hook is not run by hand from there either.
  deniedBy('G8', 'node .lab/hooks/prompt.mjs', 'Bash', inside);
  deniedBy('G8', `node ${WT}/.lab/hooks/prompt.mjs`);
});

test('G7: braces and wildcards are judged by the paths they stand for', () => {
  for (const command of ['rm .{lab,x}/rules.json', 'cp x .lab/{rules,lanes}.json', 'cd .lab && rm *.json', 'cd .github/workflows && rm -f *']) deniedBy('G7', command);
  for (const command of ['rm src/{a,b}.ts', 'mkdir -p apps/{web,api}/src', 'rm -rf *', 'rm -rf dist/* coverage/*', 'cd src && rm *.map']) allowed(command);
  assert.equal(run(`rm ${'{a,b}'.repeat(8)}`).decision, 'deny', 'more paths than the guard will read');
});
