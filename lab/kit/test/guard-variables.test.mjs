// Commands held in a variable: what a line gives to its variables, and what the guard says to
// a command that one of them stands for.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { fakeResolver } from './helpers.mjs';

const rules = JSON.parse(readFileSync(new URL('../files/.lab/rules.json', import.meta.url), 'utf8'));
const judge = (command, tool = 'Bash') => {
  const context = { lane: 'quick', repoAt: () => ({ branch: 'lab/x' }), resolvePath: fakeResolver(), approvals: {} };
  return decide({ tool, input: { command } }, context, rules);
};
// verdicts: {allow: [...], G1: [...]}, the lines by what the guard says to them.
const check = (verdicts, tool) => {
  for (const [verdict, lines] of Object.entries(verdicts)) {
    for (const line of lines) {
      const { decision, rule, reason } = judge(line, tool);
      assert.equal(rule ?? decision, verdict, `${line}: ${reason ?? 'allowed'}`);
    }
  }
};

test('bash: a command in a variable is judged as if it were typed', () => {
  check({
    allow: [
      'CMD="npm run lint"; $CMD',
      'G=git; $G status',
      'G="git -C /x"; $G commit -m "fix; git push origin main"',
      'G=git; "${G}" push origin lab/x',
      '${G:-/usr/bin/git} status',
      'for t in git gh wrangler claude node; do $t --version; done',
      'TOOLS="git gh wrangler"; for t in $TOOLS; do $t --version; done',
      'GH=gh; $GH pr view 3',
      'W="npx wrangler deploy --dry-run"; $W',
      'CMD="npm run lint"; echo "npm run deploy"; $CMD',
    ],
    G1: [
      'G=git; $G push origin main',
      'exe="/usr/bin/git push origin main"; $exe',
      'for c in "git add -A" "git push origin main"; do $c; done',
      'CMD="git push origin main"; eval "$CMD || exit 1"',
    ],
    G5: [
      'CMD="npm run deploy"; $CMD',
      'CMD="npm run deploy"; timeout 5 $CMD',
      'CMD="npm run deploy"; CI=1 $CMD',
      'CMD="npm run deploy"; nohup $CMD &',
      'CMD="npm run deploy"; echo x | xargs $CMD',
      'CMD="npm run deploy"; bash -c "$CMD"',
      'CMD="npm run deploy"; echo "$CMD" | bash',
      'CMD="npm run"; eval "$CMD deploy"',
      'CMD="npm run deploy" bash -c \'$CMD\'',
      'export CMD="npm run deploy" && $CMD',
      'if true; then CMD="npm run deploy"; fi; $CMD',
      'case $1 in web) CMD="npm run deploy";; *) CMD="npm test";; esac; $CMD',
      'run() { local cmd="npm run deploy"; $cmd; }; run',
      'for t in wrangler; do $t rollback; done',
      '${CMD:-npm run deploy}',
      'CMD="npm run ${TASK:-deploy}"; $CMD',
      // One variable leads to the next.
      'A=npm; B="$A run deploy"; $B',
      'N=npm; A="run deploy"; $N $A',
      'CMD=npx; CMD+=" wrangler deploy"; $CMD',
      // Which of the two it adds to is not known.
      'if [ "$1" = web ]; then CMD="npm run"; else CMD=echo; fi; CMD+=" deploy"; $CMD',
    ],
    G7: ['X="rm -rf .lab"; $X', 'E=rm; "$E" -rf .lab'],
  });
});

test('bash: lists, loops and arguments', () => {
  check({
    allow: [
      'cmd=(npx vitest run); [ -n "$F" ] && cmd+=(-t "$F"); "${cmd[@]}"',
      'cmd=(git push -u origin lab/x); "${cmd[@]}"',
      'cmd=(git push origin lab/x); "${cmd[0]}" "${cmd[@]:1}"',
      'cmd=(npm run deploy); $cmd --version', // the first item alone
      'files=(a.ts b.ts); for f in "${files[@]}"; do cat $f; done',
      'set -- a b c; for x in "$@"; do echo $x; done',
      'run() { echo "+ $*"; "$@"; }; run npm test; run git status',
      "while read -r cmd; do echo \"== $cmd\"; $cmd; done <<'E'\nnpm run lint\nnpm test\nE",
      "git ls-files 'tests/*.sh' | while read -r t; do \"$t\" || exit 1; done",
      "for t in $(git ls-files 'tests/*.sh'); do $t; done",
    ],
    G1: ['cmd=(git push origin main); "${cmd[@]}"', 'cmd=(git push origin main); "${cmd[0]}" "${cmd[@]:1}"', 'set -- git push origin main; "$@"', 'set -- git push origin main; $1 $2 $3 $4', 'while read -r c; do $c; done <<< "git push origin main"'],
    G5: [
      'cmd=(npm run deploy); "${cmd[@]}"',
      'declare -a cmd=(npm run deploy); "${cmd[@]}"',
      'cmd=(npx wrangler deploy); [ -n "$DRY" ] && cmd+=(--dry-run); "${cmd[@]}"',
      'if [ "$1" = web ]; then cmd=(npm run); else cmd=(echo); fi; cmd+=(deploy); "${cmd[@]}"',
      'cmds=("npm run lint" "npm run deploy"); for c in "${cmds[@]}"; do $c; done',
      'cmds=(\n  "npm run lint"\n  "npm run deploy"\n)\nfor c in "${cmds[@]}"; do eval "$c"; done',
      'cmds=("npm run lint" "npm run deploy"); ${cmds[1]}',
      "while IFS= read -r cmd; do eval \"$cmd\"; done <<'E'\nnpm run lint\nnpm run deploy\nE",
      "printf 'npm run lint\\nnpm run deploy\\n' | while read -r c; do $c; done",
    ],
    G7: ['F=(rm -rf); "${F[@]}" .lab'],
  });
});

test('bash: a function that runs its words, and one that only prints them', () => {
  const run = 'run() { echo "+ $*"; "$@"; }';
  check({
    allow: [
      `${run}; run npm test; run npm run build`,
      `${run}; for c in lint test; do run npm run $c; done`,
      `${run}; run git commit -m "git push origin main is refused"`,
      'run() { eval "$1"; }; run "npm test && git push origin lab/x"',
      'log() { echo "$1"; }; log "git push origin main is refused"',
      `log() { echo "$1"; }; ${run}; log "git push origin main"; run npm test`,
      `${run}; run`,
      `${run}; run "$1"`,
    ],
    G1: [
      `${run}; for c in "npm test" "git push origin main"; do run $c; done`,
      `${run}; c="git push origin main"; run $c`,
      'run() { echo "+ $1"; $1; }; run "git push origin main"',
      'function run { eval "$*"; }; run "git push origin main"',
      'function run() { bash -c "$1"; }; run "git push origin main"',
      'run()\n{\n  if ! "$@"; then exit 1; fi\n}\nrun git push origin main',
      'retry() { for i in 1 2; do timeout 60 "$@" && return 0; done; }; c="git push origin main"; retry $c',
    ],
    G5: ['cmds=("npm test" "npm run deploy"); run() { eval "$1"; }; for c in "${cmds[@]}"; do run "$c"; done'], // eslint-disable-line no-template-curly-in-string
  });
});

test('PowerShell: a command in a variable is judged as if it were typed', () => {
  check(
    {
      allow: [
        '$g = "git"; & $g status',
        '$tool = "vitest"; & $tool run; git status',
        '$exe = "C:\\Program Files\\nodejs\\node.exe"; & $exe --version',
        "foreach ($t in 'git', 'gh', 'wrangler') { & $t --version }",
        "$files = @('a.ts', 'b.ts'); foreach ($f in $files) { Get-Content $f }",
        "$cmd = 'git', 'push', 'origin', 'lab/x'; & $cmd[0] $cmd[1..3]",
        '$list = "a", "b"; $list -join " "',
        '$x = "npm"; iex "$x test"',
        'if ($push) { "push" }',
      ],
      G1: ['$g = "git"; & $g push origin main', '$g = "git"; iex "$g push origin main"', '$g = "git"; pwsh -Command "$g push origin main"', "$cmd = 'git', 'push', 'origin', 'main'; & $cmd[0] $cmd[1..3]", "$Exe = 'git'; Start-Process $Exe -ArgumentList 'push origin main'"],
      G4: ['$gh = "$env:ProgramFiles\\GitHub CLI\\gh.exe"; & $gh pr close 5'],
      G5: [
        '$c = "npm run deploy"; & $c',
        '[string]$c = "npm run deploy"; & $c',
        '$script:c = "npm run deploy"; & $script:c',
        '${C} = "npm run deploy"; & ${c}',
        '${env:C} = "npm run deploy"; & $env:c',
        '${c} = @("npm", "run", "deploy"); & $c[0] $c[1..2]',
        "$exe = 'npm'; & $exe run deploy",
        "$exe = 'npm'; $a = 'run', 'deploy'; & $exe $a",
        "$exe = 'npm'; $a = @('run', 'deploy'); & $exe @a",
        "$cmd = 'npm run deploy'; Invoke-Expression $cmd",
        "$cmd = 'npm run deploy'; cmd /c $cmd",
      ],
      GC3: ['iex "$x push origin main"'],
      G6: ["foreach ($c in 'npm', 'claude') { & $c -p hi }", "foreach ($c in @('npm', 'claude')) { & $c -p hi }", "$list = @('npm', 'claude'); foreach ($c in $list) { & $c -p hi }", "$list = 'npm', 'claude'; foreach ($c in $list) { & $c -p hi }"],
    },
    'PowerShell',
  );
});

test('a value that the line does not tell is judged by what is known of it', () => {
  check({
    allow: ['NODE=$(which node); $NODE scripts/x.mjs; git status', 'NODE="$(command -v node)"; "$NODE" scripts/x.mjs && git status', '$EDITOR notes.txt; git status'],
    // In bash `g` is another name than `G`.
    GC3: ['g=node; $G push origin main', 'G=$(which git); $G push origin main', 'N=$(which npm); CMD="$N run deploy"; $CMD', "A='$A'; $A push", 'A="$A deploy"; $A', 'timeout 5 $CMD deploy'],
  });
});

test('lines that lead back to themselves, or to too many commands, end', () => {
  for (const line of ['A=\'eval "$A"\'; eval "$A"', 'A=\'bash -c "$A"\'; $A']) assert.throws(() => judge(line), /without end/, line);
  const wide = `A="${'$B '.repeat(300)}"; B="${'$C '.repeat(300)}"; C="${'$D '.repeat(300)}"; D="${'$A '.repeat(300)}"; $A`;
  const loops = `${['a', 'b', 'c', 'd'].map((name) => `${name}=(${'x '.repeat(200)})`).join('; ')}; for p in "\${a[@]}"; do $p \${b[1]} \${c[n]} \${d[n]}; done`;
  const added = `x=a; ${'x+=" b c"; '.repeat(3000)} $x`;
  const branches = `case x${' in a'.repeat(20000)} (ls)`;
  const start = performance.now();
  for (const line of [wide, loops, added, branches]) assert.equal(judge(line).decision, 'allow');
  assert.ok(performance.now() - start < 3000);
});
