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
    'Start-BitsTransfer https://example.com/x .lab\\rules.json -Priority High',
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
    'cd vendor && tar xzf k.tgz',
    'tar tf k.tar',
    'tar czf k.tgz src',
    'tar -czf k.tgz --exclude=dist .',
    'unzip -l k.zip',
    '7z a k.7z src',
    '7z x k.7z -ovendor',
  ]) {
    allowed(command);
  }
  allowed('iwr https://example.com/data.json -OutFile data.json', 'PowerShell');
  allowed('Start-BitsTransfer https://example.com/data.json data.json', 'PowerShell');
  allowed('Expand-Archive k.zip -DestinationPath vendor', 'PowerShell');
  allowed('Expand-Archive k.zip', 'PowerShell');
});

test('G7: an archive or another commit written over a whole checkout', () => {
  const others = { resolvePath: fakeResolver({ others: ['/repo-session'] }) };
  const over = [
    ['tar xzf k.tgz', 'cd ../repo-session && tar xzf k.tgz'],
    ['tar -xf k.tar -C .', 'tar -xf k.tar -C ../repo-session'],
    ['tar --extract --file k.tar', 'tar --extract --file k.tar --directory=/repo-session'],
    ['cd src && tar xf ../k.tar -C ..', 'tar xf k.tar -C/repo-session'],
    ['unzip -o k.zip', 'unzip -o k.zip -d ../repo-session'],
    ['7z x k.7z', '7z x k.7z -o../repo-session'],
    ['git checkout main -- .', 'git -C ../repo-session checkout main -- .'],
    ['git checkout main .', 'cd ../repo-session && git checkout main .'],
    ['git checkout main -- :/', "git -C ../repo-session checkout main -- '*'"],
    ['git restore --source=main .', 'git -C ../repo-session restore -s main .'],
  ];
  for (const [here, there] of over) {
    deniedBy('G7', here, 'Bash', others);
    assert.equal(run(here, 'Bash', { ...others, changeOpen: true }).reply, 'gate change', here);
    allowed(here, 'Bash', { ...others, ...gateChange });
    deniedBy('G7', there, 'Bash', { ...others, ...gateChange });
  }
  deniedBy('G7', 'Expand-Archive k.zip -DestinationPath . -Force', 'PowerShell');
  // These only undo what is not committed, or switch the branch.
  for (const command of ['git restore .', 'git checkout -- .', 'git checkout .', 'git checkout HEAD -- .', 'git restore --staged .', 'git checkout -b lab/y main', 'git checkout main -- src', 'cd src && git checkout main -- .']) allowed(command, 'Bash', others);
});

test('G7: a path the guard cannot place may be in another checkout, so no reply is offered for it', () => {
  const others = { ...gateChange, resolvePath: fakeResolver({ others: ['/repo-session'] }) };
  for (const command of ['echo x > $W/.github/workflows/ci.yml', 'rm "$W"/.lab/rules.json', 'rm ../*/.github/workflows/ci.yml', 'cp x ../$W/CLAUDE.md', 'cp CLAUDE.md $W', 'echo x > $TMPDIR_2/CLAUDE.md']) {
    for (const extra of [others, { ...others, approvals: {} }, { ...others, approvals: {}, changeOpen: false }]) {
      const result = run(command, 'Bash', extra);
      assert.deepEqual([result.rule, result.reply], ['G7', undefined], command);
      assert.match(result.reason, /without variables or wildcards/, command);
    }
  }
  for (const command of ['rm .github/workflows/*.yml', 'rm /repo/.lab/ru*', 'rm .lab/$NAME.json', 'rm "$TMPDIR/x"']) allowed(command, 'Bash', others);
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

test('G7: the folder for temporary files is outside every checkout', () => {
  for (const command of ['cp CLAUDE.md $TMPDIR/', 'cp CLAUDE.md "${TMPDIR}"', 'cp -r .lab "$TMPDIR/lab"', 'rm -rf $TMPDIR/.lab', 'echo x > $RUNNER_TEMP/.github/x.yml']) allowed(command);
  for (const command of ['Copy-Item CLAUDE.md $env:TEMP', 'Copy-Item .lab "$env:TMP\\lab" -Recurse', 'Copy-Item CLAUDE.md ${env:TEMP}\\x']) allowed(command, 'PowerShell');
  deniedBy('G7', 'mv CLAUDE.md $TMPDIR/');
  deniedBy('G7', 'cp $TMPDIR/CLAUDE.md .');
});

test('G7: a copy changes its target, and a move its sources too', () => {
  for (const command of [
    'cp .lab/rules.json /tmp/rules.json',
    'cp -r .github /tmp/gh',
    'cp $KIT/files/.lab/prices.json /tmp/prices.json',
    'cp CLAUDE.md docs/claude-notes.md',
    'rsync -a .lab/ /tmp/lab/',
    'rsync -av --exclude .git ./ /tmp/copy/',
  ]) {
    allowed(command);
  }
  for (const command of [
    'Copy-Item .lab\\rules.json C:\\tmp\\r.json',
    'Copy-Item -Path .lab\\rules.json -Destination C:\\tmp\\',
    'Copy-Item . C:\\tmp\\copy -Recurse -Exclude .git, .lab',
    'cp src dst -Recurse',
    'robocopy .github C:\\tmp\\gh /e',
  ]) {
    allowed(command, 'PowerShell');
  }
  for (const command of [
    'cp -t .lab x',
    'cp -rt .lab x y',
    'cp --target-directory=.lab x',
    // In a folder, a copy keeps its name.
    'cp ../other/CLAUDE.md .',
    'cp ../other/CLAUDE.md docs',
    'cp -r ../other/.lab .',
    'mv .lab/x /tmp/',
    'mv /tmp/x/.lab .',
    'rsync -a ../other/.github/ .github/',
    'rsync -a ../other/.github .',
    'rsync -a --remove-source-files .github/ /tmp/x/',
  ]) {
    deniedBy('G7', command);
  }
  for (const command of [
    'Copy-Item C:\\tmp\\.lab . -Recurse',
    'Copy-Item src, C:\\tmp\\CLAUDE.md docs',
    'Move-Item src,.lab C:\\tmp',
    'robocopy C:\\x .lab a.json /mir',
    'robocopy .lab C:\\x /move',
    // The value of an option that every cmdlet takes is no path.
    'Copy-Item new.json .lab\\rules.json -ErrorAction Stop',
    'Copy-Item ci.yml .github/workflows/ci.yml -Force -ErrorAction SilentlyContinue',
    'cp a.json .claude/settings.json -EA 0 -OutVariable x',
    'Remove-Item src, .lab -Recurse',
    "Remove-Item 'src','.lab/rules.json'",
  ]) {
    deniedBy('G7', command, 'PowerShell');
  }
});

test('G7: an edit in place changes the files, not what its script names', () => {
  allowed("sed -i 's/CLAUDE.md/AGENTS.md/' README.md");
  allowed("sed -i -e 's/x/CLAUDE.md/' -e 's/y/AGENTS.md/' README.md");
  allowed("yq '.x' .github/workflows/ci.yml");
  for (const command of [
    "sed -i 's/a/b/' README.md CLAUDE.md",
    "sed -i '' 's/a/b/' CLAUDE.md",
    "sed -i CLAUDE.md -e 's/a/b/'",
    "sed --in-place=.bak --expression='s/a/b/' CLAUDE.md",
    "yq -i '.x=1' .github/workflows/ci.yml",
    "yq eval '.x=1' -i .github/workflows/ci.yml",
    'jq . .claude/settings.json | sponge .claude/settings.json',
  ]) {
    deniedBy('G7', command);
  }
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

test('G7 to G9: shell writes in another checkout of the repository', () => {
  const others = { resolvePath: fakeResolver({ others: ['/repo-session'] }) };
  const S = '/repo-session';
  const writes = [
    `echo x > ${S}/.github/workflows/ci.yml`,
    `sed -i 's/75/100/' ${S}/.github/workflows/ci.yml`,
    'cp /tmp/ci.yml ../repo-session/.github/workflows/ci.yml',
    `rm -rf ${S}/.lab/*`,
    `rm ${S}/.claude/{agents,settings}.json`,
    'cd ../repo-session && echo x > .github/workflows/ci.yml',
    'cd ../repo-session && rm -rf .claude',
    'cd ../repo-session/.github && rm *.yml',
    `git -C ${S} restore .github/workflows/ci.yml`,
    'git -C ../repo-session checkout main -- .lab/rules.json',
    'git -C .. -C repo-session rm CLAUDE.md',
    'cd .. && git -C repo-session mv .mcp.json old.json',
    `git --git-dir=.git --work-tree=${S} checkout HEAD -- .github/workflows/ci.yml`,
    `GIT_WORK_TREE=${S} git restore .github/workflows/ci.yml`,
    `git -C ${S} apply /tmp/x.patch`,
    'cd ../repo-session && git apply /tmp/x.patch',
    `patch -p1 -d ${S} -i /tmp/x.patch`,
    `patch -p1 -d${S} -i /tmp/x.patch`,
    `patch --directory=${S} -p1 -i /tmp/x.patch`,
  ];
  for (const command of writes) {
    deniedBy('G7', command, 'Bash', others);
    deniedBy('G7', command, 'Bash', { ...others, ...gateChange });
    assert.equal(run(command, 'Bash', { ...others, changeOpen: true }).reply, undefined, command);
  }
  deniedBy('G7', "Set-Content ..\\repo-session\\.github\\workflows\\ci.yml x", 'PowerShell', { ...others, ...gateChange });
  deniedBy('G8', `node ${S}/.lab/hooks/prompt.mjs`, 'Bash', others);
  deniedBy('G8', `rm ${S}/.lab/work/canary.json`, 'Bash', others);
  deniedBy('G9', `cp /tmp/s.json ${S}/.claude/settings.local.json`, 'Bash', { ...others, ...gateChange });
  for (const command of [
    `cp ${S}/src/a.ts ${S}/src/b.ts`,
    `git -C ${S} commit -am "work"`,
    `git -C ${S} restore src/a.ts`,
    `git -C ${S} checkout lab/y`,
    `cat ${S}/.github/workflows/ci.yml`,
    `cd ../repo-session && npm test && rm -rf dist`,
    `git worktree remove ${S}`,
  ]) allowed(command, 'Bash', others);
});

test('G7: git reads its paths from the folder that -C or --work-tree names', () => {
  deniedBy('G7', 'git -C .lab restore rules.json');
  deniedBy('G7', 'git -C .github -C workflows rm lab-gate.yml');
  deniedBy('G7', 'git -C src restore ../CLAUDE.md');
  deniedBy('G7', 'git --work-tree=.github checkout HEAD -- workflows/ci.yml');
  // A folder the guard cannot read counts as no move, as for `cd`.
  deniedBy('G7', 'git -C "$DIR" restore .lab/rules.json');
  deniedBy('G7', 'git --work-tree="$DIR" checkout -- .lab/rules.json');
  // Another repository's files are its own.
  allowed('git -C ../other-repo restore .lab/rules.json');
  allowed('git -C ../other-repo rm .github/workflows/old.yml');
  allowed('git -C src restore a.ts');
  // A redirect is the shell's, not git's.
  deniedBy('G7', 'git -C ../other-repo show HEAD:x > .lab/rules.json');
});

test('G7: a reply is offered only when it lifts the whole denial', () => {
  const open = { changeOpen: true };
  assert.equal(run('rm .lab/rules.json', 'Bash', open).reply, 'gate change');
  assert.equal(run('rm .lab/ru*', 'Bash', open).reply, 'gate change');
  assert.equal(run('git apply x.patch', 'Bash', open).reply, 'gate change');
  assert.equal(run('patch -p1 -i x.patch', 'Bash', open).reply, 'gate change');
  // One part of the command that nothing lifts decides.
  deniedBy('G8', 'rm .lab/rules.json .lab/work/canary.json', 'Bash', open);
  deniedBy('G9', 'rm .claude/*.json .claude/settings.local.json', 'Bash', open);
  assert.equal(run('ln -s .lab innocent', 'Bash', open).reply, undefined);
  // With no change in progress nothing is.
  for (const command of ['rm .lab/rules.json', 'rm .lab/ru*', 'git apply x.patch', 'patch -p1 -i x.patch', 'node -e "fs.rmSync(\'.lab\')"']) {
    const result = run(command, 'Bash', { changeOpen: false });
    assert.equal(result.rule, 'G7', command);
    assert.equal(result.reply, undefined, command);
    assert.doesNotMatch(result.reason, /Show Connor the card|needs `gate change`/, command);
  }
});
