// Scripts for node and python (PROTOCOL.md section 12): inline code (`node -e`, `python -c`)
// and scripts on their input. readScript() tells which files such a script writes and which
// commands it starts, so that one which only reads a protected file, or names git in a
// comment, passes. It runs nothing: script-values.mjs follows the values through the text,
// and readScript() says where it could not.

import { BEFORE_VALUE, makeParser, readTokens, UNKNOWN } from './script-parser.mjs';
import { makeReader } from './script-values.mjs';

const NODE = /^(node|deno|bun|tsx|ts-node|vite-node|zx)$/;
const PYTHON = /^(python[\d.]*|py)$/;

// Calls that change files, by the module they come from: which arguments name the files.
const WRITES = {
  js: {
    fs: {
      writeFile: [0], appendFile: [0], createWriteStream: [0], truncate: [0], mkdir: [0], mkdtemp: [0], rm: [0], rmdir: [0], unlink: [0], chmod: [0],
      chown: [0], utimes: [0], copyFile: [1], cp: [1], rename: [0, 1],
      // fs-extra and Deno
      outputFile: [0], outputJson: [0], outputJSON: [0], writeJson: [0], writeJSON: [0], ensureDir: [0], ensureFile: [0], emptyDir: [0], remove: [0],
      move: [0, 1], copy: [1], writeTextFile: [0],
    },
    bun: { write: [0] },
    rimraf: { rimraf: [0], sync: [0] },
  },
  python: {
    os: {
      remove: [0], unlink: [0], rmdir: [0], removedirs: [0], mkdir: [0], makedirs: [0], rename: [0, 1], renames: [0, 1], replace: [0, 1],
      truncate: [0], chmod: [0], chown: [0], utime: [0],
    },
    shutil: { rmtree: [0], move: [0, 1], copy: [1], copy2: [1], copyfile: [1], copytree: [1], unpack_archive: [1], make_archive: [0] },
  },
};
// Methods of a pathlib path that change the file it names.
const PATH_WRITES = /^(write_text|write_bytes|touch|unlink|mkdir|rmdir|rename|replace|chmod)$/;
const LINKS = /^(symlink|link|symlink_to|hardlink_to)(Sync)?$/;
// Calls that start a program. They take a command line, or its name and a list, or either;
// `other` is one whose words this module does not read.
const STARTS = {
  js: {
    child: { exec: 'line', execaCommand: 'line', $: 'line', execFile: 'list', spawn: 'list', execa: 'list', fork: 'other' },
    fs: { Command: 'other' }, // Deno
    bun: { spawn: 'other', $: 'line' },
  },
  python: {
    subprocess: { run: 'either', call: 'either', check_call: 'either', check_output: 'either', Popen: 'either', getoutput: 'line', getstatusoutput: 'line' },
    os: Object.fromEntries([['system', 'line'], ['popen', 'line'], ...['execv', 'execvp', 'execl', 'execlp', 'spawnv', 'spawnvp', 'spawnl', 'spawnlp', 'posix_spawn', 'posix_spawnp'].map((name) => [name, 'other'])]),
    pty: { spawn: 'either' },
    asyncio: { create_subprocess_shell: 'line', create_subprocess_exec: 'other' },
  },
};
// The modules whose calls matter here, and names that stand for one without an import.
const MODULES = {
  js: { fs: 'fs', 'fs/promises': 'fs', 'fs-extra': 'fs', child_process: 'child', execa: 'child', zx: 'child', 'cross-spawn': 'child', rimraf: 'rimraf', path: 'path', 'path/posix': 'path' },
  python: { os: 'os', shutil: 'shutil', subprocess: 'subprocess', pty: 'pty', asyncio: 'asyncio', 'os.path': 'path', posixpath: 'path', pathlib: 'path', io: 'open', codecs: 'open' },
};
const GLOBALS = { js: { fsp: 'fs', promises: 'fs', Deno: 'fs', Bun: 'bun', cp: 'child' }, python: {} };
// Bare names that mean one thing, even when the import is not in sight.
const PLAIN = {
  js: { execSync: 'child', execFileSync: 'child', spawnSync: 'child', execa: 'child', $: 'child', rimraf: 'rimraf' },
  python: { rmtree: 'shutil', copytree: 'shutil', copyfile: 'shutil', makedirs: 'os', Popen: 'subprocess', check_output: 'subprocess', check_call: 'subprocess' },
};
const plainModule = (language) => (name) => (Object.hasOwn(PLAIN[language], name) ? PLAIN[language][name] : language === 'js' && /Sync$/.test(name) ? 'fs' : undefined);
// The modules that a script loads to start programs.
const STARTERS = /^(node:)?child_process$|^(subprocess|pty)$/;

// A mode that opens a file to write: `w`, `r+`, `wt`, `ab`, or `w:gz` for an archive.
const WRITE_MODE = /^(?=.*[wax+])([rwax][bts+xU]{0,3}|[bt][rwax][+bt]{0,2}|[wax][:|]\w*)$/;
// Calls whose words name no file that the script writes: they compare, look for, print or
// read. The second list is of those on a text, a list or a path itself.
const ASIDE =
  /^(includes|has|indexOf|lastIndexOf|starts_?with|ends_?with|startsWith|endsWith|removeprefix|removesuffix|match|fullmatch|search|findall|finditer|fnmatch|fnmatchcase|test|equal|replace|replaceAll|sub|subn|split|count|index|r?find|print|log|info|warn|error|debug|require|import|(?:readFile|exists|access|l?stat|readdir)(?:Sync)?|createReadStream|isfile|isdir|listdir|getsize|getmtime)$/;
const LOOKS = /^(includes|has|indexOf|lastIndexOf|some|every|index|count|startsWith|endsWith|startswith|endswith|read|read_text|read_bytes|exists|is_file|is_dir|stat)$/;
const COMPARES = ['==', '===', '!=', '!=='];

// Tests of a name, after which a script may go on with just the file of that name.
const PICKS = /^(starts_?with|ends_?with|startsWith|endsWith|includes|has)$/;

// The texts of a script that may name a file it writes: all but those it only looks at, as
// in `if f == 'CLAUDE.md': continue`, `open('CLAUDE.md').read()`, or a list to skip.
function possibleNames(tokens, { is, isName, closeOf }) {
  const uses = Map.groupBy(tokens.keys().filter((i) => isName(i) && !is(i - 1, '.')), (i) => tokens[i].value);
  // True for the `in` that asks, and not for the one of a loop.
  const asks = (i) => {
    let k = i - 1;
    while (is(k, ',', '(', ')', '[', ']', '.') || (isName(k) && !/^(for|if|elif|while|and|or|not|in|is|else|return|assert|lambda)$/.test(tokens[k].value))) k -= 1;
    return isName(i, 'in') && !isName(k, 'for');
  };
  // True when a token that stands in the bracket at `open`, and in none inside it, passes.
  const holds = (open, passes) => {
    for (let i = open + 1; i < closeOf(open); i += 1) if (tokens[i].up === open && passes(i)) return true;
    return false;
  };
  const isWriteMode = (open) => holds(open, (i) => tokens[i].type === 'text' && WRITE_MODE.test(tokens[i].value));
  // True when the script goes on with the name it asks for at token `k`: `if f == 'CLAUDE.md':
  // write(f)`, and neither `if f == 'CLAUDE.md': continue` nor `if not f.startswith('.lab')`.
  function isPicked(k) {
    let first = k;
    while (is(first - 1, '.')) first -= 2;
    if (is(first - 1, '!') || isName(first - 1, 'not')) return false;
    const { up } = tokens[k];
    if (is(up, '(') && isName(up - 1, 'filter')) return true;
    let end = is(up, '(') && isName(up - 1, 'if') ? closeOf(up) : -1;
    if (end < 0) {
      let i = k;
      while (i > up && tokens[i].type !== 'line' && !isName(i, 'if', 'elif')) i -= 1;
      if (!isName(i, 'if', 'elif')) return false;
      end = k;
      while (end < closeOf(up) && !(is(end, ':') && tokens[end].up === up)) end += 1;
    }
    end += 1;
    while (tokens[end]?.type === 'line' || is(end, '{')) end += 1;
    return !isName(end, 'continue', 'return', 'break', 'raise', 'throw', 'pass');
  }
  const asideNames = new Map();
  // True when the script only looks at the value that stands from token `from` to `to`.
  function isAside(from, to) {
    const before = from - (isName(from - 1, 'new') ? 2 : 1);
    const sign = [before, to + 1].find((i) => is(i, ...COMPARES));
    if (sign !== undefined) return tokens[sign].value.startsWith('!') || !isPicked(from);
    if (isName(before, 'case') || asks(to + 1) || (isName(to + 1, 'not') && asks(to + 2))) return true;
    if (asks(before)) return isName(before - 1, 'not') || !isPicked(from);
    if (is(to + 1, '.') && is(to + 3, '(')) {
      const method = tokens[to + 2].value;
      return LOOKS.test(method) ? !(PICKS.test(method) && isPicked(from)) : method === 'open' && !isWriteMode(to + 3);
    }
    if (is(before, '=') && isName(before - 1)) {
      const name = tokens[before - 1].value;
      // While its own uses are looked at, a name that leads back to itself is no reason to count.
      if (!asideNames.has(name)) {
        asideNames.set(name, true);
        asideNames.set(name, uses.get(name)?.every((i) => i === before - 1 || is(i + 1, '=') || isAside(i, i)) ?? false);
      }
      return asideNames.get(name);
    }
    const open = tokens[from].up;
    if (open < 0) return false;
    if (!is(open, '(') || !isName(open - 1) || BEFORE_VALUE.test(tokens[open - 1].value)) return isAside(open, closeOf(open));
    const callee = tokens[open - 1].value;
    if (callee === 'open') return !isWriteMode(open);
    // With one word, `replace` is what moves a file.
    if (callee === 'replace') return holds(open, (i) => is(i, ','));
    if (ASIDE.test(callee)) return !(/with$/i.test(callee) && isPicked(open - 1));
    return /^(Set|set|frozenset|tuple|list|Path|PurePath)$/.test(callee) && isAside(open - 1, closeOf(open));
  }
  return tokens.flatMap(({ type, value }, i) => (type === 'text' && !isAside(i, i) ? [value] : []));
}

// The names a script gives to modules, and to what it takes from them.
function readImports(text, language) {
  const known = MODULES[language];
  const modules = new Map(Object.entries({ ...known, ...GLOBALS[language] }));
  const taken = new Map();
  const take = (names, module) => {
    for (const one of names.replace(/[()]/g, '').split(',')) {
      const [name, alias] = one.trim().split(/\s*(?:\bas\b|:)\s*/);
      if (known[module] && /^[\w$]+$/.test(name)) taken.set(alias ?? name, { module: known[module], name });
    }
  };
  if (language === 'python') {
    for (const [, module, names] of text.matchAll(/\bfrom\s+([\w.]+)\s+import\s+(\([^)]*\)|[^\n;#]+)/g)) take(names, module);
    for (const [, module, alias] of text.matchAll(/(?:\bimport|,)\s+([\w.]+)\s+as\s+(\w+)/g)) if (known[module]) modules.set(alias, known[module]);
    return { modules, taken };
  }
  const from = String.raw`\s*(?:from|=\s*(?:await\s+)?(?:import|require)\s*\()\s*['"](?:node:)?([\w/-]+)['"]`;
  for (const [, names, module] of text.matchAll(new RegExp(String.raw`\{([^{}]*)\}${from}`, 'g'))) take(names, module);
  for (const [, alias, module] of text.matchAll(new RegExp(String.raw`(?<![\w$])([\w$]+)${from}`, 'g'))) if (known[module]) modules.set(alias, known[module]);
  return { modules, taken };
}

// The commands that a call starts: {line} or {words}, or neither when it cannot be read, each
// with `cwd` when the call names the folder to start it in.
function startedBy(how, { args, named }, { strings, wordLists, tablesOf }) {
  const first = args[0] ?? named.args ?? UNKNOWN;
  const options = args.flatMap((one) => tablesOf(one));
  const folders = strings(named.cwd ?? options.find((one) => one.named.cwd)?.named.cwd)?.filter((folder) => !folder.includes('$')) ?? [];
  const inFolders = (starts) => (folders.length === 0 ? starts : starts.flatMap((start) => folders.map((cwd) => ({ ...start, cwd }))));
  if (how === 'other') return inFolders([{}]);
  if (how === 'list') {
    const lists = args[1] === undefined || tablesOf(args[1]).length > 0 ? [[]] : (wordLists(args[1]) ?? [['$']]);
    return inFolders((strings(first) ?? ['$']).flatMap((program) => lists.map((words) => (/\s/.test(program) ? { line: [program, ...words].join(' ') } : { words: [program, ...words] }))));
  }
  const lists = how === 'either' ? (wordLists(first)?.filter((words) => words.length > 0) ?? null) : null;
  return inFolders(lists?.map((words) => ({ words })) ?? strings(first)?.map((line) => ({ line })) ?? [{}]);
}

// Reads a script for node or python. Null for another language, and for a script with too
// many values to follow.
//   argv    the words given to the script, numbered as its own list numbers them
// Returns
//   writes  the paths it writes, moves or deletes
//   unread  true when it writes one of which the reader knows nothing
//   links   true when it creates a link
//   starts  the commands it starts: {line} or {words}, or neither when it cannot be read,
//           with the folder `cwd` to start it in if one is named
//   dirs    the folders it moves to
//   loads   the modules it loads
//   texts   every string in it
//   named   those that may name a file it writes
export function readScript(program, text, argv = []) {
  const python = PYTHON.test(program);
  if (!python && !NODE.test(program)) return null;
  const language = python ? 'python' : 'js';
  const tokens = readTokens(text, python);
  const parser = makeParser(tokens, python);
  const reader = makeReader(tokens, python, parser, { ...readImports(text, language), plain: plainModule(language) }, argv);
  const { functionOf, oneByOne } = reader;
  const strings = (node) => oneByOne(() => reader.strings(node));
  const found = { writes: [], unread: false, links: false, starts: [], dirs: [], loads: [], texts: tokens.filter(({ type }) => type === 'text').map(({ value }) => value), named: possibleNames(tokens, parser) };
  const write = (nodes) => {
    for (const node of nodes) {
      const paths = strings(node);
      if (paths === null || paths.some((path) => path.includes('$') && /^[$\\/]+$/.test(path))) found.unread = true;
      found.writes.push(...(paths ?? []));
    }
  };

  for (const call of parser.calls) {
    const { args, named } = call;
    const { module, name, of } = functionOf(call.of);
    if (name === undefined) continue;
    const base = python ? name : name.replace(/Sync$/, '');
    const writes = WRITES[language][module];
    const starts = STARTS[language][module];
    if (starts && Object.hasOwn(starts, base)) found.starts.push(...oneByOne(() => startedBy(starts[base], call, reader)));
    else if (writes && Object.hasOwn(writes, base)) write(writes[base].map((n) => args[n]));
    // `link` alone is a method of much else: pdf.link(...).
    if (LINKS.test(name) && (module || (of && name !== 'link'))) found.links = true;
    if (name === 'chdir') found.dirs.push(...(strings(args[0]) ?? []));
    if (!python && /^(require|import|from)$/.test(name) && of === undefined) found.loads.push(...(strings(args[0]) ?? []));
    if (python && of && module === undefined && PATH_WRITES.test(name)) {
      // Path(a).rename(b), and not the columns of a table or a part of a text.
      const target = args.length === 1 && Object.keys(named).length === 0 ? args[0] : named.target;
      if (!/^re/.test(name)) write([of]);
      else if (target !== undefined) write([of, target]);
    }
    if (base === 'open' && module !== 'os') {
      // open(path, 'w'), fs.openSync(path, 'w'), gzip.open(path, 'wt'), Path(path).open('w')
      const isWrite = (mode) => (strings(mode ?? named.mode) ?? []).some((one) => WRITE_MODE.test(one));
      if (args.length > 0 && isWrite(args[1])) write([args[0]]);
      else if (of !== undefined && !module && isWrite(args[0])) write([of]);
    }
  }
  if (found.starts.length === 0 && tokens.some(({ value }) => STARTERS.test(value))) found.starts.push({});
  return reader.isLost() ? null : found;
}
