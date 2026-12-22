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
    ["for e in [{'file': 'a', 'text': 1}, {'file': 'b', 'text': 2}]: open(e['file'], 'w').write(e['text'])", ['a', 'b']],
    ["for i, f in enumerate(['a', 'b']): open(f, 'w')", ['a', 'b']],
    ["import os\nlist(map(os.remove, ['a', 'b']))", ['a', 'b']],
    ["for p in [f'x/{n}' for n in ('a', 'b') if n]: open(p, 'w')", ['x/a', 'x/b']],
    // Lists and tables that grow.
    ["files = ['a']\nfiles.append('b'); files += ['c']; files.extend(['d', 'e']); files.insert(0, 'f')\nfor f in files: open(f, 'w')", ['f', 'a', 'b', 'c', 'd', 'e']],
    ["files = {}\nfiles['a'] = 1\nfiles.update({'b': 2})\nfor f, s in files.items(): open(f, 'w').write(s)", ['a', 'b']],
    ["files = []\ndef note(f): files.append(f)\nnote('a')\nnote('b')\nfor f in files: open(f, 'w')", ['a', 'b']],
    ["files = ['a']\nopen(files[0], 'w')\nfiles.insert(0, 'b')", ['a']],
    ["files = ['a']\nwhile x:\n    files.append('b')\n    for f in files: open(f, 'w')\n    files.append('c')", ['a', 'b', 'c']],
    // Tables whose keys are no plain text.
    ["files = {}\nfor n in ['a', 'b']: files[n] = 'x/' + n\nfor n, f in files.items(): open(f, 'w')", ['x/a', 'x/b']],
    ["k = 'a'\nfiles = {k: 'one', 'b': 'two'}\nopen(files['a'], 'w'); open(files['b'], 'w')", ['one', 'two']],
    ["files = {'a': 'one'}\nfiles[k] = 'two'\nopen(files['a'], 'w')", ['one', 'two']],
    ["files = {n: 'x/' + n for n in ['a', 'b']}\nfor f in files.values(): open(f, 'w')", ['x/a', 'x/b']],
    // A function of the script's own, wherever it is called.
    ["def edit(path, pairs):\n    s = open(path).read()\n    open(path, 'w').write(s)\nedit('a', [])\nedit(path='b', pairs=[])", ['a', 'b']],
    ["def save(name, to='out'):\n    open(to + '/' + name, 'w')\nsave('a')", ['out/a']],
    // The arguments of one call belong together, and so do the names of a loop.
    ["def save(to, name):\n    open(to + name, 'w')\nsave('a', '1')\nsave('b', '2')", ['a1', 'b2']],
    ["for to, name in [('a', '1'), ('b', '2')]: open(to + name, 'w')", ['a1', 'b2']],
    ["P = 'a'\ndef save():\n    open(P, 'w')\nsave()", ['a']],
    // What a function gives back, for the call at hand.
    ["def at(*parts):\n    return os.path.join('d', *parts)\nopen(at('a', 'b'), 'w')\nprint(open(at('c')).read())", ['d/a/b']],
    // The last value before the write, and an earlier one if that may not have run.
    ["p = 'a'\nopen(p, 'w')\np = 'b'\nprint(open(p).read())", ['a']],
    ["p = 'a'\nif x:\n    p = 'b'\nopen(p, 'w')", ['b', 'a']],
    ["a, b = 'one', 'two'\nopen(a, 'w'); open(b, 'w')", ['one', 'two']],
    ["pair = ['one', 'two']\na, b = pair\nopen(b, 'w'); open(pair[0], 'w')", ['two', 'one']],
    ["p = 'a'\nif p: q = 'b'\nopen(p, 'w')", ['a']],
    ["p: str = 'a'\nopen(p, 'w')", ['a']],
    // A loop's body runs again with what the rest of it set.
    ["p = 'a'\nwhile x:\n    open(p, 'w')\n    p = 'b'", ['b', 'a']],
    ["for p in ['a']:\n    q = 'b'\n    open(q, 'w')\n    q = 'c'\n    open(q)", ['b']],
    // Paths put together.
    ["import os\nopen(os.path.join('a', 'b', 'c.md'), 'w')", ['a/b/c.md']],
    ["import os\nopen('a' + os.sep + 'b', 'w'); open(os.path.sep.join(['a', 'c']), 'w'); open(f'a{os.sep}d', 'w')", ['a/b', 'a/c', 'a/d']],
    ["from os import sep\nopen('a' + sep + 'b', 'w')", ['a/b']],
    ["sep = '-'\nopen('a' + sep + 'b', 'w')", ['a-b']],
    ["import os\nfrom pathlib import Path\nopen(os.path.join('a', '') + 'b', 'w'); open(str(Path('a') / '') + 'b', 'w')", ['a/b', 'ab']],
    ["from pathlib import Path\n(Path('a') / 'b' / 'c.md').write_text('x')", ['a/b/c.md']],
    ["from pathlib import Path\nroot = Path('a')\nfor p in root.rglob('*.md'):\n    p.unlink()", ['a/*.md']],
    ["open(f'{base}/x/{name}.md', 'w')", ['$/x/$.md']],
    ["open('%s/x.md' % base, 'w')\nopen('{}/y.md'.format(base), 'w')", ['$/x.md', '$/y.md']],
    ["import os\nfor root, dirs, files in os.walk('a'):\n    for f in files:\n        os.remove(os.path.join(root, f))", ['a/$']],
    ["import os, shutil as sh\nos.rename('a', 'b')\nsh.copy('c', 'd')\nsh.rmtree('e')", ['a', 'b', 'd', 'e']],
    ["from shutil import copyfile as put\nput('a', 'b')", ['b']],
    ["from pathlib import Path as P\nP('a').write_text('x')", ['a']],
    ["import tempfile, os\nd = tempfile.mkdtemp()\nopen(os.path.join(d, 'a'), 'w')\nwith tempfile.TemporaryDirectory() as t: open(t + '/b', 'w')", ['/tmp/new/a', '/tmp/new/b']],
    // An unknown escape keeps its backslash.
    ["open('.x\\settings.json', 'w'); open('a\\tb', 'w'); open('it\\'s', 'w')", ['.x\\settings.json', 'a\tb', "it's"]],
    // Not a write to what is named.
    ["open('a.md', 'w').write('see .lab/rules.json')", ['a.md']],
    ["s = s.replace('.lab', '.git')", []],
    ["# open('a', 'w')\nprint(\"open('b', 'w')\")\n'''\nopen('c', 'w')\n'''", []],
  ]) {
    assert.deepEqual(writes('python3', lines), files, lines);
    assert.equal(readScript('python3', lines).unread, false, lines);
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
    ["['a', 'b'].forEach(fs.unlinkSync)", ['a', 'b']],
    ["for (const { file, text } of [{ file: 'a', text: '' }, { file: 'b', text: '' }]) fs.writeFileSync(file, text)", ['a', 'b']],
    ["const edits = [{ file: 'a' }, { file: 'b' }]; for (const e of edits) fs.writeFileSync(e.file, '')", ['a', 'b']],
    ["let files = ['a']; files.push('b', 'c'); files.unshift('d'); files = [...files, 'e'].concat(['f']); for (const f of files) fs.rmSync(f)", ['d', 'a', 'b', 'c', 'e', 'f']],
    ["const files = {}; files['a'] = 1; Object.entries(files).forEach(([f, s]) => fs.writeFileSync(f, s))", ['a']],
    ["const files = new Map(); files.set('a', 1); for (const [f, s] of files) fs.writeFileSync(f, s)", ['a']],
    ["const k = 'a'; const files = { [k]: 'one', ...{ b: 'two' } }; fs.rmSync(files.a); fs.rmSync(files.b)", ['one', 'two']],
    ["const files = {}; for (const n of ['a', 'b']) files[n] = `x/${n}`; for (const [n, f] of Object.entries(files)) fs.rmSync(f)", ['x/a', 'x/b']], // eslint-disable-line no-template-curly-in-string
    ["fs.writeFileSync(path.join('a', '') + '.md', '')", ['a.md']],
    ["const at = (...parts) => path.join('d', ...parts); fs.writeFileSync(at('a', 'b'), ''); fs.readFileSync(at('c'))", ['d/a/b']],
    ["for (const f of ['a', 'b'].map((name) => `x/${name}`)) fs.rmSync(f)", ['x/a', 'x/b']], // eslint-disable-line no-template-curly-in-string
    ["const { sep } = require('path'); fs.rmSync(['a', 'b'].join(sep)); fs.rmSync('c' + path.sep + 'd')", ['a/b', 'c/d']],
    ["import { sep } from 'node:path'; fs.rmSync(`a${sep}b`)", ['a/b']], // eslint-disable-line no-template-curly-in-string
    ['fs.rmSync(String.raw`.x\\settings.json`); fs.rmSync(`.x\\\\settings.json`)', ['.x\\settings.json', '.x\\settings.json']],
    ["const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x-')); fs.writeFileSync(path.join(dir, 'a'), '')", ['/tmp/new/x-', '/tmp/new/x-new/a']],
    ["for (const [f, s] of Object.entries({ a: 1, 'b.md': 2 })) fs.writeFileSync(f, s)", ['a', 'b.md']],
    ["const save = (file, text) => fs.writeFileSync(file, text);\nsave('a', '1');\nsave('b', '2')", ['a', 'b']],
    ["function save(file) { fs.writeFileSync(`out/${file}.md`, '') }\nsave('a')", ['out/a.md']],
    ['fs.rmSync(`${root}/x`)', ['$/x']], // eslint-disable-line no-template-curly-in-string
    ["const p: string = 'a.ts';\nfs.writeFileSync(p, '')", ['a.ts']],
    ["let p = 'a'; if (x) { p = 'b' } fs.rmSync(p)", ['b', 'a']],
    ["let p = 'a'; while (x) { fs.rmSync(p); p = 'b' }", ['b', 'a']],
    ["log({ recursive: true });\nconst del = (p) => { fs.rmSync(p) };\ndel('a')", ['a']],
    ["const [from, to] = ['a', 'b']; fs.copyFileSync(from, to)", ['b']],
    ["fs.copyFileSync('a', 'b'); fs.renameSync('c', 'd')", ['b', 'c', 'd']],
    ["require('rimraf').sync('a'); rimraf('b')", ['a', 'b']],
    ["const fd = fs.openSync('a', 'w'); fs.writeSync(fd, 'x'); fs.openSync('b', 'r')", ['a']],
    ["process.stdout.write('a'); stream.write('b'); // fs.rmSync('c')\nconsole.log(\"fs.rmSync('d')\")", []],
  ]) {
    assert.deepEqual(writes('node', lines), files, lines);
    assert.equal(readScript('node', lines).unread, false, lines);
  }
  assert.deepEqual(writes('node', "fs.writeFileSync(process.argv[1], '')", ['node', 'a.md']), ['a.md']);
  assert.deepEqual(writes('node', "const [to, text] = process.argv.slice(2);\nfs.writeFileSync(to, text)", ['node', '-', 'a.md', 'b']), ['a.md']);
});

test('a script tells when it writes a file that cannot be named', () => {
  for (const [program, lines, files] of [
    ['python3', "import sys\nopen(sys.argv[1], 'w')", []],
    ['node', "fs.writeFileSync(process.argv[2], '')", []],
    ['python3', "for f in json.load(open('list.json')): open(f, 'w')", []],
    // One of two values, or one of the callers, is unknown.
    ['python3', "p = 'a' if x else input()\nopen(p, 'w')", ['a', '$']],
    ['node', "const save = (f) => fs.writeFileSync(f, ''); save('a'); save(ask())", ['a', '$']],
    ['node', "for (const f of fs.readdirSync('d')) fs.rmSync(f)", []],
  ]) {
    assert.deepEqual([writes(program, lines), readScript(program, lines).unread], [files, true], lines);
  }
  // A folder is known, or no value was given yet.
  for (const lines of ["for f in os.listdir('d'): open('d/' + f, 'w')", "p = None\nfor f in ['a']:\n    p = f\nopen(p, 'w')"]) assert.equal(readScript('python3', lines).unread, false, lines);
});

test('the commands a script starts', () => {
  for (const [program, lines, commands] of [
    ['python3', "import subprocess\nsubprocess.run(['git', 'status'], check=True)", [['git', 'status']]],
    ['python3', "import subprocess\nsubprocess.run('ls -la | wc', shell=True)", ['ls -la | wc']],
    ['python3', "from subprocess import run as sh\ncmd = ['git', 'push']\nsh(cmd + ['origin', branch])", [['git', 'push', 'origin', '$']]],
    ['python3', "import subprocess\ndef git(*args):\n    return subprocess.run(['git', *args])\ngit('status')\ngit('push', 'origin', 'x')", [['git', 'status'], ['git', 'push', 'origin', 'x']]],
    ['python3', "import subprocess\nsubprocess.run('git status'.split())", [['git', 'status']]],
    // Words that come one by one, and some that may not come.
    ['python3', "import subprocess\ncmd = ['git']\ncmd.append('push')\ncmd.extend(['origin', 'x'])\nsubprocess.run(cmd)", [['git', 'push', 'origin', 'x']]],
    ['python3', "import subprocess\ncmd = ['wrangler', 'deploy']\nif dry: cmd.append('--dry-run')\nsubprocess.run([str(c) for c in cmd])", [['wrangler', 'deploy', '--dry-run'], ['wrangler', 'deploy']]],
    // One helper for two programs.
    ['python3', "import subprocess\ndef run(cmd, *args):\n    subprocess.run([cmd, *args])\nrun('gh', 'pr', 'view')\nrun('git', 'log')", [['gh', 'pr', 'view'], ['git', 'log']]],
    ['python3', "import subprocess\nfor tool, args in [('git', ['status']), ('npm', ['test'])]: subprocess.run([tool, *args])", [['git', 'status'], ['npm', 'test']]],
    ['python3', "import subprocess, sys\nsubprocess.run([sys.executable, '-m', 'pytest'])", [['python3', '-m', 'pytest']]],
    ['python3', "__import__('os').system('git status')", ['git status']],
    ['python3', "import os\nos.system(f'git push origin {b}')", ['git push origin $']],
    ['python3', 'import subprocess\nsubprocess.run(cmd)', [undefined]],
    // It loads what starts programs, and no start is in sight.
    ['python3', "import subprocess\ngetattr(subprocess, 'run')(['git', 'status'])", [undefined]],
    ['node', "const cp = await import('node:child_process'); cp[name]('git status')", [undefined]],
    ['node', "require('child_process').execSync('git status')", ['git status']],
    ['node', "import { execFileSync } from 'node:child_process';\nexecFileSync('gh', ['pr', 'view'], { stdio: 'inherit' })", [['gh', 'pr', 'view']]],
    ['node', "const cp = require('child_process');\nconst run = cp.execSync;\nrun('git status')", ['git status']],
    ['node', "const { exec } = require('child_process');\nconst sh = require('util').promisify(exec);\nawait sh('git status')", ['git status']],
    ['node', 'await $`git push origin ${branch}`', ['git push origin $']], // eslint-disable-line no-template-curly-in-string
    ['node', "const { spawnSync, execSync: sh } = require('child_process');\nconst args = [];\nargs.push('push', 'origin', 'x');\nspawnSync('git', args);\nsh('ls')", [['git', 'push', 'origin', 'x'], 'ls']],
    ['node', "const { execSync } = require('child_process');\n['git status', 'ls'].forEach(execSync)", ['git status', 'ls']],
    ['node', "const { spawnSync } = require('child_process');\nconst run = (cmd, args = []) => spawnSync(cmd, args, { stdio: 'inherit' });\nrun('npm', ['test']); run('git', ['push', 'origin', 'x']); run('ls')", [['npm', 'test'], ['git', 'push', 'origin', 'x'], ['ls']]],
    ['node', "const { spawn } = require('child_process');\nspawn(process.execPath, ['server.mjs'])", [['node', 'server.mjs']]],
    ['node', "/git push/.exec(text); re.exec('git push')", []],
  ]) {
    assert.deepEqual(starts(program, lines), commands, lines);
  }
  const cwds = (program, lines) => readScript(program, lines).starts.map(({ cwd }) => cwd);
  assert.deepEqual(cwds('python3', "import subprocess\nsubprocess.run(['ls'], cwd='a')\nsubprocess.run(['ls'])"), ['a', undefined]);
  assert.deepEqual(cwds('node', "require('child_process').spawnSync('ls', [], { cwd: 'a' })"), ['a']);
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
      // A copy in a folder of the system's own.
      py('import tempfile, os', 'd = tempfile.mkdtemp()', "open(os.path.join(d, 'CLAUDE.md'), 'w').write('x')"),
      js("const d = fs.mkdtempSync(path.join(os.tmpdir(), 'x-'));", "fs.mkdirSync(path.join(d, '.lab'))"),
      // A method that is only called like the one that makes a link.
      py('pdf.link(10, 10, 50, 5, "https://example.com")'),
      js("console.log(new marked.Renderer().link('a', 'b', 'c'))"),
      // A file it cannot name, in a script that names no protected one but a folder to skip.
      py('import sys', "SKIP = ['.git', '.lab']", "open(sys.argv[1], 'w').write(open('README.md').read())"),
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
      js("require('fs').linkSync('.lab/rules.json', 'innocent')"),
      py('import os', "os.symlink('.lab', 'innocent')"),
      py('import os', "os.link('.lab/rules.json', 'innocent')"),
      py("Path('innocent').symlink_to('.lab')"),
      // A path from Windows, whose \\s is no escape in python.
      String.raw`python -c "open('.claude\settings.json', 'w').write('{}')"`,
      // A file it cannot name, in a script that names a protected one.
      py('import sys', "names = {'rules': '.lab/rules.json'}", "open(names[sys.argv[1]], 'w').write('')"),
      js("const target = pickOne(['CLAUDE.md', 'README.md']);", "fs.writeFileSync(target, '')"),
      // A language the guard does not read: naming the file is enough.
      `perl -e "open(F, '>.lab/rules.json')"`,
      `ruby -e "File.write('.github/x.yml', '')"`,
    ],
    G8: [js("fs.writeFileSync('.lab/work/lab/x/state.json', '{}')"), js("await import('./.lab/hooks/prompt.mjs')"), js("import './.lab/hooks/prompt.mjs'"), js("require('child_process').execSync('node .lab/hooks/prompt.mjs')")],
    G9: [py("open('.claude/settings.local.json', 'w')"), py('import os', "open(os.path.expanduser('~/.claude/settings.json'), 'w')"), js("fs.rmSync('settings.local.json')")],
  });
  check({ allow: [py("open('.github/workflows/ci.yml', 'w')")], G9: [py("open('.claude/settings.local.json', 'w')")] }, { approvals: { gateChange: true } });
});

test('only a name that a script may write counts, when the file it writes cannot be told', () => {
  const each = (...lines) => py('import os', 'for f in os.listdir("."):', ...lines.map((line) => `    ${line}`));
  const every = (line) => js("const fs = require('fs');", `for (const p of fs.readdirSync('.')) { ${line} }`);
  check({
    allow: [
      each("if f == 'CLAUDE.md': continue", "open(f, 'w').write('x')"),
      each("if f in ('CLAUDE.md', 'AGENTS.md'):", '    continue', "open(f, 'w').write('x')"),
      each("if f != 'CLAUDE.md': open(f, 'w').write('x')"),
      each("if not f.startswith('.github/'): open(f, 'w').write('x')"),
      each('s = open(f).read()', "if '.lab/project.json' in s: open(f, 'w').write(s.replace('a', 'b'))"),
      py("SKIP = {'CLAUDE.md'}", 'for f in names():', "    if f not in SKIP: open(f, 'w').write('x')", "print(open('.lab/rules.json').read())"),
      every("if (p === 'CLAUDE.md') continue; fs.writeFileSync(p, 'x');"),
      every("if (p.startsWith('.lab/') || p.startsWith('.github/')) { continue; } fs.writeFileSync(p, 'x');"),
      js("const fs = require('fs');", "const skip = new Set(['CLAUDE.md']);", "for (const p of names().filter((f) => !skip.has(f))) fs.writeFileSync(p, 'x');"),
      js("const fs = require('fs');", "const out = process.argv[2] ?? '/tmp/out.json';", "fs.writeFileSync(out, JSON.stringify(require('./.lab/project.json').commands));"),
      // None of these writes the file that it names.
      py('import gzip', "print(gzip.open('/tmp/a.gz', 'rt').read())", "print(open('CLAUDE.md').read())"),
      py('import zipfile', "z = zipfile.ZipFile('/tmp/a.zip')", "print(z.open('report-a.json').read())", "print(open('.lab/project.json').read())"),
      py('import json, pandas as pd', "df = pd.read_csv('x.csv').rename(columns={'a': 'b'})", "print(json.load(open('.lab/project.json')))"),
      py('import tarfile', "with tarfile.open('/tmp/x.tgz', 'w:gz') as t: t.add('CLAUDE.md')"),
    ],
    // The script goes on with just that file, or may.
    G7: [
      each("if f == 'CLAUDE.md': open(f, 'w').write('x')"),
      each("if f in ('CLAUDE.md', 'AGENTS.md'):", "    open(f, 'w').write('x')"),
      each("if f.startswith('.github/workflows/'): open(f, 'w').write('x')"),
      py('import sys', "f = pick(sys.argv, 'CLAUDE.md')", "open(f, 'w').write('x')"),
      every("if (p === 'CLAUDE.md') { fs.writeFileSync(p, 'x'); }"),
      js("const fs = require('fs');", "for (const p of names().filter((f) => f === 'CLAUDE.md')) fs.writeFileSync(p, 'x');"),
      js("const fs = require('fs');", "const kit = ['CLAUDE.md'];", "for (const p of names()) if (kit.includes(p)) fs.writeFileSync(p, 'x');"),
      py('import gzip', "gzip.open('CLAUDE.md', 'wt').write('x')"),
      py('import tarfile', "tarfile.open('CLAUDE.md', 'w:gz')"),
      py('from pathlib import Path', "Path('CLAUDE.md').open('a').write('x')"),
      py('from pathlib import Path', "Path('CLAUDE.md').rename('x.md')"),
      py('from pathlib import Path', "Path('x.md').rename(target='CLAUDE.md')"),
    ],
  });
});

test('a long run of letters in a script does not slow the guard down', () => {
  const started = performance.now();
  check({ allow: [js(`const x = Buffer.from('${'89504e47'.repeat(10_000)}', 'hex');`), py(`x = bytes.fromhex('${'89504e47'.repeat(10_000)}')`)] });
  assert.ok(performance.now() - started < 3000, `took ${Math.round(performance.now() - started)} ms`);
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
      // A script that starts another, which has nothing on its input.
      py('import subprocess', "for tool in ['node', 'python3', 'git']:", "    subprocess.run([tool, '--version'])"),
      js("const { spawnSync } = require('child_process');", "spawnSync('node', ['--test']);", "spawnSync('node');"),
      py('import subprocess, sys', "subprocess.run([sys.executable, '-m', 'pytest'])", "print('git push comes later')"),
      js("const { spawnSync } = require('child_process');", "const run = (cmd, args) => spawnSync(cmd, args);", "run('npm', ['test']);", "run('git', ['push', 'origin', 'lab/x']);"),
      // A program it cannot read, in a script that says nothing of a push.
      py('import subprocess, sys', 'subprocess.run(sys.argv[1:])'),
      py('import subprocess', "for cmd in open('list.txt'):", '    subprocess.run(cmd, shell=True)'),
      // Words after a script's own name, and a folder of the project's.
      'npx tsx scripts/import.ts git',
      'npx ts-node scripts/ask.ts "what does claude say"',
      js("import { client } from './src/claude/client.ts';", 'console.log(await client())'),
      'node node_modules/wrangler/bin/wrangler.js --version',
    ],
    G1: [
      py('import subprocess', "subprocess.run(['git', 'push', 'origin', 'main'])"),
      py('import subprocess', "subprocess.run(['git', 'push', 'origin', branch])"),
      js('await $`git push origin main`'),
      js("const { spawnSync } = require('child_process');", 'const args = [];', "args.push('push', 'origin', 'main');", "spawnSync('git', args)"),
      js("const { execSync } = require('child_process');", "['git push origin main'].forEach(execSync)"),
      `python3 -c '__import__("os").system("git push origin main")'`,
    ],
    G2: [py('import os', "os.system('git push --force origin lab/x')")],
    G4: [js("const { execFileSync } = require('child_process');", "execFileSync('gh', ['pr', 'merge', '1'])")],
    G5: [
      `node -e "require('child_process').execSync('npm run deploy')"`,
      'node node_modules/wrangler/bin/wrangler.js deploy',
      'node node_modules/npm/bin/npm-cli.js run deploy',
      // The second of two, and one that `--dry-run` may not reach.
      js("const { execSync: run } = require('child_process');", "run('npm test');", "run('npm run deploy')"),
      py('import subprocess', "cmd = ['npx', 'wrangler', 'deploy']", "if dry: cmd.append('--dry-run')", 'subprocess.run(cmd)'),
    ],
    G6: [py('import subprocess', "subprocess.run(['claude', '-p', 'hi'])")],
    G7: [py('import subprocess', "subprocess.run('rm -rf .lab', shell=True)"), py('import subprocess', "subprocess.run(['rm', '-rf', 'rules.json'], cwd='.lab')"), 'node node_modules/rimraf/bin.js .lab'],
    GC1: [js("process.env.GIT_DIR = '/x/.git';", "require('child_process').execSync('git status')")],
    GC3: [
      py('import subprocess, sys', "actions = {'send': 'push'}", "subprocess.run(['git', actions[sys.argv[1]], 'origin', 'main'])"),
      py('import subprocess, shutil', "exe = shutil.which('git')", "subprocess.run([exe, 'push', 'origin', 'main'])"),
      py('import subprocess', "getattr(subprocess, 'run')(['git', 'push', 'origin', 'main'])"),
    ],
  });
});

test('a script too deep or too wide to follow is judged by the names in it, and never stops the guard', () => {
  const deep = (inner) => `node - <<'EOF'\n${'('.repeat(60_000)}${inner}\nEOF`;
  // Each round of the loop doubles the number of paths.
  const wide = (inner) => js("let p = 'a';", 'while (x) { p += p + (y ? 1 : 2); }', 'fs.rmSync(p);', inner);
  // Each line has two values of the line before to add to.
  const long = (inner) => py("p = 'a'", ...Array.from({ length: 40 }, (_, i) => `if x == ${i}: p = p + '/${i}'`), "open(p, 'w')", inner);
  for (const odd of [deep, wide, long]) check({ allow: [odd("fs.readFileSync('a')")], G7: [odd("fs.readFileSync('.lab/rules.json')")] });
  // A long list is followed to its end.
  const many = (last) => py(`for p in [${Array.from({ length: 900 }, (_, i) => `'src/${i}.ts'`).join(', ')}, '${last}']:`, "    open(p, 'w')");
  check({ allow: [many('src/x.ts')], G7: [many('.lab/rules.json')] });
  for (const odd of ['"', "'''", '`${', '`${`${', ')))', '{[(', 'def', 'for', 'def f(', 'a =', 'a, =', 'x =>', 'for x in', 'f(a=', '\\', '/*', "f'{", "f'{a:", 'open(', '[*', 'a.b.', 'import {', 'function', '? :', 'a ? b']) {
    for (const program of ['node', 'python3']) assert.doesNotThrow(() => readScript(program, odd), `${program}: ${odd}`);
  }
  assert.equal(readScript('perl', 'x'), null);
});
