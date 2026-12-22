// Scripts for node and python (PROTOCOL.md section 12): inline code (`node -e`, `python -c`)
// and scripts on their input. readScript() tells which files such a script writes and which
// commands it starts, so that one which only reads a protected file, or names git in a
// comment, passes.
//
// It runs nothing. It follows plain values through the text: strings, variables set to
// them, `join` and its like, loops over a list, and what the script gives its own
// functions. A `$` stands for a part it cannot follow, as in `$/rules.json`, and a path of
// which it knows nothing is left out.

import { BEFORE_VALUE, makeParser, readTokens, UNKNOWN } from './script-parser.mjs';

const NODE = /^(node|deno|bun|tsx|ts-node|vite-node|zx)$/;
const PYTHON = /^(python[\d.]*|py)$/;

// Calls that change files, by the module they come from: which arguments name the files.
const WRITES = {
  js: {
    fs: {
      writeFile: [0], appendFile: [0], createWriteStream: [0], truncate: [0], mkdir: [0], rm: [0], rmdir: [0], unlink: [0], chmod: [0], chown: [0],
      utimes: [0], copyFile: [1], cp: [1], rename: [0, 1],
      // fs-extra, Deno and Bun
      outputFile: [0], outputJson: [0], outputJSON: [0], writeJson: [0], writeJSON: [0], ensureDir: [0], ensureFile: [0], emptyDir: [0], remove: [0],
      move: [0, 1], copy: [1], writeTextFile: [0], write: [0],
    },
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
    fs: { Command: 'other', spawn: 'other', $: 'line' }, // Deno and Bun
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
  python: { os: 'os', shutil: 'shutil', subprocess: 'subprocess', pty: 'pty', asyncio: 'asyncio', 'os.path': 'path', posixpath: 'path', io: 'open', codecs: 'open' },
};
const GLOBALS = { js: { fsp: 'fs', promises: 'fs', Deno: 'fs', Bun: 'fs', cp: 'child' }, python: {} };
// Bare names that mean one thing, even when the import is not in sight.
const PLAIN = {
  js: { execSync: 'child', execFileSync: 'child', spawnSync: 'child', execa: 'child', $: 'child', rimraf: 'rimraf' },
  python: { rmtree: 'shutil', copytree: 'shutil', copyfile: 'shutil', makedirs: 'os', Popen: 'subprocess', check_output: 'subprocess', check_call: 'subprocess' },
};

const MOST = 1000; // the most values one expression may have
const DEEPEST = 24; // the most steps from a name to its value
const ENOUGH = 50_000; // the most steps for one script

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
  for (const [, alias, module] of text.matchAll(new RegExp(String.raw`([\w$]+)${from}`, 'g'))) if (known[module]) modules.set(alias, known[module]);
  return { modules, taken };
}

// ---- Values

const isAbsolute = (path) => /^(?:[\\/~]|[a-z]:)/i.test(path);
const joinPath = (left, right) => (isAbsolute(right) || left === '' || left === '.' ? right : `${left.replace(/[\\/]+$/, '')}/${right}`);
const folderOf = (path) => (/[\\/]/.test(path) ? path.replace(/[\\/]+[^\\/]*[\\/]*$/, '') || '/' : '.');

// Adds an item to the list that a map holds for a key.
const addTo = (map, key, item) => (map.get(key) ?? map.set(key, []).get(key)).push(item);

// Tells for a token the innermost of the spans {from, to} it stands in; `around` leads from
// one span to the next.
function innermost(spans) {
  const at = [];
  for (const span of spans.toSorted((a, b) => a.from - b.from)) {
    span.around = at[span.from];
    at.fill(span, span.from, span.to);
    for (let i = at.length; i < span.to; i += 1) at.push(i < span.from ? undefined : span);
  }
  return (i) => at[i];
}

// Where each name gets a value: {from, to} the tokens where it holds, `block` the end of
// the block that sets it, and what it is: {node}, the items of a list {items, part}, or a
// function's parameter {parameter, index, of}.
function readBindings(tokens, python, parser) {
  const { calls, functions, is, isName, closeOf, past, primary, expression, parametersAt } = parser;
  const bindings = new Map();
  const loops = [];
  // Python: the indentation of each token's line, and the end of the block it stands in.
  const indents = [];
  tokens.forEach((token, i) => indents.push(token.type === 'line' ? token.indent : (indents[i - 1] ?? 0)));
  const dedent = (i, deeper) => {
    let k = i;
    while (k < tokens.length && !(tokens[k].type === 'line' && tokens[k].indent < deeper)) k += 1;
    return k;
  };
  const blockEnd = (i) => {
    if (python) return indents[i] === 0 ? tokens.length : dedent(i, indents[i]);
    let k = tokens[i].up;
    while (k >= 0 && !is(k, '{')) k = tokens[k].up;
    return k < 0 ? tokens.length : closeOf(k);
  };
  if (python) {
    tokens.forEach((_, i) => {
      if (isName(i, 'def') && isName(i + 1)) functions.push({ name: tokens[i + 1].value, from: i, to: dedent(closeOf(i + 2), indents[i] + 1), parameters: parametersAt(i + 2) });
    });
  }
  // Reading every value once finds all calls and functions.
  tokens.forEach((token, i) => {
    const last = tokens[i - 1];
    const afterValue = last?.type === 'name' ? !BEFORE_VALUE.test(last.value) : last !== undefined && last.type !== 'line' && (last.type !== 'sign' || /^[)\]]$/.test(last.value));
    const starts = token.type === 'sign' ? is(i, '(', '[') && !afterValue : token.type !== 'line' && !is(i - 1, '.');
    if (starts) primary(i);
  });
  const functionAt = innermost(functions);
  const scopeEnd = (i) => functionAt(i)?.to ?? tokens.length;
  const bind = (name, i, from, to, value) => addTo(bindings, name, { from, to, block: blockEnd(i), ...value });

  const itemAt = (of, value) => ({ kind: 'index', of, index: { kind: 'number', value } });
  // The end of a loop in JavaScript: of its block, or of the one statement after its head.
  const bodyEnd = (i) => {
    let k = isName(i + 1, 'await') ? i + 2 : i + 1;
    if (is(k, '(')) k = past(k);
    return is(k, '{') ? closeOf(k) : expression(k).end;
  };
  // `for a, b in list`, `for (const [a, b] of list)`, and the `for` of a comprehension,
  // whose names hold before it too.
  const bindLoop = (i) => {
    let k = i + 1;
    const names = [];
    for (; k < i + 20 && !isName(k, 'in', 'of'); k += 1) if (isName(k) && !isName(k, 'const', 'let', 'var', 'await')) names.push(tokens[k].value);
    if (!isName(k, 'in', 'of')) return;
    const around = python ? tokens[i].up : -1;
    const [from, to] = around >= 0 ? [around, closeOf(around)] : [k, python ? scopeEnd(i) : blockEnd(i)];
    names.forEach((name, n) => bind(name, i, from, to, { items: expression(k + 1).node, part: names.length > 1 ? n : undefined }));
  };
  tokens.forEach((token, i) => {
    const declared = !python && isName(i - 1, 'const', 'let', 'var');
    if (declared && is(i, '[') && is(past(i), '=')) {
      // const [a, b] = list
      const { node, end } = expression(past(i) + 1);
      for (let k = i + 1, n = 0; k < closeOf(i); k = past(k)) {
        if (is(k, ',')) n += 1;
        else if (isName(k)) bind(tokens[k].value, i, end, blockEnd(i), { node: itemAt(node, n) });
      }
    }
    if (token.type !== 'name' || is(i - 1, '.')) return;
    if (token.value === 'for') bindLoop(i);
    if (/^(for|while|do)$/.test(token.value)) loops.push({ from: i, to: python ? dedent(i, indents[i] + 1) : bodyEnd(i) });
    if (!declared && token.up >= 0 && (python || !is(token.up, '{'))) return;
    let k = i + 1;
    const typed = is(k, ':') && (declared || (python && (i === 0 || tokens[i - 1].type === 'line')));
    if (typed) while (k < i + 24 && !is(k, '=', ';', ')', '}') && tokens[k]?.type !== 'line') k = past(k); // p: str = 'x'
    if (python && isName(i - 1, 'as')) bind(token.value, i, i, scopeEnd(i), { node: UNKNOWN });
    if (is(k, '+=')) {
      const { node, end } = expression(k + 1);
      bind(token.value, i, end, scopeEnd(i), { node: { kind: 'sum', left: { kind: 'name', name: token.value, at: i }, right: node } });
    }
    if (!is(k, '=')) return;
    while (isName(k + 1) && is(k + 2, '=')) k += 2; // a = b = 'x'
    const { node, end: valueEnd } = expression(k + 1);
    let end = valueEnd;
    if (node.kind === 'function') node.it.name ??= token.value;
    // a, b = 'x', 'y'
    const names = [token.value];
    for (let n = i; python && is(n - 1, ',') && isName(n - 2); n -= 2) names.unshift(tokens[n - 2].value);
    const values = [node];
    while (names.length > 1 && is(end, ',')) {
      const next = expression(end + 1);
      values.push(next.node);
      end = Math.max(next.end, end + 1);
    }
    const valueOf = (n) => (values.length < names.length ? itemAt(node, n) : values[n]);
    names.forEach((name, n) => bind(name, i, end, declared ? blockEnd(i) : scopeEnd(i), { node: valueOf(n) }));
  });
  for (const of of functions) of.parameters.forEach((parameter, index) => parameter.name && bind(parameter.name, of.from, of.from, of.to, { parameter, index, of }));
  // list.forEach((p) => ...)
  for (const call of calls) {
    const [given] = call.args;
    if (call.of.kind !== 'member' || given?.kind !== 'function' || !/^(forEach|map|flatMap|filter|some|every|find)$/.test(call.of.name)) continue;
    const name = given.it.parameters[0]?.name;
    if (name) bind(name, given.it.from, given.it.from + 0.5, given.it.to, { items: call.of.of });
  }
  return { bindings, functionAt, loopAt: innermost(loops) };
}

// Follows the values of a script's expressions. isLost() is true when there were too many to
// follow them all.
//   argv  the words given to the script, numbered as its own list numbers them
function makeReader(tokens, python, parser, { modules, taken }, argv) {
  const { bindings, functionAt, loopAt } = readBindings(tokens, python, parser);
  const callsOf = new Map();
  for (const call of parser.calls) if (call.of.kind === 'name') addTo(callsOf, call.of.name, call);
  const language = python ? 'python' : 'js';
  let steps = 0;
  let lost = false;
  const tired = (depth) => {
    if ((steps += 1) > ENOUGH) lost = true;
    return lost || depth > DEEPEST;
  };
  // Every item of one list with every item of the other.
  const pairs = (left, right, join) => {
    if (left.length * right.length > MOST) lost = true;
    return lost ? [] : left.flatMap((a) => right.map((b) => join(a, b)));
  };

  // The expressions that a name may stand for where token `i` is: the last one it was given
  // before, and each earlier one too if a block that may not run gave it.
  function meanings(name, i) {
    const all = bindings.get(name) ?? [];
    const inner = functionAt(i);
    let near = all.filter((one) => one.from <= i && i < one.to).sort((a, b) => b.from - a.from);
    // A name from outside a function has the value of the moment the function is called.
    if (near.length === 0 || (inner && near[0].from < inner.from)) near = all;
    else {
      const sure = near.findIndex((one) => one.block > i);
      if (sure >= 0) near = near.slice(0, sure + 1);
      // What the rest of a loop's body sets holds when the body runs again.
      let end = 0;
      for (let loop = loopAt(i); loop && !(sure >= 0 && near[sure].from > loop.from); loop = loop.around) end = loop.to;
      near.push(...all.filter((one) => one.node && one.from > i && one.from <= end));
    }
    return near.flatMap((one) => {
      if (one.node) return [one.node];
      if (one.items) return itemsOf(one.items).map((item) => (one.part === undefined ? item : (item.items?.[one.part] ?? UNKNOWN)));
      const { parameter, index, of } = one;
      const given = (callsOf.get(of.name) ?? []).filter((call) => !(of.from <= call.at && call.at < of.to));
      return given.map((call) => (parameter.rest ? { kind: 'list', items: call.args.slice(index) } : (call.args[index] ?? call.named[parameter.name] ?? parameter.value ?? UNKNOWN)));
    });
  }

  const tableOf = (node) => node.named ?? (node.kind === 'name' ? (meanings(node.name, node.at).find((one) => one.named)?.named ?? {}) : {});

  // The items of a list, as expressions: none when the list cannot be followed.
  function itemsOf(node, depth = 0) {
    if (tired(depth)) return [];
    const next = (one) => itemsOf(one, depth + 1);
    if (node.kind === 'list') return node.items.flatMap((item) => (item.kind === 'rest' ? next(item.of) : [item]));
    if (node.kind === 'object') return Object.keys(node.named).map((value) => ({ kind: 'text', value }));
    if (node.kind === 'name') return meanings(node.name, node.at).flatMap(next);
    if (node.kind === 'either') return node.of.flatMap(next);
    if (node.kind === 'sum') return [...next(node.left), ...next(node.right)];
    if (node.kind === 'member' && node.name === 'argv') return argv.map((value) => ({ kind: 'text', value }));
    if (node.kind === 'slice') return next(node.of).slice(node.from);
    if (node.kind === 'index') return next(pick(node, depth) ?? UNKNOWN);
    if (node.kind !== 'call') return [];
    const { args } = node;
    const name = node.of.name;
    const of = node.of.of;
    const first = args[0] ?? of ?? UNKNOWN;
    if (/^(sorted|list|set|tuple|reversed|Set|from|keys)$/.test(name)) return next(first);
    if (name === 'enumerate') return next(first).map((item) => ({ kind: 'list', items: [UNKNOWN, item] }));
    if (/^(entries|items|values)$/.test(name)) return Object.entries(tableOf(first)).map(([value, item]) => (name === 'values' ? item : { kind: 'list', items: [{ kind: 'text', value }, item] }));
    if (name === 'walk') return [{ kind: 'list', items: [first, UNKNOWN, UNKNOWN] }];
    if (/^(glob|iglob|rglob|globSync)$/.test(name)) return [of && moduleOf(of) === undefined && strings(of) ? { kind: 'path', parts: [of, first] } : first];
    if (/^(split|splitlines)$/.test(name) && of) {
      const glue = args[0] ? strings(args[0])?.[0] : undefined;
      return (strings(of) ?? []).flatMap((text) => text.split(glue || /\s+/)).filter(Boolean).map((value) => ({ kind: 'text', value }));
    }
    if (name === 'slice' && of) return next(of).slice(args[0]?.value ?? 0);
    return /^(filter|sort|reverse|concat|toSorted)$/.test(name) && of ? next(of) : [];
  }

  // The one item that `list[0]` or `table['key']` stands for.
  function pick({ of, index }, depth) {
    const key = index.kind === 'number' ? index.value : strings(index, depth + 1)?.[0];
    return typeof key === 'number' ? itemsOf(of, depth + 1).at(key) : /^(HOME|USERPROFILE)$/.test(key) ? { kind: 'text', value: '~' } : tableOf(of)[key];
  }

  // The module that the `x` of `x.y()` stands for, or undefined.
  function moduleOf(node) {
    if (node.kind === 'name') return modules.get(node.name);
    if (node.kind === 'member') return node.name === 'path' && moduleOf(node.of) === 'os' ? 'path' : node.name === 'promises' ? moduleOf(node.of) : undefined;
    if (node.kind === 'call' && /^(require|import)$/.test(node.of.name)) return modules.get((strings(node.args[0] ?? UNKNOWN)?.[0] ?? '').replace(/^node:/, ''));
    return undefined;
  }

  // What a call calls: {module, name}, and `of`, the value before its dot.
  function functionOf(node, depth = 0) {
    if (node.kind === 'member') return { module: moduleOf(node.of), name: node.name, of: node.of };
    if (node.kind === 'call' && node.of.name === 'promisify' && node.args[0]) return functionOf(node.args[0], depth + 1);
    if (node.kind !== 'name') return {};
    if (taken.has(node.name)) return taken.get(node.name);
    // const sh = promisify(exec); const run = cp.execSync
    const other = depth > 3 ? undefined : meanings(node.name, node.at).filter((one) => /^(name|member|call)$/.test(one.kind)).map((one) => functionOf(one, depth + 1)).find((one) => one.module);
    if (other) return other;
    const name = node.name;
    const plain = Object.hasOwn(PLAIN[language], name) ? PLAIN[language][name] : /Sync$/.test(name) ? 'fs' : undefined;
    return { module: modules.get(name) === 'rimraf' ? 'rimraf' : plain, name };
  }

  // The strings an expression may stand for, or null when nothing of it is known.
  function strings(node, depth = 0) {
    if (node === undefined || tired(depth)) return null;
    const next = (one) => strings(one, depth + 1);
    const any = (nodes) => {
      const all = nodes.map(next).filter((one) => one !== null);
      return all.length === 0 ? null : [...new Set(all.flat())];
    };
    const both = (left, right, join) => (left === null && right === null ? null : pairs(left ?? ['$'], right ?? ['$'], join));
    const each = (one, change) => next(one)?.map(change) ?? null;
    const paths = (nodes, join = joinPath) => nodes.map(next).reduce((left, right) => both(left, right, join));
    switch (node.kind) {
      case 'text':
        return [node.value];
      case 'name':
        return node.name === '__dirname' ? ['.'] : any(meanings(node.name, node.at));
      case 'either':
        return any(node.of);
      case 'sum':
        return both(next(node.left), next(node.right), (a, b) => a + b);
      case 'path':
        return paths(node.parts);
      case 'filled':
        return each(node.of, (text) => text.replace(/%(\(\w+\))?[-\d.]*\w/g, '$'));
      case 'member':
        return node.name === 'parent' ? each(node.of, folderOf) : /^(HOME|USERPROFILE)$/.test(node.name) ? ['~'] : null;
      case 'index':
        return next(pick(node, depth));
      case 'call':
        break;
      default:
        return null;
    }
    const { args } = node;
    const { module, name, of } = functionOf(node.of);
    if (name === 'join' && (module === 'path' || of === undefined)) return args.length === 0 ? null : paths(args, python ? joinPath : (a, b) => joinPath(a, b.replace(/^[\\/]+/, '')));
    if (name === 'join') {
      const glue = next(python ? of : args[0])?.[0] ?? ',';
      const items = itemsOf(python ? (args[0] ?? UNKNOWN) : of);
      return items.length === 0 ? null : paths(items, (a, b) => a + glue + b);
    }
    if (/^(Path|PurePath|PosixPath|cwd|getcwd)$/.test(name) || (name === 'resolve' && (module === 'path' || of === undefined))) return args.length === 0 ? ['.'] : paths(args);
    if (/^(homedir|home)$/.test(name)) return ['~'];
    if (/^(str|String|fspath|URL|fileURLToPath|normalize|normpath|abspath|realpath|realpathSync|expanduser)$/.test(name) && args[0]) return next(args[0]);
    if (name === 'dirname') return each(args[0], folderOf);
    if (of === undefined) return null;
    if (name === 'joinpath') return paths([of, ...args]);
    if (/^(toString|strip|trim|as_posix|absolute|resolve|expanduser)$/.test(name)) return next(of);
    if (name === 'with_name') return both(each(of, folderOf), next(args[0]), joinPath);
    if (name === 'with_suffix') return both(each(of, (path) => path.replace(/\.[^./\\]*$/, '')), next(args[0]), (a, b) => a + b);
    if (name === 'format') return each(of, (text) => text.replace(/\{[^}]*\}/g, '$'));
    if (name === 'replace' && args.length === 2) {
      const [from, to] = args.map((one) => next(one)?.[0]);
      return from === undefined || to === undefined ? null : each(of, (text) => (python ? text.replaceAll(from, to) : text.replace(from, () => to)));
    }
    return null;
  }

  // The lists of words that an expression may stand for, with `$` for each unknown one.
  // Null when it is no list.
  function wordLists(node, depth = 0) {
    if (tired(depth)) return null;
    if (node.kind === 'list') {
      const parts = node.items.map((item) => (item.kind === 'rest' ? (wordLists(item.of, depth + 1) ?? [['$']]) : (strings(item) ?? ['$']).map((word) => [word])));
      return parts.reduce((lists, part) => pairs(lists, part, (list, words) => [...list, ...words]), [[]]);
    }
    if (node.kind === 'sum') {
      const [left, right] = [wordLists(node.left, depth + 1), wordLists(node.right, depth + 1)];
      return left === null && right === null ? null : pairs(left ?? [['$']], right ?? [['$']], (a, b) => [...a, ...b]);
    }
    if (node.kind === 'call' && node.of.name === 'split') return (strings(node.of.of?.name === 'shlex' ? node.args[0] : node.of.of) ?? []).map((text) => text.split(/\s+/));
    const all = (node.kind === 'name' ? meanings(node.name, node.at) : (node.kind === 'either' ? node.of : [])).map((one) => wordLists(one, depth + 1)).filter(Boolean);
    return all.length === 0 ? null : all.flat();
  }

  return { strings, wordLists, functionOf, isLost: () => lost };
}

// The commands that a call starts: {line} or {words}, or {} when it cannot be read.
function startedBy(how, { args, named }, { strings, wordLists }) {
  const first = args[0] ?? named.args ?? UNKNOWN;
  if (how === 'other') return [{}];
  if (how === 'list') {
    const options = args[1] === undefined || args[1].kind === 'object' ? [[]] : (wordLists(args[1]) ?? [['$']]);
    return (strings(first) ?? ['$']).flatMap((program) => options.map((words) => (/\s/.test(program) ? { line: [program, ...words].join(' ') } : { words: [program, ...words] })));
  }
  const lists = how === 'either' ? wordLists(first) : null;
  return lists?.map((words) => ({ words })) ?? strings(first)?.map((line) => ({ line })) ?? [{}];
}

// Reads a script for node or python. Null for another language, and for a script with too
// many values to follow.
//   argv    the words given to the script, numbered as its own list numbers them
// Returns
//   writes  the paths it writes, moves or deletes
//   links   true when it creates a link
//   starts  the commands it starts: {line} or {words}, or neither when it cannot be read
//   dirs    the folders it moves to, or starts a command in
//   loads   the modules it loads
//   texts   every string in it
export function readScript(program, text, argv = []) {
  const python = PYTHON.test(program);
  if (!python && !NODE.test(program)) return null;
  const language = python ? 'python' : 'js';
  const tokens = readTokens(text, python);
  const parser = makeParser(tokens, python);
  const reader = makeReader(tokens, python, parser, readImports(text, language), argv);
  const { strings, functionOf } = reader;
  const found = { writes: [], links: false, starts: [], dirs: [], loads: [], texts: tokens.filter(({ type }) => type === 'text').map(({ value }) => value) };
  const add = (list, nodes) => list.push(...nodes.flatMap((node) => strings(node) ?? []));

  for (const call of parser.calls) {
    const { args, named } = call;
    const { module, name, of } = functionOf(call.of);
    if (name === undefined) continue;
    const base = python ? name : name.replace(/Sync$/, '');
    const writes = WRITES[language][module];
    const starts = STARTS[language][module];
    if (starts && Object.hasOwn(starts, base)) found.starts.push(...startedBy(starts[base], call, reader));
    else if (writes && Object.hasOwn(writes, base)) add(found.writes, writes[base].map((n) => args[n]));
    if (LINKS.test(name) && (module || of)) found.links = true;
    if (/^(chdir)$/.test(name)) add(found.dirs, args.slice(0, 1));
    const cwd = named.cwd ?? args.find((one) => one.named?.cwd)?.named.cwd;
    if (cwd) add(found.dirs, [cwd]);
    if (!python && /^(require|import|from)$/.test(name) && of === undefined) add(found.loads, args.slice(0, 1));
    if (python && of && module === undefined && PATH_WRITES.test(name) && !(name === 'replace' && args.length !== 1)) add(found.writes, /^re/.test(name) ? [of, args[0]] : [of]);
    if (base === 'open' && module !== 'os') {
      // open(path, 'w'), fs.openSync(path, 'w'), Path(path).open('w')
      const [file, mode] = of === undefined || module ? args : [of, args[0]];
      if ((strings(mode ?? named.mode) ?? []).some((one) => /[wax+]/.test(one))) add(found.writes, [file]);
    }
  }
  return reader.isLost() ? null : found;
}
