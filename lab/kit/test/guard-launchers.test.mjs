// Command lines given to a shell of Windows, to PowerShell or to Start-Process, and names
// of programs that stand among the words of another command.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { fakeResolver } from './helpers.mjs';

const rules = JSON.parse(readFileSync(new URL('../files/.lab/rules.json', import.meta.url), 'utf8'));
// verdicts: {allow: [...], G1: [...]}, the lines by what the guard says to them.
const check = (verdicts, tool = 'Bash') => {
  for (const [verdict, lines] of Object.entries(verdicts)) {
    for (const line of lines) {
      const context = { lane: 'quick', repoAt: () => ({ branch: 'lab/x' }), resolvePath: fakeResolver(), approvals: {} };
      const { decision, rule, reason } = decide({ tool, input: { command: line } }, context, rules);
      assert.equal(rule ?? decision, verdict, `${line}: ${reason ?? 'allowed'}`);
    }
  }
};

test('cmd: a backslash is part of a path', () => {
  check(
    {
      G7: [
        'cmd /c del .lab\\rules.json',
        'cmd /c "del .lab\\rules.json"',
        'cmd /c rd /s /q .github\\workflows',
        'cmd /c copy /y x.yml .github\\workflows\\ci.yml',
        'cmd /c "echo x > .lab\\rules.json"',
        'cmd /c "cd .lab && del rules.json"',
        'cmd /c rd /s /q "apps\\my web\\..\\..\\.lab"',
      ],
      G5: ['cmd /c "npm test && npm run deploy"'],
      allow: ['cmd /c dir', 'cmd /c type .lab\\rules.json', 'cmd /c copy .lab\\rules.json C:\\tmp\\x.json', 'cmd /c "npm run build > build.log 2>&1"'],
    },
    'PowerShell',
  );
  check({ G7: ['cmd //c del .lab\\\\rules.json', 'cmd //c "del .lab\\rules.json"'], allow: ['cmd //c "del dist\\x.json"'] });
  // What a program hands to the system's own shell is a line for cmd on Windows.
  check({
    G7: [
      'npx -c "del .lab\\rules.json"',
      "npx concurrently 'del .github\\workflows\\ci.yml' 'npm test'",
      `node -e "require('child_process').execSync('del .lab\\\\\\\\rules.json')"`,
    ],
    allow: ["npx concurrently 'del dist\\x.js' 'npm test'", `node -e "require('child_process').execSync('git log --grep=\\\\\\\\d')"`],
  });
});

test('powershell takes a plain word for a command, pwsh for a file', () => {
  check({
    G5: ['powershell npm run deploy', 'powershell -NoProfile "npm run deploy"', 'powershell -ep Bypass -Command "npm run deploy"', 'pwsh -c npm run deploy'],
    G7: ['powershell "Remove-Item .lab -Recurse"'],
    allow: [
      'powershell scripts/x.ps1',
      'powershell -NoProfile -ExecutionPolicy Bypass -File ./scripts/x.ps1 git',
      'pwsh scripts/x.ps1 "npm run deploy"',
      'pwsh -WorkingDirectory app -File x.ps1 claude',
    ],
  });
});

test('Start-Process: the program and its list of arguments are one command', () => {
  check(
    {
      G5: [
        'Start-Process npm -ArgumentList "run deploy" -Wait',
        "Start-Process npm -ArgumentList 'run','deploy'",
        "Start-Process npm -ArgumentList 'run', 'deploy' -NoNewWindow",
        "Start-Process -FilePath npm -ArgumentList @('run', 'deploy')",
        "Start-Process -NoNewWindow npm 'run deploy'",
        "saps npm -Args 'run deploy'",
        "Start-Process cmd -ArgumentList '/c npm run deploy'",
        "Start-Process powershell -ArgumentList '-NoProfile','-Command','npm run deploy'",
        "Start-Process wrangler -ArgumentList 'deploy'",
      ],
      G7: ["Start-Process cmd -ArgumentList '/c del .lab\\rules.json'"],
      GC3: ["Start-Process git -ArgumentList 'push origin main'"],
      allow: [
        'Start-Process npm -ArgumentList "run dev"',
        'Start-Process http://localhost:5173',
        'Start-Process code .',
        "Start-Process npx -ArgumentList 'vite','preview' -WorkingDirectory apps\\web",
      ],
    },
    'PowerShell',
  );
  check({ G5: ['start "" npm run deploy', 'cmd //c start /wait npm run deploy'], allow: ['cmd //c start http://localhost:5173'] });
});

test('a name among the words of another command is a command only when it reads like one', () => {
  check({
    allow: [
      'pkill -f wrangler',
      'tar cf - dist | gzip > dist.tgz',
      'sudo apt-get install -y git gh',
      'brew install git gh jq',
      'man git push',
      'gitleaks git --log-opts="origin/main..HEAD"',
      'yarn add wrangler vite',
      'npx npm-check-updates -u wrangler vite',
      'npx some-cli add claude codex',
      'npx some-cli init --ai claude --here',
      'some-tool --with git --out x',
      'some-tool gh is great',
      'some-tool cf ./x',
      'constructor x',
      '__proto__ x',
    ],
    G1: ['some-tool git push origin main', 'some-tool -- git -C app push origin main'],
    G4: ['some-tool gh pr merge 3'],
    G5: ['some-tool wrangler --config x.jsonc deploy', 'some-tool npm run deploy', 'some-tool cf deploy'],
    G6: ['some-tool claude -p hi', 'some-tool claude "fix the bug"', 'some-tool claude --dangerously-skip-permissions'],
    GC1: ['some-tool git -c core.hooksPath=x status'],
  });
  check(
    {
      allow: [
        'Get-Process claude',
        'Get-Process | Where-Object Name -eq claude',
        'Stop-Process -Name claude',
        'findstr /s git src\\*.ts',
        'choco install nodejs git -y',
        'scoop install git gh',
      ],
    },
    'PowerShell',
  );
});

test('a package called git-something is no git command', () => {
  check({
    allow: ['npx git-cliff -o CHANGELOG.md', 'npx git-cz', 'npx git-open', 'npx git-pull-or-clone x y', 'git-lfs ls-files'],
    G1: ['git-push origin main', 'some-tool git-push origin main'],
    GC2: ['git cliff'],
  });
});

test('asking a program for its version or its help does nothing', () => {
  check({
    allow: [
      'claude --version',
      '/opt/bin/claude -v',
      'claude --help',
      'claude mcp --help',
      'git push --help',
      'git push -h',
      'git commit --help',
      'gh pr merge --help',
      'gh api --help',
      'npx wrangler deploy --help',
    ],
    G1: ['git push origin main --help', 'git push -h origin main'],
    G4: ['gh pr create --title --help', 'gh auth login -h github.com'],
    G5: ['npx wrangler deploy --config x --help'],
    G6: ['claude', 'claude --version -p hi'],
  });
});

test('PowerShell: what a variable or a hashtable holds is no command', () => {
  check(
    {
      allow: [
        '$bump = "patch"; npm version $bump --no-git-tag-version',
        '$x = "unzip"',
        '$f = ".lab/hooks/guard.mjs"; Get-Content $f',
        '$name = "claude"',
        '$body = @{ provider = "claude" } | ConvertTo-Json',
      ],
      G1: ['$out = git push origin main', '$out=git push origin main', '$body = @{ log = git push origin main }'],
    },
    'PowerShell',
  );
});
