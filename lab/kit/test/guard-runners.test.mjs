// Commands inside commands: runners such as npx and timeout, command lines given as text,
// and commands or code on a program's input.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { fakeResolver } from './helpers.mjs';

const rules = JSON.parse(readFileSync(new URL('../files/.lab/rules.json', import.meta.url), 'utf8'));
const contextWith = (extra) => ({ lane: 'quick', repoAt: () => ({ branch: 'lab/x' }), resolvePath: fakeResolver(), approvals: {}, ...extra });
const run = (command, { tool = 'Bash', ...extra } = {}) => decide({ tool, input: { command } }, contextWith(extra), rules);
const deniedBy = (rule, commands, options) => {
  for (const command of [commands].flat()) {
    const result = run(command, options);
    assert.equal(result.decision, 'deny', `expected a denial: ${command}`);
    assert.equal(result.rule, rule, `${command}: ${result.reason}`);
  }
};
const allowed = (commands, options) => {
  for (const command of [commands].flat()) {
    const result = run(command, options);
    assert.equal(result.decision, 'allow', `${command}: ${result.rule} ${result.reason}`);
  }
};
const PS = { tool: 'PowerShell' };

test('the command that a runner starts is judged as if it stood alone', () => {
  deniedBy('G1', [
    'cross-env A=1 git push origin main',
    'npx cross-env A=1 git push origin main',
    'npx --yes cross-env@7 A=1 git push origin main',
    'npx -p cross-env cross-env A=1 git push origin main',
    'npm exec -- cross-env A=1 git push origin main',
    'npm --prefix app exec cross-env A=1 git push origin main',
    'npm x cross-env A=1 git push origin main',
    'npm explore pkg -- git push origin main',
    'pnpm --filter app exec cross-env A=1 git push origin main',
    'pnpm dlx cross-env A=1 git push origin main',
    'yarn cross-env A=1 git push origin main',
    'bunx cross-env A=1 git push origin main',
    'npx env-cmd -f .env git push origin main',
    'npx dotenv -e .env -- git push origin main',
    'npx @dotenvx/dotenvx run -f .env -- git push origin main',
    'timeout -k 5 60 git push origin main',
    'nice -n 5 git push origin main',
    'env -u FOO A=1 git push origin main',
    'sudo -u me git push origin main',
    'npx some-new-runner --flag git push origin main',
  ]);
  deniedBy('G1', ['npx cross-env A=1 git push origin main', '& npx cross-env A=1 git push origin main'], PS);
  deniedBy('G2', 'npx cross-env HUSKY=0 git push --force origin lab/x');
  deniedBy('G4', 'npx cross-env GH_TOKEN=x gh pr merge 3');
  deniedBy('G5', ['npx cross-env CI=1 wrangler deploy', 'timeout 60 npx --yes wrangler@4 deploy']);
  deniedBy('G6', ['npx cross-env A=1 claude -p hi', 'npx --yes @anthropic-ai/claude-code@latest -p hi']);
  deniedBy('GC1', ['npx cross-env GIT_CONFIG_COUNT=1 git push origin lab/x', 'timeout 5 env GIT_DIR=/x ls']);
  deniedBy('GC3', ['npx cross-env A=1 bash -c "git push origin main"', 'T=wrangler; npx $T deploy']);
  allowed([
    'npx cross-env A=1 git push origin lab/x',
    'npx cross-env NODE_ENV=test vitest run',
    'npx cross-env CI=1 wrangler deploy --dry-run',
    'npm exec wrangler -- --version',
    'npx -y node@22 --version',
    'npx --version',
    'npx tsx scripts/build.ts',
    'timeout 120 npm run lab -- check',
    'nice -n 5 npm test',
    'npm install -D wrangler',
    'npm install git',
    'npm view git',
  ]);
  // `command -v` only looks a program up, and what `env $(...)` adds are variables.
  allowed(['command -v claude', 'command -v wrangler', 'env $(cat .env | xargs) npx wrangler dev', 'env A=1 $(cat .env | xargs) npm run dev']);
  deniedBy('G5', 'env $(cat .env | xargs) npx wrangler deploy');
  deniedBy('GC3', ['env $(which git) push origin main', 'env $G push origin main']);
  deniedBy('G7', 'command -v claude > .lab/x');
  // The repository that GIT_DIR names is the one that is judged.
  const repoAt = ({ gitDir }) => ({ branch: gitDir === '../other/.git' ? 'main' : 'lab/x' });
  deniedBy('G3', 'npx cross-env GIT_DIR=../other/.git git commit -m x', { repoAt });
  allowed('npx cross-env A=1 git commit -m x', { repoAt });
});

test('npm keeps the options before `--` for itself, so that rehearsal is a real deploy', () => {
  deniedBy('G5', ['npm exec wrangler deploy --dry-run', 'npm x wrangler --dry-run deploy']);
  // These npm answers itself.
  allowed(['npm exec wrangler --version', 'npm x wrangler --version', 'npm exec wrangler deploy --help', 'npm --version']);
  allowed(['npm exec -- wrangler deploy --dry-run', 'npm exec wrangler -- deploy --dry-run', 'npx wrangler deploy --dry-run']);
});

test('the value of an option is not the command', () => {
  deniedBy('G5', [
    'npm exec -p wrangler deploy',
    'npm x -p wrangler deploy',
    'npx -p wrangler wrangler deploy',
    'npm --loglevel error exec wrangler deploy',
    'pnpm dlx --package wrangler wrangler deploy',
    'npm --loglevel error run deploy',
    'npm run --loglevel silent deploy',
    'npm run --loglevel silent lab -- deploy',
    'npm --cache /tmp/c run deploy',
    'npm --yes true run deploy',
    'npm -w api run deploy',
    'npm run deploy -w api',
    'npm urn deploy',
    'pnpm -F api deploy',
    'pnpm --filter api run deploy',
    'yarn workspace api deploy',
    'yarn workspace api wrangler deploy',
    'yarn workspaces foreach -A run deploy',
  ]);
  deniedBy('G7', [
    'npm --loglevel error exec rimraf .lab',
    'pnpm dlx --package shx shx rm -rf .lab',
    'yarn workspace api exec rm -rf .lab',
    // dotenv's -c may name an environment, or stand alone.
    'npx dotenv -c development -- rm -rf .lab',
    'npx dotenv -c -- rm -rf .lab',
    'npx dotenv -c -e .env.test rm .lab/rules.json',
    'nice -n -5 rm -rf .lab',
  ]);
  allowed([
    'npm run build --loglevel silent',
    'npm run test -- deploy',
    'npm -w api run build',
    'yarn workspace api build',
    'npm install --save-dev git-cliff',
  ]);
});

test('G5: a task runner that is told to run a deploy', () => {
  deniedBy('G5', [
    'npx run-s build deploy',
    'npx npm-run-all --parallel build deploy:prod',
    'npx run-s "lab -- deploy"',
    'npx concurrently "npm:build" "npm:deploy"',
    'npx turbo run deploy',
    'turbo run build web#deploy',
    'npx nx deploy app',
    'npx nx run app:deploy',
    'npx nx run-many --target=deploy',
    'npx lerna run deploy',
    'make -C app deploy',
    "tmux new -d -s x 'npm run deploy'",
  ]);
  allowed([
    'npx turbo run build --filter deploy-page',
    'npx run-s build test',
    'npx run-p "dev:*"',
    'npx concurrently "npm:dev:*" "npm:api"',
    'npx nx run-many -t build',
    'make -f deploy.mk check',
    'node scripts/bench.mjs --run deploy',
    'node scripts/bench.mjs --run=deploy',
  ]);
});

test('a command line given as text is read like one that was typed', () => {
  deniedBy('G1', [
    'npx -c "git push origin main"',
    'npx --call="cd app && git push origin main"',
    'npx -p cross-env -c "git push origin main"',
    'npm exec -c "git push origin main"',
    'npm x --call "git push origin main"',
    'pnpm exec -c "git push origin main"',
    'yarn exec "git push origin main"',
    'env -S "git push origin main"',
    'env -u FOO -S "A=1 git" push origin main',
    'env --split-string="git push" origin main',
    'flock /tmp/l -c "git push origin main"',
    'npx cross-env-shell A=1 "git push origin main"',
    'npx concurrently "npm test" "git push origin main"',
    'npx nodemon --exec "git push origin main"',
    'npx start-server-and-test "npm start" 3000 "git push origin main"',
    'npx chokidar "src/**" -c "git push origin main"',
    'npx onchange "src/**" -- git push origin main',
    'watch -n 5 "git push origin main"',
    'script -c "git push origin main" log.txt',
    'su -c "git push origin main" me',
    'parallel "git push origin {}" ::: main',
    'trap "git push origin main" EXIT',
  ]);
  deniedBy('G5', 'npx concurrently "wrangler deploy" "npm run dev"');
  deniedBy('G6', 'npx -c claude');
  // The words behind the text belong to the same command.
  deniedBy('G2', 'env -S "git push" --force origin lab/x');
  allowed(['env -S "git push" origin lab/x', 'env git log -S "git push origin main"']);
  allowed([
    'npx concurrently "wrangler dev" "npm run dev"',
    'npx concurrently "npm:dev" "npm:test"',
    'npx -c "git push origin lab/x"',
    'npx concurrently -n "api,web" "npm run dev -w api" "npm run dev -w web"',
    'some-tool --title "don\'t git push yet"',
    'trap \'rm -rf "$tmp"\' EXIT',
    'export MSG="git push is refused"',
  ]);
  allowed(['$msg = "git push is refused"', 'throw "git push failed"'], PS);
});

test('a shell runs the command line it is given, as text or as words', () => {
  deniedBy('G5', [
    'bash -c "npm run deploy"',
    'timeout 600 bash -lc "cd app && npm run deploy:auth"',
    'sh -c "npm run lab -- deploy"',
    'cmd /c "npm run deploy"',
    'cmd //c npm run deploy',
    'eval npm run deploy',
  ]);
  deniedBy('G5', ['pwsh -NoProfile -Command npm run deploy', 'iex "npm run deploy"'], PS);
  deniedBy('G6', 'bash -c "npx -y @anthropic-ai/claude-code -p hi"');
  deniedBy('G7', [
    'cmd /c rd /s /q .lab',
    'cmd //c rd //s //q .lab',
    'wsl rm -rf .lab',
    'wsl -d Ubuntu -- rm -rf .lab',
    'eval rm -rf .lab',
    'powershell -NoProfile -Command Remove-Item -Recurse .lab',
  ]);
  allowed([
    'bash -c "npm run build && npm test"',
    'cmd //c rd //s //q node_modules',
    'cmd /c start http://localhost:5173',
    'wsl --shutdown',
    'eval "$(ssh-agent -s)"',
    'bash scripts/x.sh -c config.json',
  ]);
});

test('commands after an assignment, in a `case` branch and in a function', () => {
  deniedBy('G7', ['$null = Remove-Item -Recurse .lab', '$null = New-Item -ItemType Directory .lab/x', '$out = timeout 5 rm -rf .lab'], PS);
  deniedBy('G1', '$out += git push origin main', PS);
  allowed(['$x = 5', '$x = $y', '$null = New-Item -ItemType Directory dist'], PS);
  deniedBy('G1', ['case $x in a) git push origin main;; esac', 'case $x in a) ls;; b) git push origin main;; esac', 'f(){ git push origin main; }; f']);
  deniedBy('G7', ['case $x in a|b) rm -rf .lab;; esac', 'case $(uname) in\n  Linux)\n    ls ;;\n  *) rm -rf .lab ;;\nesac', 'case $(uname) in (a|b) rm -rf .lab;; esac', 'coproc rm -rf .lab', 'coproc JOB { rm -rf .lab; }', 'f(){ rm -rf .lab; }; f']);
  allowed(['case $1 in git) echo hi;; claude) echo ho;; esac', 'case $1 in (a) git status;; esac', 'case $x in', 'coproc JOB { git status; }']);
});

test('words that are searched for, printed, listed or tested are not commands', () => {
  allowed([
    'grep -rn git src',
    'rg claude docs',
    'timeout 5 grep -rn wrangler .',
    'timeout 5 grep -rn install .lab/',
    'git ls-files | xargs grep -n git',
    'echo git push origin main',
    'ls src/claude src/git',
    'mkdir -p src/git src/claude',
    'rm -rf src/git other',
    'which claude',
    'curl -L https://github.com/git/git -o x',
    'find . -name git -type d',
    'npx vitest run -t claude',
    'npx vitest run src/claude git --reporter=dot',
    'npx vitest run -t "git push is refused"',
    'npx playwright test --grep "claude"',
    'npx eslint src/git src/claude --fix',
    'node_modules/.bin/eslint src/git --fix',
    'npx prettier --check src/git src/node',
    'npx tsc -p src/git --noEmit',
    'npx madge src/git --circular',
    // A folder of the project's own that is called after a program.
    'npx tsx src/claude/client.ts',
    'node src/git/log.mjs --all',
    'python3 tools/wrangler/x.py',
    'bash scripts/claude/run.sh',
    'awk \'$1 == "push" { print $2 }\' log.txt',
  ]);
  allowed(['Select-String -Pattern git -Path src/*.ts', 'Get-Command claude -ErrorAction Ignore'], PS);
  // A program is still found by the folder that programs live in.
  deniedBy('G5', 'some-runner node_modules/.bin/wrangler deploy');
  deniedBy('G1', 'some-runner /usr/bin/git push origin main');
  deniedBy('G5', ['node node_modules/wrangler/wrangler-dist/cli.js deploy', 'node node_modules/wrangler/bin/wrangler.js deploy']);
});

test('find: the commands it runs, and what it deletes', () => {
  deniedBy('G1', 'find . -maxdepth 0 -exec npx cross-env A=1 git push origin main \\;');
  deniedBy('G7', [
    'find .lab -delete',
    'find -L .github -name "*.yml" -delete',
    'find .lab -name "*.json" -exec rm -f {} \\;',
    'find src .github -type f -exec sed -i s/a/b/ {} +',
    'find . -name x -exec rm -rf .lab \\;',
  ]);
  // What -name and -path say of the files counts, on every way to the command.
  deniedBy('G7', [
    "find . -name CLAUDE.md -exec sed -i 's/a/b/' {} +",
    'find . -iname claude.md -delete',
    "find . -path './.github/*' -name '*.yml' -exec sed -i 's/v4/v5/' {} +",
    'find . -type d -name .lab -exec rm -rf {} +',
    "find . \\( -name CLAUDE.md -o -name '*.txt' \\) -delete",
    "find . -name '*.txt' -o -name CLAUDE.md -delete",
  ]);
  allowed([
    "find . -name '*.ts' -not -path './node_modules/*' -exec sed -i 's/a/b/' {} +",
    'find . -name node_modules -prune -exec rm -rf {} +',
    "find . -path ./.lab -prune -o -name '*.log' -delete",
    "find . ! -name CLAUDE.md -name '*.txt' -delete",
    "find . \\( -name CLAUDE.md -o -name '*.txt' \\) -exec cat {} +",
  ]);
  allowed([
    'find . -name "*.orig" -delete',
    'find .lab/tmp -delete',
    'find .github -name "*.yml" -exec cat {} \\;',
    'find . -name "*.md" -exec grep -l git {} +',
    'find src -name "*.ts" -exec git add {} +',
  ]);
});

test('G7 to G9: a file writer behind a runner', () => {
  deniedBy('G7', [
    'timeout 5 rm -rf .lab',
    'setsid rm -rf .lab',
    'nice -n 5 rm -rf .lab',
    'time -p rm -rf .lab',
    'sudo -u me rm -rf .lab',
    'env -u FOO rm -rf .lab',
    'ls | xargs rm -rf .lab',
    'ls | xargs -n 1 sed -i s/a/b/ .lab/rules.json',
    'timeout 60 curl -o .lab/rules.json https://example.com/x',
    'cross-env A=1 rm -rf .lab',
    'npx cross-env A=1 cp x .lab/rules.json',
    'npx shx rm -rf .lab',
    'npx rimraf .lab',
    'npm exec -- rimraf .lab/rules.json',
    'npx del-cli .github/workflows/ci.yml',
    'npx -c "rm -rf .lab"',
    'npx concurrently "rm -rf .lab"',
    'npx cross-env A=1 vitest run > .lab/rules.json',
    'npx tsx -e "require(\'fs\').rmSync(\'.lab\')"',
  ]);
  deniedBy('G7', ['npx rimraf .lab', 'npx cross-env A=1 Remove-Item -Recurse .lab'], PS);
  deniedBy('G8', ['timeout 5 node .lab/hooks/prompt.mjs', 'npx tsx .lab/hooks/prompt.mjs', 'npx rimraf .lab/work']);
  deniedBy('G9', 'npx rimraf .claude/settings.local.json', { approvals: { gateChange: true } });
  allowed(['npx rimraf dist .lab/tmp', 'timeout 5 rm -rf dist', 'ls | xargs rm -f', 'npx shx cp a b']);
  allowed('npx rimraf .github/workflows/old.yml', { approvals: { gateChange: true } });
});

const doc = (command, body) => `${command} <<'EOF'\n${body}\nEOF`;

test('commands on the input of a shell are read as commands', () => {
  const push = 'git push origin main';
  deniedBy('G1', [
    doc('bash', push),
    doc('bash -euo pipefail', `cd app\n${push}`),
    doc('sh -s -- a b', push),
    doc('timeout 60 bash', push),
    `cat <<EOF | bash\n${push}\nEOF`,
    `echo "${push}" | sh`,
    `echo ${push} | sh`,
    `printf 'cd app\\n${push}\\n' | bash -s`,
    `npx cross-env A=1 bash <<'EOF'\n${push}\nEOF`,
  ]);
  deniedBy('G1', [`'${push}' | iex`, `"${push}" | Invoke-Expression`, `@'\n${push}\n'@ | bash`, `Write-Output "${push}" | pwsh -NoProfile -Command -`], PS);
  deniedBy('G7', doc('bash', 'rm -rf .lab'));
  deniedBy('G5', doc('bash', 'npx wrangler deploy'));
  allowed([
    doc('bash', 'git status\ncat .lab/project.json\ngit push origin lab/x'),
    // Not on a shell's input: a script reads it, or it goes into a file.
    doc('bash scripts/note.sh', push),
    `cat > notes.md <<'EOF'\n${push}\nEOF\nbash scripts/x.sh`,
    `cat > notes.md <<'EOF'\n${push}\nEOF\nbash <<'EOF'\nls\nEOF`,
    doc('git commit -F -', `Never ${push}\n${push}`),
    `echo "${push}"; bash scripts/x.sh`,
  ]);
});

test('code on the input of an interpreter: starting a program, and writing a protected file', () => {
  deniedBy('G1', [
    doc('python3 -', "import subprocess\nsubprocess.run(['git', 'push', 'origin', 'main'])"),
    doc('python3', "import os\nos.system('git push origin main')"),
    doc('node', "require('child_process').execSync('git push origin main')"),
    `cat <<'EOF' | node\nrequire('child_process').execSync('git push')\nEOF`,
  ]);
  deniedBy('G4', doc('node --input-type=module -', "import { execFileSync } from 'node:child_process';\nexecFileSync('gh', ['pr', 'merge', '3']);"));
  deniedBy('G5', doc('node', "require('node:child_process').execSync('npx wrangler deploy')"));
  deniedBy('G7', [
    doc('python3 -', "p = '.github/workflows/ci.yml'\ns = open(p).read()\nopen(p, 'w').write(s)"),
    doc('python3', "from pathlib import Path\nPath('.lab/rules.json').write_text('{}')"),
    doc('node', "require('fs').writeFileSync('CLAUDE.md', 'x')"),
    // eslint-disable-next-line no-template-curly-in-string
    doc('node -', "const fs = require('fs');\nfs.rmSync(`${root}/.lab/rules.json`)"),
    doc('npx tsx', "import { rmSync } from 'node:fs';\nrmSync('.lab', { recursive: true })"),
  ]);
  deniedBy('G7', `@'\nopen('.github/workflows/ci.yml', 'w').write('')\n'@ | python -`, PS);
  deniedBy('G8', doc('node', "await import('./.lab/hooks/prompt.mjs')"));
  deniedBy('G9', doc('python3', "open('.claude/settings.local.json', 'w').write('{}')"), { approvals: { gateChange: true } });
  allowed([
    // Reading a kit file, and text that only talks about one or about git.
    doc('python3 -', "import json\nprint(json.load(open('.lab/project.json'))['commands'])"),
    doc('python3', "import sys\nsys.stdout.write(open('.github/workflows/ci.yml').read())"),
    doc('python3 -', "p = 'docs/notes.md'\ns = open(p).read()\ns = s.replace('x', 'see `.github/workflows/ci.yml`, or run git push origin main')\nopen(p, 'w').write(s)"),
    doc('node', "const fs = require('fs');\nfs.writeFileSync('docs/a.md', 'use git log')"),
    // The input of a script is its data.
    doc('node scripts/import.mjs', "require('child_process').execSync('git push origin main')"),
    doc('python3 tools/x.py', "open('.lab/rules.json', 'w')"),
  ]);
  allowed(doc('python3 -', "open('.github/workflows/ci.yml', 'w').write('')"), { approvals: { gateChange: true } });
});

test('a very long script is judged long before the hook gives up', () => {
  // The hook has 20 seconds, and refuses the command when they are over.
  const lines = "print('a', 'b', open('c').read())\n".repeat(20_000);
  const start = performance.now();
  allowed(`python3 - <<'EOF'\n${lines}EOF`);
  assert.ok(performance.now() - start < 5000);
});
