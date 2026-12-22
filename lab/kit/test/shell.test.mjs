import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseCommands, readCommand, splitCommands } from '../files/.lab/lib/shell.mjs';

const bash = (text) => splitCommands(text, 'bash');
const ps = (text) => splitCommands(text, 'powershell');
const PUSH = 'git push origin main';
const squeeze = (commands) => commands.map((c) => c.replace(/\s+/g, ' '));
const words = (command, dialect = 'bash') => readCommand(command, dialect).words;
// The words of every command in a line, for a line that is read to its end.
const run = (text, dialect = 'bash') => {
  const { commands, unbalanced } = parseCommands(text, dialect);
  assert.equal(unbalanced, false, `read as unbalanced: ${text}`);
  return commands.map((command) => words(command, dialect).join(' ')).filter((command) => command !== '');
};

test('splits at every command separator', () => {
  for (const sep of ['&&', '||', ';', '|', '|&', '&', '\n', '\r\n']) {
    assert.deepEqual(bash(`cd app ${sep} ${PUSH}`), ['cd app', PUSH], JSON.stringify(sep));
  }
  assert.deepEqual(ps(`cd app; ${PUSH}`), ['cd app', PUSH]);
  assert.deepEqual(bash("cd 'app' && git push"), ["cd 'app'", 'git push']);
});

test('separators inside quotes do not split', () => {
  assert.deepEqual(bash('echo "a && b; c | d"'), ['echo "a && b; c | d"']);
  assert.deepEqual(bash("echo 'a && b' && ls"), ["echo 'a && b'", 'ls']);
  assert.deepEqual(bash('echo a\\;b'), ['echo a\\;b']);
  assert.deepEqual(ps('echo "a `" ; b"'), ['echo "a `" ; b"']);
  assert.deepEqual(ps("echo 'it''s; fine'; ls"), ["echo 'it''s; fine'", 'ls']);
});

test('redirects with & are not separators', () => {
  assert.deepEqual(bash('npm test 2>&1 | tail -5'), ['npm test 2>&1', 'tail -5']);
  assert.deepEqual(bash('npm test &> out.log'), ['npm test &> out.log']);
  assert.deepEqual(bash('npm test &>> out.log & ls'), ['npm test &>> out.log', 'ls']);
});

test('finds commands in subshells, groups and substitutions', () => {
  assert.deepEqual(bash(`(cd app && ${PUSH})`), ['cd app', PUSH]);
  assert.deepEqual(bash(`{ ${PUSH}; }`), [PUSH]);
  assert.deepEqual(bash(`echo $(${PUSH})`), [PUSH, 'echo $(...)']);
  assert.deepEqual(bash(`echo "x $(${PUSH}) y"`), [PUSH, `echo "x $(${PUSH}) y"`]);
  assert.deepEqual(bash(`echo \`${PUSH}\``), [PUSH, 'echo $(...)']);
  assert.deepEqual(bash(`echo "$(echo $(${PUSH}))"`).includes(PUSH), true);
  assert.deepEqual(squeeze(bash(`f() { ${PUSH}; }; f`)), [PUSH, 'f $(...) $(...)', 'f']);
  assert.deepEqual(bash(`if true; then ${PUSH}; fi`), ['if true', `then ${PUSH}`, 'fi']);
});

test('arithmetic, tests and arrays hold no commands, but their substitutions run', () => {
  assert.deepEqual(run('echo $((1 << 2)) $(( (1 + 2) * 3 )); ls'), ['echo $(...) $(...)', 'ls']);
  assert.deepEqual(run('((i = 1 << 3)); for ((i = 0; i < 3; i++)); do ls; done'), ['for', 'do ls', 'done']);
  assert.deepEqual(run(`x=$(( 1 + $(${PUSH}) )); ls`), [PUSH, 'x=$(...)', 'ls']);
  assert.deepEqual(run('if [[ -n "$a" && $b > c || ( $d < e ) ]]; then ls; fi'), ['if [[ ]]', 'then ls', 'fi']);
  assert.deepEqual(run('[[ $x =~ ^a(b|c)$ ]] && ls'), ['[[ ]]', 'ls']);
  assert.deepEqual(run(`files=(a "b c" '>' $(${PUSH})); more+=(d); ls`), [PUSH, 'files=()', 'more+=()', 'ls']);
  // Two brackets are a subshell in a subshell when they do not close together.
  assert.deepEqual(run(`((ls); ${PUSH})`), ['ls', PUSH]);
  assert.deepEqual(run(`cat <((${PUSH}))`), [PUSH, 'cat']);
});

test('a brace is a word unless a command can start there', () => {
  assert.deepEqual(run(`{ echo a{ } {}; ${PUSH}; }`), ['echo a{ } {}', PUSH]);
  assert.deepEqual(run(`f() { find . -exec ls {} \\; ; ${PUSH}; }; f`), ['find . -exec ls {} ;', PUSH, 'f $(...) $(...)', 'f']);
  assert.deepEqual(run(`{ if ls; then { ls; } fi } && ${PUSH}`), ['if ls', 'ls', 'then fi', PUSH]);
  assert.deepEqual(run(`{ coproc JOB { ls; }; coproc { ls; }; } && ${PUSH}`), ['ls', 'coproc JOB', 'ls', 'coproc', PUSH]);
});

test('the branches of a case close no bracket', () => {
  assert.deepEqual(run(`echo "$(case $x in a) ${PUSH};; (b) ls;; esac)"; pwd`), [`case $x in a) ${PUSH}`, 'b', 'ls', 'esac', `echo $(case $x in a) ${PUSH};; (b) ls;; esac)`, 'pwd']);
  assert.deepEqual(run(`(ls; (case $x in a) ls;; b) ${PUSH};; esac); pwd)`), ['ls', 'case $x in a) ls', `b) ${PUSH}`, 'esac', 'pwd']);
});

test('a group, a test or arithmetic may follow the pattern of a case', () => {
  assert.deepEqual(squeeze(run(`case $x in a) (ls);; *.ts) { pwd; } ;; esac; ${PUSH}`)), ['ls', 'case $x in a)', 'pwd', '*.ts)', 'esac', PUSH]);
  assert.deepEqual(squeeze(run(`case $x in a) ((n++)) ;; b) [[ $n > 1 ]] && ls;; esac; ${PUSH}`)), ['case $x in a)', 'b) [[ ]]', 'ls', 'esac', PUSH]);
});

test('an expansion is read to its end', () => {
  assert.deepEqual(run(`echo \${x:-$(${PUSH})} \${#list[@]} \${line%% #*} "\${y:-it's}"; ls`), [PUSH, `echo \${x:-$(${PUSH})} \${#list[@]} \${line%% #*} \${y:-it's}`, 'ls']);
  assert.deepEqual(run('x=$(echo ${#list[@]}); ls'), ['echo ${#list[@]}', 'x=$(...)', 'ls']);
});

test('the lists that a line gives a name', () => {
  const lists = (text, dialect = 'bash') => parseCommands(text, dialect).lists.map(({ name, text: inside, isAdded, isLoop }) => [name, inside, isAdded, isLoop]);
  assert.deepEqual(lists("a=(x 'y z'); declare -a b+=(c)"), [['a', "x 'y z'", false, false], ['b', 'c', true, false]]);
  assert.deepEqual(lists("$a = @('x', 'y'); $a += @('z')", 'powershell'), [['a', "'x', 'y'", false, false], ['a', "'z'", true, false]]);
  assert.deepEqual(lists("foreach ($f in @('x')) { ls $f }", 'powershell'), [['f', "'x'", false, true]]);
  assert.deepEqual(lists('ls (x); f(1)', 'powershell'), []);
});

test('PowerShell script blocks and the call operator', () => {
  assert.deepEqual(ps(`& { ${PUSH} }`), [PUSH]);
  // The call operator stays, so the guard can tell `& $tool push` from `$tool = ...`.
  assert.deepEqual(ps(`& git push origin main`), [`& ${PUSH}`]);
  assert.deepEqual(ps(`ls; & $tool push; . { ${PUSH} }`), ['ls', '& $tool push', PUSH, '.']);
  assert.deepEqual(squeeze(ps(`git status && & (Get-Command git) push`)), ['git status', 'Get-Command git', '& $(...) push']);
  assert.deepEqual(squeeze(ps(`if (Test-Path x) {${PUSH}}`)), ['Test-Path x', PUSH, 'if $(...) $(...)']);
  assert.deepEqual(squeeze(ps(`1..3 | ForEach-Object { ${PUSH} }`)), ['1..3', PUSH, 'ForEach-Object $(...)']);
  assert.deepEqual(ps(`Write-Output "$(${PUSH})"`)[0], PUSH);
  assert.deepEqual(ps(`echo \${env:PATH}; ls`), ['echo ${env:PATH}', 'ls']);
});

test('PowerShell: a statement may follow a block on the same line', () => {
  assert.deepEqual(run(`if ($x) { ls } ${PUSH}`, 'powershell'), ['ls', 'if $(...) $(...)', PUSH]);
  assert.deepEqual(run(`function f { param([string]$a = 'b') ${PUSH} }`, 'powershell'), ['param $(...)', PUSH, 'function f $(...)']);
  assert.deepEqual(run(`ls | ForEach-Object { pwd } -End { ${PUSH} }`, 'powershell'), ['ls', 'pwd', PUSH, 'ForEach-Object $(...) -End $(...)']);
});

test('PowerShell: a value is no command, and what is assigned is', () => {
  for (const value of ['$x', '$x.Count', '"git push origin main"', "'git'", '1..3', '4kb', '[int]"3"', '@("git", "gh")', '!$x', '-not $git', '$x -match "git"', '"{0}" -f $git']) {
    assert.deepEqual(run(value, 'powershell'), [], value);
    assert.deepEqual(run(`$y = ${value}`, 'powershell'), [], value);
  }
  for (const to of ['$x = ', '$x=', '[string]$x = ', '[int[]] $x = ', '$env:X = ', '$a, $b = ', '$x.y = ', '$x[0] += ', '$x = $y = ', 'return ', '${x} = ']) {
    assert.deepEqual(run(`${to}${PUSH}`, 'powershell'), [PUSH], to);
  }
  assert.deepEqual(run('$map = @{ provider = "claude"; \'b c\' = $x; d = (git status) }', 'powershell'), ['git status']);
  assert.deepEqual(run(`foreach ($f in ${PUSH}) { ls $f }`, 'powershell'), [PUSH, 'ls $f', 'foreach $(...) $(...)']);
  assert.deepEqual(readCommand('$env:GIT_DIR = "x"', 'powershell').sets, ['$env:GIT_DIR']);
  assert.equal(readCommand('"git push"', 'powershell').text, 'git push');
  assert.deepEqual(readCommand('$x = "a b", \'c\'', 'powershell').values, ['a b', 'c']);
  assert.equal(readCommand("'a b','c'", 'powershell').text, 'a b\nc');
  const loop = readCommand('$f in "a", "b"', 'powershell');
  assert.deepEqual([loop.sets, loop.isLoop, loop.values], [['$f'], true, ['a', 'b']]);
  // A variable with a word after it was filled in before the line ran: `iex "$x push"`.
  assert.deepEqual(run('$x push; ${x} push', 'powershell'), ['$x push', '${x} push']);
  // In bash these are programs.
  assert.deepEqual(run('"git" push; $x y'), ['git push', '$x y']);
});

test('single quotes hide substitutions; brace expansion is not a group', () => {
  assert.deepEqual(bash(`echo '$(${PUSH})'`), [`echo '$(${PUSH})'`]);
  assert.deepEqual(bash('cp a.{ts,js} out/'), ['cp a.{ts,js} out/']);
  assert.deepEqual(bash('echo ${HOME}/x; ls'), ['echo ${HOME}/x', 'ls']);
});

test('comments are dropped, but # inside a word is kept', () => {
  assert.deepEqual(bash(`ls # ${PUSH}`), ['ls']);
  assert.deepEqual(bash(`ls # a comment\n${PUSH}`), ['ls', PUSH]);
  assert.deepEqual(bash('echo a#b'), ['echo a#b']);
  assert.deepEqual(ps(`ls # ${PUSH}`), ['ls']);
});

test('line continuations join lines', () => {
  assert.deepEqual(bash('git push \\\n  origin main'), ['git push   origin main']);
  assert.deepEqual(ps('git push `\n  origin main'), ['git push   origin main']);
});

test('a here-document body is data, not commands', () => {
  const text = `cat <<'EOF' > notes.txt\nrun ${PUSH} later\nEOF\nls`;
  assert.deepEqual(bash(text), ['cat   > notes.txt', 'ls']);
  assert.deepEqual(bash(`cat <<-EOF\n\tbody; rm x\n\tEOF\nls`), ['cat', 'ls']);
  assert.deepEqual(bash(`cat <<EOF && ${PUSH}\nbody\nEOF`), ['cat', PUSH]);
});

test('an unquoted here-document still runs its substitutions', () => {
  assert.deepEqual(bash(`cat <<EOF\nnow $(${PUSH})\nEOF`), ['cat', PUSH]);
  assert.deepEqual(bash(`cat <<'EOF'\nnow $(${PUSH})\nEOF`), ['cat']);
});

test('a commit message here-document with an apostrophe hides nothing after it', () => {
  const text = `git commit -m "$(cat <<'EOF'\ndon't (stop\nEOF\n)" && ${PUSH}`;
  const result = parseCommands(text, 'bash');
  assert.equal(result.unbalanced, false);
  assert.equal(result.commands.at(-1), PUSH);
  assert.equal(result.commands[0], "cat");
  assert.match(result.commands[1], /^git commit -m "/);
});

test('the body of a function is a group, with or without a space before it', () => {
  assert.ok(bash(`f(){ ${PUSH}; }; f`).includes(PUSH));
  assert.ok(bash(`f() { ls; ${PUSH}; }`).includes(PUSH));
  assert.ok(bash(`function f { ${PUSH}; }`).includes(PUSH));
});

test('the texts on the input of each pipeline', () => {
  // For each command, the here-documents and here-strings of the pipeline it is in.
  const inputs = (text, dialect = 'bash') => {
    const { commands, pipes } = parseCommands(text, dialect);
    return commands.map((command, i) => [command, pipes[i].documents]);
  };
  assert.deepEqual(inputs("cat <<'EOF' | sh\nls\nEOF\npwd"), [['cat', ['ls\n']], ['sh', ['ls\n']], ['pwd', []]]);
  assert.deepEqual(inputs('sh <<A; sh <<B\none\nA\ntwo\nB'), [['sh', ['one\n']], ['sh', ['two\n']]]);
  assert.deepEqual(inputs('cat <<A |\nbody\nA\nsh'), [['cat', ['body\n']], ['sh', ['body\n']]]);
  assert.deepEqual(inputs('cat <<A && sh\nbody\nA'), [['cat', ['body\n']], ['sh', []]]);
  assert.deepEqual(inputs('x $(sh <<A\nbody\nA\n)'), [['sh', ['body\n']], ['x $(...)', []]]);
  assert.deepEqual(inputs("@'\nls\n'@ | sh; pwd", 'powershell'), [["'here-string'", ['ls']], ['sh', ['ls']], ['pwd', []]]);
});

test('PowerShell here-strings are data', () => {
  const single = `git commit -m @'\ndon't; ${PUSH}\n'@; ${PUSH}`;
  assert.deepEqual(ps(single), ["git commit -m 'here-string'", PUSH]);
  const double = `git commit -m @"\nit is $(${PUSH}) now\n"@`;
  assert.deepEqual(ps(double), [PUSH, "git commit -m 'here-string'"]);
  // Its quotes and brackets are data inside a block too.
  assert.deepEqual(run(`if ($x) { echo @'\ndon't ( "\n'@\n${PUSH} }`, 'powershell'), ['echo here-string', PUSH, 'if $(...) $(...)']);
  assert.deepEqual(run(`echo @"\n"@; ${PUSH}`, 'powershell'), ['echo here-string', PUSH]);
});

test('a here-string in bash is no here-document', () => {
  assert.deepEqual(run(`sh <<< ls\n${PUSH}\nls`), ['sh', PUSH, 'ls']);
  assert.deepEqual(run(`(sh <<<"it's"; ${PUSH})`), ['sh', PUSH]);
  assert.deepEqual(readCommand(`sh -s <<< '${PUSH}' x`, 'bash').inputs, [PUSH]);
  assert.deepEqual(words(`sh -s <<< '${PUSH}' x`), ['sh', '-s', 'x']);
});

test('reports a quote, bracket or here-document that never closes', () => {
  const unbalanced = (text, dialect = 'bash') => parseCommands(text, dialect).unbalanced;
  assert.equal(unbalanced(`echo "open; ${PUSH}`), true);
  assert.equal(unbalanced(`echo 'open; ${PUSH}`), true);
  assert.equal(unbalanced(`echo $(open; ${PUSH}`), true);
  assert.equal(unbalanced(`( ${PUSH}`), true);
  assert.equal(unbalanced(`echo \`open`), true);
  assert.equal(unbalanced(`cat <<EOF\nbody`), true);
  assert.equal(unbalanced(`cat <<EOF`), true);
  assert.equal(unbalanced(`echo @'\nopen`, 'powershell'), true);
  assert.equal(unbalanced(`echo "closed" && (ls) && echo $(pwd)`), false);
  // An unclosed group still reports what it holds.
  assert.deepEqual(bash(`( ${PUSH}`), [PUSH]);
  assert.deepEqual(bash(`echo $(${PUSH}`)[0], PUSH);
});

test('the flag is reset between parses', () => {
  assert.equal(parseCommands('echo "open', 'bash').unbalanced, true);
  assert.equal(parseCommands('echo closed', 'bash').unbalanced, false);
});

test('unknown dialects throw', () => {
  assert.throws(() => splitCommands('ls', 'fish'));
  assert.throws(() => readCommand('ls', 'fish'));
});

test('readCommand removes quotes and joins adjacent pieces', () => {
  assert.deepEqual(words(`git -C 'my app' push "origin" HEAD:ma'in'`), ['git', '-C', 'my app', 'push', 'origin', 'HEAD:main']);
  assert.deepEqual(words('g\\it pu"sh"'), ['git', 'push']);
  assert.deepEqual(words('echo "a \\"b\\" $x"'), ['echo', 'a "b" $x']);
  assert.deepEqual(words("echo '' x"), ['echo', '', 'x']);
  assert.deepEqual(words(`git "pu\\\nsh" $'it\\'s'`), ['git', 'push', "it's"]);
});

test('readCommand: PowerShell quoting and Windows paths', () => {
  assert.deepEqual(words('& "C:\\Program Files\\Git\\bin\\git.exe" push', 'powershell'), ['&', 'C:\\Program Files\\Git\\bin\\git.exe', 'push']);
  assert.deepEqual(words("echo 'it''s' \"a `\"b`\" \"\"c\"\"\"", 'powershell'), ['echo', "it's", 'a "b" "c"']);
  assert.deepEqual(words('g`it push', 'powershell'), ['git', 'push']);
  assert.deepEqual(words('Set-Content -Path .lab\\rules.json -Value x', 'powershell'), ['Set-Content', '-Path', '.lab\\rules.json', '-Value', 'x']);
});

test('readCommand: what cmd /c reads', () => {
  assert.deepEqual(run('del .lab\\rules.json & git^ push "a b" > out.txt', 'cmd'), ['del .lab\\rules.json', 'git push a b']);
  assert.deepEqual(run("echo it's; if exist x (git push)", 'cmd'), ["echo it's", 'git push', 'if exist x $(...)']);
});

test('readCommand: redirects are no words', () => {
  const redirects = (command, dialect = 'bash') => {
    const { words: left, outputs } = readCommand(command, dialect);
    return [left.join(' '), ...outputs];
  };
  assert.deepEqual(redirects('echo x >.lab/rules.json'), ['echo x', '.lab/rules.json']);
  assert.deepEqual(redirects('echo x>>out.txt 2>&1'), ['echo x', 'out.txt']);
  assert.deepEqual(redirects('cmd &> log'), ['cmd', 'log']);
  assert.deepEqual(redirects('cmd &>>log'), ['cmd', 'log']);
  assert.deepEqual(redirects('cmd >&log'), ['cmd', 'log']);
  assert.deepEqual(redirects('sort < in.txt >| out.txt'), ['sort', 'out.txt']);
  assert.deepEqual(redirects('cmd 3<> both 2>&- <&3 1>&2 y'), ['cmd y', 'both']);
  assert.deepEqual(redirects('> "a b" echo x2>c {fd}>d'), ['echo x2', 'a b', 'c', 'd']);
  assert.deepEqual(redirects('> only'), ['', 'only']);
  // A quoted or escaped sign is a character.
  assert.deepEqual(redirects(`echo ">" \\> 'a > b' x`), ['echo > > a > b x']);
  assert.deepEqual(redirects('cmd *> all 3>> more 2>&1 *>&1 > "a b"', 'powershell'), ['cmd', 'all', 'more', 'a b']);
  assert.deepEqual(redirects('echo "a > b" `> c', 'powershell'), ['echo a > b > c']);
});
