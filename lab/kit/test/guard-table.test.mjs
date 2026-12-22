// One command for each small part of the guard that no other test holds. They come from
// changing its lines one at a time: each of these changes had the guard say something else
// to one of 10,000 commands, and no test noticed.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { fakeResolver } from './helpers.mjs';

const rules = JSON.parse(readFileSync(new URL('../files/.lab/rules.json', import.meta.url), 'utf8'));
const judge = (command, tool) => {
  const context = { lane: 'quick', repoAt: () => ({ branch: 'lab/x' }), resolvePath: fakeResolver(), approvals: {} };
  return decide({ tool, input: { command } }, context, rules);
};
// verdicts: {allow: [...], G1: [...]}, the lines by what the guard says to them. `typed`
// makes the command of a line.
const check = (verdicts, { tool = 'Bash', typed = (line) => line } = {}) => {
  for (const [verdict, lines] of Object.entries(verdicts)) {
    for (const line of lines) {
      const { decision, rule, reason } = judge(typed(line), tool);
      assert.equal(rule ?? decision, verdict, `${line}: ${reason ?? 'allowed'}`);
    }
  }
};
const script = (program) => ({ typed: (text) => `${program} <<'EOF'\n${text}\nEOF` });

test('bash', () => {
  check({
    allow: [
      'env -S',
      'tldr git push',
      // Quotes as bash reads them; cmd has no single ones.
      `bash -c "echo 'build && npm run deploy'"`,
      '[[ -n "$(git status --porcelain)" ]] && echo dirty',
      'case x in (a) (npm test);; esac; git status',
      'set -e; for d in packages/*/; do (cd "$d" && npm test); done; git push origin lab/x',
      `npx tsx -e "import { log } from './src/git'; console.log(log())"`,
      // PowerShell's own calls count in PowerShell only.
      `cat > x.ps1 <<'EOF'\n[IO.File]::WriteAllText("CLAUDE.md", "x")\nEOF`,
    ],
    G1: [
      'for ((;;)) { git push origin main; }',
      'cat <<EOF\n`git push origin main`\nEOF',
      "bash /dev/stdin <<'EOF'\ngit push origin main\nEOF",
      'echo "git push origin main" | xargs -0 bash -c',
      'hyperfine "git push origin main"',
    ],
    G5: ['npm rum deploy', 'npm --workspace=app run deploy', 'npx --call="wrangler deploy"', 'node --env-file .env --run deploy', `CMD="npm run deploy"; pwsh -c '& $env:CMD'`],
    G6: ['node node_modules/@anthropic-ai/claude-code/cli.js -p hi'],
    G7: [
      'rm CLAUDE.md*',
      'rmdir CLAUDE.md',
      'unlink CLAUDE.md',
      'chown x CLAUDE.md',
      'install a CLAUDE.md',
      'cp a{.txt,} CLAUDE.md',
      'find CLAUDE.md -delete',
      "yq --inplace '.a=1' CLAUDE.md",
      'rsync -a a CLAUDE.md --log-file foo.log',
      'rsync -a a .lab/rules.json --exclude node_modules',
    ],
    GC1: ['typeset -x GIT_WORK_TREE=/x', `GIT_CONFIG_PARAMETERS="'core.hooksPath=/x'" git commit -m x`],
    GC2: ['case x in x) git yolo;; esac'],
    GC3: ['mystery bash -c "git push origin main"', `perl -e 'exec "git"'`, 'npm test; $1 push origin main'],
  });
});

test('PowerShell', () => {
  check(
    {
      allow: ['[Environment]::SetEnvironmentVariable("FOO", "bar", "User")'],
      G1: ['<# c #> git push origin main', 'git status & git push origin main', `py -3 -c "import os; os.system('git push origin main')"`],
      G7: [
        'ri CLAUDE.md',
        'erase CLAUDE.md',
        'clc CLAUDE.md',
        'mi a CLAUDE.md',
        'cpi a CLAUDE.md',
        'rni CLAUDE.md x',
        'Export-Csv CLAUDE.md',
        '$x | Export-Clixml CLAUDE.md',
        'Set-ItemProperty CLAUDE.md -Name IsReadOnly -Value $false',
        'Copy-Item a .lab/rules.json -Filter *.json',
        'Copy-Item a .lab/rules.json -Exclude *.md -Recurse',
        'Copy-Item a .lab/rules.json -ErrorVariable e',
        'xcopy C:\\x .github /e',
      ],
      GC1: ['setx GIT_DIR x', 'si env:GIT_DIR x', 'Set-Content Env:GIT_DIR x', 'New-Item Env:GIT_DIR -Value x', 'cmd /c "set GIT_DIR=x && npm test"'],
      GC3: ['powershell -ec AAAA'],
    },
    { tool: 'PowerShell' },
  );
});

test('scripts for python', () => {
  check(
    {
      allow: [
        "from pathlib import Path\nfor f in Path('.lab/lib').glob('*.mjs'):\n    out = Path('/tmp/lib') / f.name\n    out.parent.mkdir(parents=True, exist_ok=True)\n    out.write_text(f.read_text())",
        "import glob, os\nfor f in glob.glob('.github/workflows/*.yml'):\n    o = os.path.join('/tmp', os.path.basename(f))\n    open(o, 'w').write(open(f).read())",
        "import glob\nfor f in glob.glob('src/**/*.ts', recursive=True):\n    s = open(f).read()\n    if 'CLAUDE.md' in s:\n        open(f, 'w').write(s.replace('CLAUDE.md', 'AGENTS.md'))",
        "import os\nfor r, d, f in os.walk('.'):\n    d[:] = [x for x in d if x not in ('.git', '.lab', '.claude', '.github')]\n    for n in f:\n        if n.endswith('.ts'): open(os.path.join(r, n), 'w').write('x')",
        "import os\nd = os.getcwd()\nwhile not os.path.exists(os.path.join(d, 'package.json')):\n    d = os.path.dirname(d)\nopen(os.path.join(d, 'dist', 'x.json'), 'w').write('{\"tool\":\"claude\"}')",
        "import pandas as pd\ndf = pd.read_csv('x.csv')\ndf = df.rename(columns={'git': 'vcs'})\ndf = df.replace('deploy', 'release')\ndf.to_csv('y.csv')",
        "import subprocess\nfor sha in subprocess.check_output(['git', 'rev-list', '--merges', '-5', 'HEAD'], text=True).split():\n    print(subprocess.check_output(['git', 'show', '--stat', sha], text=True)[:200])",
      ],
      G1: [
        "import os\ncmds = {'a': 'git push origin main'}\nos.system(cmds.get('a'))",
        "import os\nos.popen('git push origin main').read()",
        "import subprocess\nsubprocess.run(args=['git', 'push', 'origin', 'main'])",
        "import subprocess\n[subprocess.run(c, shell=True) for c in ('git push origin main',)]",
        "import shlex, subprocess\nsubprocess.run(shlex.split('git push origin main'))",
        "from subprocess import (\n    run,\n    PIPE,\n)\nrun(['git', 'push', 'origin', 'main'], stdout=PIPE)",
        "import importlib\nimportlib.import_module('subprocess').run(['git', 'push', 'origin', 'main'])",
      ],
      G5: ["import subprocess, shutil\nsubprocess.run([shutil.which('npx'), 'wrangler', 'deploy'])"],
      G7: [
        "import os\nopen(os.sep.join(['.', 'CLAUDE.md']), 'w').write('x')",
        "import shutil as sh\nsh.copy('a', 'CLAUDE.md')",
        "from pathlib import Path\nPath('.claude/hooks').mkdir(parents=True, exist_ok=True)",
        "import os\nfor r, d, fs in os.walk('.'):\n    for n in fs:\n        if n == 'CLAUDE.md':\n            open(os.path.join(r, n), 'w').write('x')",
      ],
      // Seen, but not as a command that could be read.
      GC3: [
        "import os\nos.execvp('git', ['git', 'push', 'origin', 'main'])",
        "import os\nos.execlp('git', 'git', 'push', 'origin', 'main')",
        "import os\nos.spawnlp(os.P_WAIT, 'git', 'git', 'push', 'origin', 'main')",
        "import pty\ngetattr(pty, 'spawn')(['git', 'push', 'origin', 'main'])",
        "import functools, subprocess\nsh = functools.partial(subprocess.run, shell=True)\nsh('git push origin main')",
        "import subprocess\nclass G:\n    def __init__(self):\n        self.cmd = 'git push origin main'\n    def go(self):\n        subprocess.run(self.cmd, shell=True)\nG().go()",
      ],
    },
    script('python3 -'),
  );
});

test('scripts for node', () => {
  check(
    {
      allow: [
        "const fs = require('fs');\nfs.mkdirSync(process.env.TMP + '/.claude', { recursive: true });",
        "const fs = require('fs');\nconst truncate = (s, n) => (s.length > n ? s.slice(0, n) + '...' : s);\nconsole.log(truncate(fs.readFileSync('CLAUDE.md', 'utf8'), 500));",
        "const { execSync } = require('child_process');\nconst out = execSync(process.argv[2] ?? 'git status').toString();\nconsole.log(out);",
        "const cp = require('child_process');\nconst api = { git(...a) { return cp.execFileSync('git', a, { encoding: 'utf8' }); } };\nconsole.log(api.git('log', '--merges'));",
      ],
      G1: [
        "spawnSync(process.platform === 'win32' ? 'git.exe' : 'git', ['push', 'origin', 'main'])",
        "const [c, ...a] = ['git', 'push', 'origin', 'main'];\nspawnSync(c, a)",
        "execFileSync('git', 'push origin main'.split(' '))",
        "execSync(['git', 'push', 'origin', 'main'].join(' '))",
        "const cmds = ['git push origin main'];\ncmds.map(c => c.trim()).forEach(c => execSync(c))",
        "const cmds = ['push origin main'];\ncmds.map(c => 'git ' + c).forEach(c => execSync(c))",
        "const r = /[\"']/; execSync('git push origin main')",
        "(async () => { (await import('node:child_process')).execSync('git push origin main') })()",
        "import { $ } from 'bun';\nawait $`git push origin main`",
        'await Bun.$`git push origin main`',
        "import { execa } from 'execa';\nawait execa`git push origin main`",
      ],
      G7: ["fs['writeFileSync']('CLAUDE.md', 'x')", "const p = require('fs').promises;\np.rm('CLAUDE.md')"],
      GC1: ["execSync('git config core.hooksPath /dev/null')"],
      GC3: ["const g = process.env.G;\nrequire('child_process').execSync(g + ' push origin main')", "const p = process.getBuiltinModule('child_process');\np.execSync('git push origin main')"],
    },
    script('node -'),
  );
});
