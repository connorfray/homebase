// How the guard reads a command line: redirects, here-strings, arithmetic, arrays, tests,
// variables. Each line is judged as a session would type it, against the kit's own rules.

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
// verdicts: {allow: [...], G1: [...]}, the lines by what the guard says to them.
const check = (verdicts, tool = 'Bash') => {
  for (const [verdict, lines] of Object.entries(verdicts)) {
    for (const line of lines) {
      const { decision, rule, reason } = judge(line, tool);
      assert.equal(rule ?? decision, verdict, `${line}: ${reason ?? 'allowed'}`);
    }
  }
};

test('a redirect is no word of the command', () => {
  check({
    allow: [
      'git push -u origin lab/x 2>&1 | tail -3',
      'git push -u origin lab/x > /tmp/push.log 2>&1',
      'git push origin lab/x 2>/dev/null',
      'git push origin lab/x &>/dev/null',
      'git push origin lab/x >& /tmp/log',
      '2>&1 git push origin lab/x',
      'npx wrangler --version 2>&1',
      'git config core.hooksPath 2>/dev/null',
      'gh pr view 3 2>&1',
    ],
    G1: ['git push origin main 2>&1 | tail -3', '2>/dev/null git push origin main', '>/tmp/log git push origin main'],
    GC1: ['git config core.hooksPath x 2>/dev/null'],
  });
  check(
    {
      allow: ['git push origin lab/x 2>&1', 'git push origin lab/x 2>&1 | Out-Null', 'git push origin lab/x *>&1 | Out-Null', 'git push origin lab/x 2>$null', 'git push origin lab/x *> push.log'],
      G1: ['git push origin main 2>&1 | Out-Null'],
    },
    'PowerShell',
  );
});

test('G7: a redirect in any spelling writes its file', () => {
  check({
    G7: [
      'git status > .lab/rules.json',
      '> .lab/rules.json',
      '>.lab/rules.json echo x',
      'echo x >| .lab/rules.json',
      'echo x &> .lab/rules.json',
      'echo x &>> .lab/rules.json',
      'echo x >& .lab/rules.json',
      'echo x <> .lab/rules.json',
      'echo x 2>> .lab/rules.json',
      '(echo a; echo b) > .lab/rules.json',
      '{ echo a; } > .lab/rules.json',
      'while read l; do echo $l; done > .lab/rules.json',
      'for f in a b; do cat $f; done >> .github/workflows/ci.yml',
    ],
    allow: ['echo ">" .lab/rules.json', "echo '>' .lab/rules.json", 'echo a \\> .lab/rules.json', 'cat < .lab/rules.json', 'wc -l < .lab/rules.json > /tmp/n'],
  });
  check({ G7: ['echo x *> .lab/rules.json', 'echo x 3>> .lab/rules.json', 'if ($x) { ls } > .lab/rules.json'], allow: ['echo "a > .lab/rules.json"'] }, 'PowerShell');
});

test('a here-string is input, not a here-document', () => {
  check({
    allow: [
      'git commit -F - <<< "msg"',
      'while read f; do git add "$f"; done <<< "$(git diff --name-only)"',
      'jq . <<< "$json" && git status',
      'bash <<< "npm test"',
      'grep -c x <<<"$(git log)"',
      "python3 <<< 'print(1)' && git status",
    ],
    G5: ['read -r a b <<< "$line"\nnpm run deploy', 'bash <<< "npm run deploy"'],
    G1: ["bash <<<'git push origin main'"],
  });
  check({ G1: ["iex @'\ngit push origin main\n'@", "@'\ngit push origin main\n'@ | iex"], allow: ["git commit -m @'\nnever git push origin main\n'@"] }, 'PowerShell');
});

test('arithmetic, tests and arrays are no commands', () => {
  check({
    allow: [
      'if (( n > 4 )); then git push origin lab/x; fi',
      'echo $((1<<n)); git status',
      's=$(date +%s); git status; echo "$(( $(date +%s)-s )) s"',
      'for ((i=0;i<3;i++)); do git status; done',
      '((count++)); git status',
      'files=(a.txt b.txt); git add "${files[@]}"',
      'declare -a files+=(a b); git status',
      '[[ -n "$a" && $b == 1 ]] && git status',
      'if [[ $a == x || $b == y ]]; then git push origin lab/x; fi',
      '[[ $a > .lab ]] && git status',
      'echo "${#files[@]} ${line%% #*}"; echo ${line%% #*}; git status',
    ],
    G1: [
      'echo $(( $(git push origin main) + 1 ))',
      '((x = $(git push origin main)))',
      '((git push origin main); ls)',
      'files=($(git push origin main))',
      '[[ $(git push origin main) == x ]]',
      '[[ -f x ]] && git push origin main',
      'echo ${x:-$(git push origin main)}',
    ],
  });
});

test('a subshell may follow a keyword', () => {
  check({
    allow: ['time (git status)', 'if (git diff --quiet); then echo clean; fi', '! (git diff --quiet)', 'while (git fetch; git status | grep -q behind); do sleep 1; done'],
    G1: ['time (git push origin main)', 'if (git push origin main); then ls; fi', 'if ls; then (git push origin main); fi'],
  });
});

test('GC3: a program in a variable is refused when it may be a guarded one', () => {
  check({
    allow: [
      // Its words are read where the function is called.
      'run(){ "$@"; }; run git status',
      'retry() { for i in 1 2 3; do "$@" && return 0; sleep 2; done; }; retry git push origin lab/x',
      'cmd=(npx vitest run); "${cmd[@]}" && git status',
      'BIN=node_modules/.bin/vitest; $BIN run && git status',
      '"$TOOLS/gitleaks" dir --redact .claude; git status',
      // The last part of a path is the program.
      '"$HOME/bin/git" status',
      'G=$(which node); $G x.mjs; git status',
    ],
    G1: ['run(){ "$@"; }; run git push origin main', '"$HOME/bin/git" push origin main'],
    GC3: ['$(which git) status', 'G=$(which git)\n$G status', 'G="$(which git)"; "$G" status', '$G push origin lab/x'],
  });
  check(
    {
      allow: ['& "$env:ProgramFiles\\Git\\cmd\\git.exe" status', '$n = (Get-Command node).Source; & $n x.mjs; git status', 'ls *.ps1 | % { & $_.FullName }; git status'],
      G1: ['& "$env:ProgramFiles\\Git\\cmd\\git.exe" push origin main'],
      // A folder's name may have a space in it.
      G4: ['& "$env:ProgramFiles\\GitHub CLI\\gh.exe" pr close 5', '& "C:\\Program Files\\GitHub CLI\\gh.exe" pr close 5'],
      GC3: ['$g = (Get-Command git).Source; & $g status', '"claude" | ForEach-Object { & $_ -p hi }'],
    },
    'PowerShell',
  );
});

test('comments, quotes and braces hide nothing and stop nothing', () => {
  check({
    allow: ["(\n  # don't touch main\n  git status\n)", "f() {\n  # it's fine\n  git status\n}\nf", "echo $'it\\'s'; git status", 'find . -name "*.log" -exec ls {} \\; && git status'],
    G1: ["(\n  # don't\n  git push origin main\n)", "echo $'it\\'s'; git push origin main", 'echo "$(case $x in a) git push origin main;; esac)"', 'f() { echo a{; git push origin main; }; f'],
  });
  check({ allow: ["if ($x) { git commit -m @'\ndon't ( \"\n'@ }"], G1: ["if ($x) { echo @'\ndon't ( \"\n'@\ngit push origin main }", 'if ($x) { ls } git push origin main', 'function f { param($a) git push origin main }'] }, 'PowerShell');
});
