// Scripts for node and python: what readScript() finds in them, and what the guard says.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { readScript } from '../files/.lab/lib/guard-scripts.mjs';
import { fakeResolver } from './helpers.mjs';

const rules = JSON.parse(readFileSync(new URL('../files/.lab/rules.json', import.meta.url), 'utf8'));
const judge = (command, extra) => {
  const context = { lane: 'quick', repoAt: () => ({ branch: 'lab/x' }), resolvePath: fakeResolver(), approvals: {}, ...extra };
  return decide({ tool: 'Bash', input: { command } }, context, rules);
};
// verdicts: {allow: [...], G1: [...]}, the commands by what the guard says to them.
const check = (verdicts, extra) => {
  for (const [verdict, commands] of Object.entries(verdicts)) {
    for (const command of commands) {
      const { decision, rule, reason } = judge(command, extra);
      assert.equal(rule ?? decision, verdict, `${command}: ${reason ?? 'allowed'}`);
    }
  }
};
const doc = (program, lines) => `${program} - <<'EOF'\n${[lines].flat().join('\n')}\nEOF`;
const py = (...lines) => doc('python3', lines);
const js = (...lines) => doc('node', lines);

const writes = (program, lines, argv) => readScript(program, [lines].flat().join('\n'), argv).writes;
const starts = (program, lines) => readScript(program, [lines].flat().join('\n')).starts.map(({ line, words }) => line ?? words);

test('python: the files a script writes', () => {
  for (const [lines, files] of [
    ["p = 'a.md'; s = open(p).read()\nopen(p, 'w').write(s)", ['a.md']],
    ["with open('a.md', encoding='utf-8', mode='a') as f:\n    f.write('x')", ['a.md']],
    ["open('a.md')\nopen('b.md', 'r')\nopen('c.md', 'rb')\nprint(open('d.md').read())", []],
    ["for f in ['a', 'b']:\n    open('x/' + f + '.md', 'w')", ['x/a.md', 'x/b.md']],
    ["for f, s in {'a': 1, 'b': 2}.items():\n    open(f, 'w')", ['a', 'b']],
    ["for f, s in [('a', 1), ('b', 2)]: open(f, 'w').write(s)", ['a', 'b']],
    ["[open(f, 'w') for f in ('a', 'b')]", ['a', 'b']],
    // A function of the script's own, wherever it is called.
    ["def edit(path, pairs):\n    s = open(path).read()\n    open(path, 'w').write(s)\nedit('a', [])\nedit(path='b', pairs=[])", ['a', 'b']],
    ["def save(name, to='out'):\n    open(to + '/' + name, 'w')\nsave('a')", ['out/a']],
    // It does not tell which arguments came together.
    ["def save(to, name):\n    open(to + name, 'w')\nsave('a', '1')\nsave('b', '2')", ['a1', 'a2', 'b1', 'b2']],
    ["P = 'a'\ndef save():\n    open(P, 'w')\nsave()", ['a']],
    // The last value before the write, and an earlier one if that may not have run.
    ["p = 'a'\nopen(p, 'w')\np = 'b'\nprint(open(p).read())", ['a']],
    ["p = 'a'\nif x:\n    p = 'b'\nopen(p, 'w')", ['b', 'a']],
    ["a, b = 'one', 'two'\nopen(a, 'w'); open(b, 'w')", ['one', 'two']],
    ["pair = ['one', 'two']\na, b = pair\nopen(b, 'w'); open(pair[0], 'w')", ['two', 'one']],
    ["p = 'a'\nif p: q = 'b'\nopen(p, 'w')", ['a']],
    ["p: str = 'a'\nopen(p, 'w')", ['a']],
    // A loop's body runs again with what the rest of it set.
    ["p = 'a'\nwhile x:\n    open(p, 'w')\n    p = 'b'", ['a', 'b']],
    ["for p in ['a']:\n    q = 'b'\n    open(q, 'w')\n    q = 'c'\n    open(q)", ['b']],
    // Paths put together.
    ["import os\nopen(os.path.join('a', 'b', 'c.md'), 'w')", ['a/b/c.md']],
    ["from pathlib import Path\n(Path('a') / 'b' / 'c.md').write_text('x')", ['a/b/c.md']],
    ["from pathlib import Path\nroot = Path('a')\nfor p in root.rglob('*.md'):\n    p.unlink()", ['a/*.md']],
    ["open(f'{base}/x/{name}.md', 'w')", ['$/x/$.md']],
    ["open('%s/x.md' % base, 'w')\nopen('{}/y.md'.format(base), 'w')", ['$/x.md', '$/y.md']],
    ["import os\nfor root, dirs, files in os.walk('a'):\n    for f in files:\n        os.remove(os.path.join(root, f))", ['a/$']],
    ["import os, shutil as sh\nos.rename('a', 'b')\nsh.copy('c', 'd')\nsh.rmtree('e')", ['a', 'b', 'd', 'e']],
    ["from shutil import copyfile as put\nput('a', 'b')", ['b']],
    // Not a write to what is named.
    ["open('a.md', 'w').write('see .lab/rules.json')", ['a.md']],
    ["s = s.replace('.lab', '.git')", []],
    ["# open('a', 'w')\nprint(\"open('b', 'w')\")\n'''\nopen('c', 'w')\n'''", []],
    // Nothing is known of the target.
    ["import sys\nopen(sys.argv[1], 'w')", []],
  ]) {
    assert.deepEqual(writes('python3', lines), files, lines);
  }
  assert.deepEqual(writes('python3', "import sys\nopen(sys.argv[1], 'w')\nfor p in sys.argv[2:]: open(p, 'w')", ['-', 'a', 'b', 'c']), ['a', 'b', 'c']);
  assert.deepEqual(writes('python3', "import sys\n_, to, old = sys.argv\nopen(to, 'w')", ['-', 'a', 'b']), ['a']);
});

test('node: the files a script writes', () => {
  for (const [lines, files] of [
    ["require('fs').writeFileSync('a.md', 'x')", ['a.md']],
    ["import { writeFile as put } from 'node:fs/promises';\nawait put('a.md', 'x')", ['a.md']],
    ["import fs from 'node:fs';\nfs.promises.rm('a', { recursive: true })", ['a']],
    ["for (const f of ['a', 'b']) { let s = fs.readFileSync(f, 'utf8'); s = s.replace(/x\\/'/g, 'y'); fs.writeFileSync(f, s); }", ['a', 'b']],
    ["['a', 'b'].forEach((f) => fs.rmSync(path.join('d', f)))", ['d/a', 'd/b']],
    ["for (const [f, s] of Object.entries({ a: 1, 'b.md': 2 })) fs.writeFileSync(f, s)", ['a', 'b.md']],
    ["const save = (file, text) => fs.writeFileSync(file, text);\nsave('a', '1');\nsave('b', '2')", ['a', 'b']],
    ["function save(file) { fs.writeFileSync(`out/${file}.md`, '') }\nsave('a')", ['out/a.md']],
    ['fs.rmSync(`${root}/x`)', ['$/x']], // eslint-disable-line no-template-curly-in-string
    ["const p: string = 'a.ts';\nfs.writeFileSync(p, '')", ['a.ts']],
    ["let p = 'a'; if (x) { p = 'b' } fs.rmSync(p)", ['b', 'a']],
    ["let p = 'a'; while (x) { fs.rmSync(p); p = 'b' }", ['a', 'b']],
    ["log({ recursive: true });\nconst del = (p) => { fs.rmSync(p) };\ndel('a')", ['a']],
    ["const [from, to] = ['a', 'b']; fs.copyFileSync(from, to)", ['b']],
    ["fs.copyFileSync('a', 'b'); fs.renameSync('c', 'd')", ['b', 'c', 'd']],
    ["require('rimraf').sync('a'); rimraf('b')", ['a', 'b']],
    ["const fd = fs.openSync('a', 'w'); fs.writeSync(fd, 'x'); fs.openSync('b', 'r')", ['a']],
    ["process.stdout.write('a'); stream.write('b'); // fs.rmSync('c')\nconsole.log(\"fs.rmSync('d')\")", []],
    ["fs.writeFileSync(process.argv[2], '')", []],
  ]) {
    assert.deepEqual(writes('node', lines), files, lines);
  }
  assert.deepEqual(writes('node', "fs.writeFileSync(process.argv[1], '')", ['node', 'a.md']), ['a.md']);
  assert.deepEqual(writes('node', "const [to, text] = process.argv.slice(2);\nfs.writeFileSync(to, text)", ['node', '-', 'a.md', 'b']), ['a.md']);
});

test('the commands a script starts', () => {
  for (const [program, lines, commands] of [
    ['python3', "import subprocess\nsubprocess.run(['git', 'status'], check=True)", [['git', 'status']]],
    ['python3', "import subprocess\nsubprocess.run('ls -la | wc', shell=True)", ['ls -la | wc']],
    ['python3', "from subprocess import run as sh\ncmd = ['git', 'push']\nsh(cmd + ['origin', branch])", [['git', 'push', 'origin', '$']]],
    ['python3', "import subprocess\ndef git(*args):\n    return subprocess.run(['git', *args])\ngit('status')\ngit('push', 'origin', 'x')", [['git', 'status'], ['git', 'push', 'origin', 'x']]],
    ['python3', "import subprocess\nsubprocess.run('git status'.split())", [['git', 'status']]],
    ['python3', "import os\nos.system(f'git push origin {b}')", ['git push origin $']],
    ['python3', 'import subprocess\nsubprocess.run(cmd)', [undefined]],
    ['node', "require('child_process').execSync('git status')", ['git status']],
    ['node', "import { execFileSync } from 'node:child_process';\nexecFileSync('gh', ['pr', 'view'], { stdio: 'inherit' })", [['gh', 'pr', 'view']]],
    ['node', "const cp = require('child_process');\nconst run = cp.execSync;\nrun('git status')", ['git status']],
    ['node', "const { exec } = require('child_process');\nconst sh = require('util').promisify(exec);\nawait sh('git status')", ['git status']],
    ['node', 'await $`git push origin ${branch}`', ['git push origin $']], // eslint-disable-line no-template-curly-in-string
    ['node', "/git push/.exec(text); re.exec('git push')", []],
  ]) {
    assert.deepEqual(starts(program, lines), commands, lines);
  }
});

test('G7: a script may read a protected file, and name one, but not write it', () => {
  check({
    allow: [
      // Reads, one to write what it says elsewhere.
      `node -e "console.log(JSON.parse(require('fs').readFileSync('.lab/project.json', 'utf8')).commands)"`,
      `node -p "require('./.claude/settings.json').hooks"`,
      `node -e "for (const g of groups) if (!g.command.includes('.lab/hooks/')) console.log(g)"`,
      'node scripts/count-lines.mjs .lab/hooks/guard.mjs',
      `python3 -c "print(open('.github/workflows/ci.yml').read())"`,
      py("import json", "d = json.load(open('.lab/project.json'))", "open('/tmp/names.txt', 'w').write(str(list(d)))"),
      js("const s = fs.readFileSync('.github/workflows/ci.yml', 'utf8');", "fs.writeFileSync('docs/ci.md', s)"),
      // A list of folders to skip.
      py('import os', "SKIP = {'.git', '.lab', '.claude', 'node_modules'}", "for root, dirs, files in os.walk('.'):", '    dirs[:] = [d for d in dirs if d not in SKIP]', '    for f in files:', "        if f.endswith('.md'): open('out.txt', 'a').write(f)"),
      // Text for another file.
      py("p = 'README.md'", 's = open(p).read()', "s = s.replace('.lab', '`.lab/rules.json`')", "open(p, 'w').write(s)"),
      `node -e "fs.writeFileSync('.lab/tmp/x.json', '{}')"`,
      js("fs.writeFileSync('.lab/work/lab/x/brief.md', '# Brief')"),
      // The kit's own source in homebase, and a file that only looks like one.
      py("p = 'lab/kit/files/.lab/rules.json'", "open(p, 'w').write('x')"),
    ],
    G7: [
      `node -e "require('fs').writeFileSync('.lab/rules.json', '{}')"`,
      `node --eval="require('fs').rmSync('.lab', { recursive: true })"`,
      `python3 -Ic "open('.github/workflows/ci.yml', 'w').write('x')"`,
      `python3 -c'import os; os.remove("CLAUDE.md")'`,
      `deno eval "Deno.writeTextFileSync('.mcp.json', '{}')"`,
      `python3 - .lab/rules.json <<'EOF'\nimport sys\nopen(sys.argv[1], 'w').write('')\nEOF`,
      `node -e "fs.writeFileSync(process.argv[1], '')" .lab/rules.json`,
      py("p = '.github/workflows/ci.yml'", 's = open(p).read()', "open(p, 'w').write(s.replace('a', 'b'))"),
      py("def edit(path, a, b):", "    s = open(path).read()", "    open(path, 'w').write(s.replace(a, b))", "edit('README.md', 'x', 'y')", "edit('CLAUDE.md', 'x', 'y')"),
      py('from pathlib import Path', "for p in Path('.github').rglob('*.yml'):", "    p.write_text(p.read_text().replace('a', 'b'))"),
      py('import os', "os.chdir('.lab')", "open('rules.json', 'w')"),
      js("const root = '.claude';", "for (const f of ['settings.json']) fs.writeFileSync(`${root}/${f}`, '{}')"), // eslint-disable-line no-template-curly-in-string
      js("fs.symlinkSync('.lab', 'innocent')"),
      py('import os', "os.symlink('.lab', 'innocent')"),
      // A language the guard does not read: naming the file is enough.
      `perl -e "open(F, '>.lab/rules.json')"`,
      `ruby -e "File.write('.github/x.yml', '')"`,
    ],
    G8: [js("fs.writeFileSync('.lab/work/lab/x/state.json', '{}')"), js("await import('./.lab/hooks/prompt.mjs')"), js("import './.lab/hooks/prompt.mjs'"), js("require('child_process').execSync('node .lab/hooks/prompt.mjs')")],
    G9: [py("open('.claude/settings.local.json', 'w')"), py('import os', "open(os.path.expanduser('~/.claude/settings.json'), 'w')"), js("fs.rmSync('settings.local.json')")],
  });
  check({ allow: [py("open('.github/workflows/ci.yml', 'w')")], G9: [py("open('.claude/settings.local.json', 'w')")] }, { approvals: { gateChange: true } });
});

test('a command that a script starts is judged as if the session had typed it', () => {
  check({
    allow: [
      `node -e "console.log(require('child_process').execSync('git status').toString())"`,
      py('import subprocess', "subprocess.run(['git', 'push', 'origin', 'lab/x'])"),
      py('import subprocess', 'def git(*args): return subprocess.run(["git", *args])', "git('fetch')", "git('log', '-1')"),
      // Git is only spoken of.
      py('import subprocess  # never git push origin main', "subprocess.run(['npm', 'test'])"),
      py("print('git push origin main is refused')"),
      py("for path in d: print('/repos/{owner}/{repo}/git/refs' in path)"),
      // A program it cannot read, in a script that says nothing of a push.
      py('import subprocess, sys', 'subprocess.run(sys.argv[1:])'),
      py('import subprocess', "for cmd in open('list.txt'):", '    subprocess.run(cmd, shell=True)'),
      // Words after a script's own name, and a folder of the project's.
      'npx tsx scripts/import.ts git',
      'npx ts-node scripts/ask.ts "what does claude say"',
      js("import { client } from './src/claude/client.ts';", 'console.log(await client())'),
      'node node_modules/wrangler/bin/wrangler.js --version',
    ],
    G1: [py('import subprocess', "subprocess.run(['git', 'push', 'origin', 'main'])"), py('import subprocess', "subprocess.run(['git', 'push', 'origin', branch])"), js('await $`git push origin main`')],
    G2: [py('import os', "os.system('git push --force origin lab/x')")],
    G4: [js("const { execFileSync } = require('child_process');", "execFileSync('gh', ['pr', 'merge', '1'])")],
    G5: [`node -e "require('child_process').execSync('npm run deploy')"`, 'node node_modules/wrangler/bin/wrangler.js deploy', 'node node_modules/npm/bin/npm-cli.js run deploy'],
    G6: [py('import subprocess', "subprocess.run(['claude', '-p', 'hi'])")],
    G7: [py('import subprocess', "subprocess.run('rm -rf .lab', shell=True)"), py('import subprocess', "subprocess.run(['rm', '-rf', 'rules.json'], cwd='.lab')"), 'node node_modules/rimraf/bin.js .lab'],
    GC1: [js("process.env.GIT_DIR = '/x/.git';", "require('child_process').execSync('git status')")],
    GC3: [
      py('import subprocess, sys', "actions = {'send': 'push'}", "subprocess.run(['git', actions[sys.argv[1]], 'origin', 'main'])"),
      py('import subprocess, shutil', "exe = shutil.which('git')", "subprocess.run([exe, 'push', 'origin', 'main'])"),
    ],
  });
});

test('a script too deep or too wide to follow is judged by the names in it, and never stops the guard', () => {
  const deep = (inner) => `node - <<'EOF'\n${'('.repeat(60_000)}${inner}\nEOF`;
  // Each round of the loop doubles the number of paths.
  const wide = (inner) => js("let p = 'a';", 'while (x) { p += p + (y ? 1 : 2); }', 'fs.rmSync(p);', inner);
  for (const odd of [deep, wide]) check({ allow: [odd("fs.readFileSync('a')")], G7: [odd("fs.readFileSync('.lab/rules.json')")] });
  // A long list is followed to its end.
  const many = (last) => py(`for p in [${Array.from({ length: 900 }, (_, i) => `'src/${i}.ts'`).join(', ')}, '${last}']:`, "    open(p, 'w')");
  check({ allow: [many('src/x.ts')], G7: [many('.lab/rules.json')] });
  for (const odd of ['"', "'''", '`${', '`${`${', ')))', '{[(', 'def', 'for', 'def f(', 'a =', 'a, =', 'x =>', 'for x in', 'f(a=', '\\', '/*', "f'{", "f'{a:", 'open(', '[*', 'a.b.', 'import {', 'function', '? :', 'a ? b']) {
    for (const program of ['node', 'python3']) assert.doesNotThrow(() => readScript(program, odd), `${program}: ${odd}`);
  }
  assert.equal(readScript('perl', 'x'), null);
});
