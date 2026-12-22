import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseCommands, splitCommands, tokenize } from '../files/.lab/lib/shell.mjs';

const bash = (text) => splitCommands(text, 'bash');
const ps = (text) => splitCommands(text, 'powershell');
const PUSH = 'git push origin main';
const squeeze = (commands) => commands.map((c) => c.replace(/\s+/g, ' '));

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
  assert.deepEqual(inputs("@'\nls\n'@ | sh; pwd", 'powershell'), [["'here-string'", ['\nls']], ['sh', ['\nls']], ['pwd', []]]);
});

test('PowerShell here-strings are data', () => {
  const single = `git commit -m @'\ndon't; ${PUSH}\n'@; ${PUSH}`;
  assert.deepEqual(ps(single), ["git commit -m 'here-string'", PUSH]);
  const double = `git commit -m @"\nit is $(${PUSH}) now\n"@`;
  assert.deepEqual(ps(double), [PUSH, "git commit -m 'here-string'"]);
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
  assert.throws(() => splitCommands('ls', 'cmd'));
  assert.throws(() => tokenize('ls', 'fish'));
});

test('tokenize removes quotes and joins adjacent pieces', () => {
  assert.deepEqual(tokenize(`git -C 'my app' push "origin" HEAD:ma'in'`, 'bash'), [
    'git', '-C', 'my app', 'push', 'origin', 'HEAD:main',
  ]);
  assert.deepEqual(tokenize('g\\it pu"sh"', 'bash'), ['git', 'push']);
  assert.deepEqual(tokenize('echo "a \\"b\\" $x"', 'bash'), ['echo', 'a "b" $x']);
  assert.deepEqual(tokenize("echo '' x", 'bash'), ['echo', '', 'x']);
});

test('tokenize: PowerShell quoting and Windows paths', () => {
  assert.deepEqual(tokenize('& "C:\\Program Files\\Git\\bin\\git.exe" push', 'powershell'), [
    '&', 'C:\\Program Files\\Git\\bin\\git.exe', 'push',
  ]);
  assert.deepEqual(tokenize("echo 'it''s' \"a `\"b`\" \"\"c\"\"\"", 'powershell'), [
    'echo', "it's", 'a "b" "c"',
  ]);
  assert.deepEqual(tokenize('g`it push', 'powershell'), ['git', 'push']);
  assert.deepEqual(tokenize('Set-Content -Path .lab\\rules.json -Value x', 'powershell'), [
    'Set-Content', '-Path', '.lab\\rules.json', '-Value', 'x',
  ]);
});

test('tokenize: redirect operators are their own tokens', () => {
  assert.deepEqual(tokenize('echo x >.lab/rules.json', 'bash'), ['echo', 'x', '>', '.lab/rules.json']);
  assert.deepEqual(tokenize('echo x>>out.txt 2>&1', 'bash'), ['echo', 'x', '>>', 'out.txt', '>', '1']);
  assert.deepEqual(tokenize('cmd &> log', 'bash'), ['cmd', '>', 'log']);
  assert.deepEqual(tokenize('sort < in.txt >| out.txt', 'bash'), ['sort', '<', 'in.txt', '>', 'out.txt']);
  assert.deepEqual(tokenize('echo ">" x', 'bash'), ['echo', '>', 'x']);
});
