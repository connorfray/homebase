// What the names and expressions in a script for node or python may stand for, as far as its
// text shows it, for guard-scripts.mjs. It runs nothing: it follows strings, the variables
// set to them, lists and tables, `join` and its like, loops over a list, and what the script
// gives its own functions.
//
// A `$` stands for a part that it cannot follow, as in `$/rules.json`. It would rather say
// that it does not know than name a wrong value.

import { BEFORE_VALUE, UNKNOWN } from './script-parser.mjs';

const MOST = 1000; // the most values one expression may have, and the most readings of one call
const DEEPEST = 24; // the most steps from a name to its value
const ENOUGH = 50_000; // the most steps for one script
const FEW = 4; // the most changes to a list that are each read as made and as not made

const textOf = (value) => ({ kind: 'text', value });
// An item of a list, or a word, of which nothing is known.
const SOMETHING = textOf('$');
// A new folder among the system's own temporary ones, whatever its name.
const TEMP = '/tmp/new';
// Names that stand for no value at all.
const NOTHING = /^(null|undefined|None|false|False)$/;
// What the system tells every program under these names.
const ENVIRONMENT = { HOME: '~', USERPROFILE: '~', TMPDIR: TEMP, TEMP, TMP: TEMP, RUNNER_TEMP: TEMP };

const isAbsolute = (path) => /^(?:[\\/~]|[a-z]:)/i.test(path);
const joinPath = (left, right) => (isAbsolute(right) || left === '' || left === '.' ? right : right === '' ? left : `${left.replace(/[\\/]+$/, '')}/${right}`);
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

// ---- Where a name gets its values

// What a call adds to the list or table it is a method of, as a list or a table of its own.
function addedBy({ of: { name }, args }) {
  if (/^(push|append|add|unshift)$/.test(name)) return { kind: 'list', items: args };
  if (name === 'insert') return { kind: 'list', items: args.slice(1) };
  if (name === 'set' && args.length === 2) return { kind: 'list', items: [{ kind: 'list', items: args }] };
  return /^(extend|update)$/.test(name) ? args[0] : undefined;
}

// Where each name gets a value: {from, to} the tokens where it holds, `block` the end of the
// block that sets it, `declared` when that name is a new one, and what it is: {node}, or a
// parameter of a function {parameter, index, of, take}. `isChange` marks a value that holds
// the one before it, as after list.push(x). `callers` are the calls that a function without a
// name gets, as in list.forEach((x) => ...), and `itemOf` tells what a loop goes through.
function readBindings(tokens, python, parser) {
  const { calls, functions, is, isName, closeOf, past, primary, expression, parametersAt, namesAt, namesIn } = parser;
  const bindings = new Map();
  const callers = new Map();
  const itemOf = new Map();
  const loops = [];
  // Python: the indentation of each token's line, and whether the token stands on one line
  // with the `if x:` that it belongs to.
  const indents = [];
  const behind = [];
  let line = 0;
  tokens.forEach((token, i) => {
    if (token.type === 'line') line = i;
    indents.push(token.type === 'line' ? token.indent : (indents[i - 1] ?? 0));
    behind.push(line !== i && (behind[i - 1] || (is(i, ':') && token.up < 0 && isName(line + 1, 'if', 'elif', 'else', 'for', 'while', 'try', 'except', 'finally', 'def'))));
  });
  const dedent = (i, deeper) => {
    let k = i;
    while (k < tokens.length && !(tokens[k].type === 'line' && tokens[k].indent < deeper)) k += 1;
    return k;
  };
  // The end of the block that sets a value at `i`, where `end` is the end of the value. What
  // stands behind `if (x)`, `else` or `x &&` is a block of its own.
  const blockEnd = (i, end) => {
    const before = is(i - 1, ')') ? tokens[i - 1].open - 1 : i - 1;
    if (is(i - 1, '&&', '||', '??', '?') || isName(before, 'if', 'while', 'for', 'else', 'do', 'and', 'or')) return end;
    if (python) return behind[i] ? end : indents[i] === 0 ? tokens.length : dedent(i, indents[i]);
    let k = tokens[i].up;
    while (k >= 0 && !is(k, '{')) k = tokens[k].up;
    return k < 0 ? tokens.length : closeOf(k);
  };
  // Names that a python function sets for the whole script.
  const shared = new Set();
  if (python) {
    tokens.forEach((_, i) => {
      if (isName(i, 'def') && isName(i + 1)) functions.push({ name: tokens[i + 1].value, from: i, to: dedent(closeOf(i + 2), indents[i] + 1), parameters: parametersAt(i + 2), returns: [] });
      if (isName(i, 'global', 'nonlocal')) for (let k = i + 1; isName(k); k += 2) shared.add(tokens[k].value);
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
  const bind = (name, i, from, to, value) => addTo(bindings, name, { from, to, block: blockEnd(i, from), ...value });
  // The end of what a value set at `i` without a declaration may reach.
  const reach = (name, i) => {
    if (python) return shared.has(name) ? tokens.length : (functionAt(i)?.to ?? tokens.length);
    return bindings.get(name)?.findLast((one) => one.declared && one.from <= i && i < one.to)?.to ?? tokens.length;
  };
  // What list.push(x) and its like make of a list. It holds wherever that list is known: a
  // python function changes a list from outside it without a word.
  const change = (name, i, from, right, first = false) => {
    let of = python ? functionAt(i) : undefined;
    while (of && !bindings.get(name)?.some((one) => !one.isChange && of.from <= one.from && one.from < of.to)) of = of.around;
    const before = { kind: 'name', name, at: i, isBefore: true };
    const sides = first ? { left: right, right: before } : { left: before, right };
    bind(name, i, from, python ? (of?.to ?? tokens.length) : reach(name, i), { isChange: true, node: { kind: 'sum', ...sides } });
  };

  for (const of of functions) {
    of.parameters.forEach((parameter, index) => {
      for (const { name, take } of parameter.names) bind(name, of.from, of.from, of.to, { declared: true, parameter, index, of, take });
    });
  }
  // `for a, b in list`, `for (const [a, b] of list)`, and the `for` of a comprehension,
  // whose names hold before it too.
  const bindLoop = (i, end) => {
    let start = i + 1;
    while (isName(start, 'await', 'const', 'let', 'var') || (!python && is(start, '('))) start += 1;
    let several = false;
    let k = start;
    for (; k < start + 20 && !isName(k, 'in', 'of') && !is(k, ';', ')', ':'); k = past(k)) several ||= is(k, ',');
    if (!isName(k, 'in', 'of')) return;
    const item = { kind: 'item', of: expression(k + 1).node };
    itemOf.set(i, item);
    const around = python ? tokens[i].up : -1;
    const span = around >= 0 ? [around, closeOf(around)] : [k, python ? reach('', i) : end];
    for (const { name, take } of several ? namesIn(start, k) : namesAt(start)) {
      bind(name, i, ...span, { declared: !python, node: take(item), block: around >= 0 ? span[1] : end });
    }
  };
  // The end of a loop: of its block, or in JavaScript of the one statement after its head.
  const bodyEnd = (i) => {
    if (python) return dedent(i, indents[i] + 1);
    let k = isName(i + 1, 'await') ? i + 2 : i + 1;
    if (is(k, '(')) k = past(k);
    return is(k, '{') ? closeOf(k) : expression(k).end;
  };
  const opened = new Map(); // what python's `with` gives a name to
  tokens.forEach((token, i) => {
    const declared = !python && isName(i - 1, 'const', 'let', 'var');
    const first = declared || i === 0 || tokens[i - 1].type === 'line' || is(i - 1, ';', '{', '}');
    if (first && is(i, '[', '(', '{') && is(past(i), '=')) {
      // const [a, b] = list; (a, b) = pair
      const { node, end } = expression(past(i) + 1);
      for (const { name, take } of namesAt(i)) bind(name, i, end, declared ? blockEnd(i) : reach(name, i), { declared, node: take(node) });
    }
    if (token.type !== 'name' || is(i - 1, '.')) return;
    if (token.value === 'return') functionAt(i)?.returns.push(expression(i + 1).node);
    if (/^(for|while|do)$/.test(token.value)) {
      const to = bodyEnd(i);
      loops.push({ from: i, to });
      if (token.value === 'for') bindLoop(i, to);
    }
    if (python && token.value === 'with') {
      for (let k = i; k === i || is(k, ','); ) {
        const { node, end } = expression(k + 1);
        if (isName(end, 'as')) opened.set(end + 1, node);
        k = isName(end, 'as') ? end + 2 : Math.max(end, k + 1);
      }
    }
    if (python && isName(i - 1, 'as')) bind(token.value, i, i, reach(token.value, i), { node: opened.get(i) ?? UNKNOWN });
    if (python && is(i + 1, ':=')) {
      const { node, end } = expression(i + 2);
      bind(token.value, i, end, reach(token.value, i), { node });
    }
    if (!declared && token.up >= 0 && (python || !is(token.up, '{'))) return;
    let k = i + 1;
    const typed = is(k, ':') && (declared || (python && (i === 0 || tokens[i - 1].type === 'line')));
    if (typed) while (k < i + 24 && !is(k, '=', ';', ')', '}') && tokens[k]?.type !== 'line') k = past(k); // p: str = 'x'
    if (is(k, '+=')) {
      const { node, end } = expression(k + 1);
      if (node.kind === 'list') change(token.value, i, end, node);
      else bind(token.value, i, end, reach(token.value, i), { node: { kind: 'sum', left: { kind: 'name', name: token.value, at: i }, right: node } });
    }
    if (is(k, '[') && is(past(k), '=')) {
      // table['key'] = value
      const key = expression(k + 1).node;
      const { node, end } = expression(past(k) + 1);
      const isText = key.kind === 'text';
      change(token.value, i, end, key.kind === 'number' ? { kind: 'list', items: [node] } : { kind: 'object', named: isText ? { [key.value]: node } : {}, others: isText ? [] : [{ kind: 'entry', key, value: node }] });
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
    const valueOf = (n) => (values.length < names.length ? { kind: 'index', of: node, index: { kind: 'number', value: n } } : values[n]);
    names.forEach((name, n) => bind(name, i, end, declared ? blockEnd(i) : reach(name, i), { declared, node: valueOf(n) }));
  });
  for (const call of [...calls]) {
    const { of, args, at, end } = call;
    const isMethod = of.kind === 'member';
    // list.forEach((x) => ...), list.map(name), and map(name, list) in python
    const list = python ? args[1] : isMethod ? of.of : undefined;
    if (list && args[0] && /^(forEach|map|flatMap|filter|some|every|find)$/.test(of.name)) {
      const given = { kind: 'call', of: args[0], args: [{ kind: 'item', of: list }], named: {}, at, end };
      if (args[0].kind === 'function') addTo(callers, args[0].it, given);
      else calls.push(given);
    }
    if (!isMethod || of.of.kind !== 'name') continue;
    const added = addedBy(call);
    if (added) change(of.of.name, at, end, added, of.name === 'unshift' || (of.name === 'insert' && args[0]?.value === 0));
  }
  for (const list of bindings.values()) list.sort((a, b) => b.from - a.from);
  return { bindings, callers, itemOf, functionAt, loopAt: innermost(loops) };
}

// ---- What an expression stands for

// Follows the values of a script's expressions. isLost() is true when there were too many to
// follow them all.
//   modules, taken  the names of the modules it loads, and of what it takes from them
//   plain           (name) => the module of a function that has the same meaning everywhere
//   argv            the words given to the script, numbered as its own list numbers them
export function makeReader(tokens, python, parser, { modules, taken, plain }, argv) {
  const { bindings, callers, itemOf, functionAt, loopAt } = readBindings(tokens, python, parser);
  const callsOf = new Map();
  for (const call of parser.calls) if (call.of.kind === 'name') addTo(callsOf, call.of.name, call);
  const functionsOf = new Map();
  for (const it of parser.functions) if (it.name && it.returns.length > 0) addTo(functionsOf, it.name, it);
  let steps = 0;
  let lost = false;

  // A function's parameters get their values together, from one call, and the names of a loop
  // from one item. `held` has the calls and items that are being read right now. `asked`
  // counts how often each such choice was met; `picks` holds the ones to keep to while
  // oneByOne() reads.
  const held = new Map();
  let asked = new Map();
  let picks = null;
  let spent = 0;
  const tired = (depth) => {
    if (picks === null) lost ||= (steps += 1) > ENOUGH;
    else spent += 1;
    return (picks === null ? lost : spent > ENOUGH) || depth > DEEPEST;
  };
  function hold(key, choice, read) {
    const before = held.get(key);
    held.set(key, choice);
    const found = read();
    if (before === undefined) held.delete(key);
    else held.set(key, before);
    return found;
  }
  function together(key, choices) {
    if (held.has(key)) return [held.get(key)];
    const all = choices();
    if (all.length < 2) return all;
    if (picks === null) asked.set(key, (asked.get(key) ?? 0) + 1);
    if (!picks?.keys.has(key)) return all;
    const at = picks.at.get(key) ?? { n: 0, of: all.length };
    picks.at.set(key, at);
    return all.slice(at.n, at.n + 1);
  }
  // What `read` finds, a list or null. Where it asks twice for the same choice, it reads once
  // for each caller and each item: run('git', 'log') and run('npm', 'test') make no `git test`.
  function oneByOne(read) {
    asked = new Map();
    const mixed = read();
    const keys = new Set([...asked].filter(([, times]) => times > 1).map(([key]) => key));
    if (keys.size === 0 || lost || spent > ENOUGH) return mixed;
    const found = [];
    picks = { keys, at: new Map() };
    let isDone = false;
    for (let round = 0; !isDone && round < MOST && spent <= ENOUGH; round += 1) {
      found.push(...(read() ?? []));
      // On to the next one, of the choice met last.
      const met = [...picks.at];
      while (met.length > 0 && met.at(-1)[1].n + 1 >= met.at(-1)[1].of) picks.at.delete(met.pop()[0]);
      if (met.length === 0) isDone = true;
      else met.at(-1)[1].n += 1;
    }
    picks = null;
    return isDone && spent <= ENOUGH ? found : mixed;
  }

  // Every item of one list with every item of the other.
  function pairs(left, right, join) {
    if (left.length * right.length <= MOST) return left.flatMap((a) => right.map((b) => join(a, b)));
    if (picks === null) lost = true;
    else spent = ENOUGH + 1;
    return [];
  }

  // The expressions that a name may stand for where it is: the last one it was given before,
  // and each earlier one too if a block that may not run gave it.
  function meanings({ name, at: i, isBefore = false }) {
    const all = bindings.get(name) ?? [];
    const inner = functionAt(i);
    let near = all.filter((one) => one.from <= i && i < one.to);
    if (near.length === 0 || (inner && near[0].from < inner.from)) {
      // A name from outside a function has the value of the moment the function is called.
      near = isBefore ? all.filter((one) => one.from <= i || !one.isChange) : all;
    } else {
      const sure = near.findIndex((one) => one.block > i);
      if (sure >= 0) near = near.slice(0, sure + 1);
      // What the rest of a loop's body sets holds when the body runs again, unless the body
      // sets it anew before.
      const renewed = sure >= 0 && !near[sure].isChange ? near[sure].from : -1;
      let end = 0;
      for (let loop = isBefore ? undefined : loopAt(i); loop && renewed <= loop.from; loop = loop.around) end = loop.to;
      near.unshift(...all.filter((one) => !one.declared && one.from > i && one.from <= end));
    }
    // A change holds what was there before it, so of many the last stands for all.
    const changes = near.filter((one) => one.isChange);
    if (changes.length > FEW) near = near.filter((one) => !one.isChange || one === changes[0]);
    return near.flatMap(({ node, parameter, index, of, take }) => {
      if (node) return [node];
      const given = () => (callsOf.get(of.name) ?? []).filter((call) => !(of.from <= call.at && call.at < of.to));
      return together(of, () => [...given(), ...(callers.get(of) ?? [])]).map((call) => {
        if (parameter.rest) return { kind: 'list', items: call.args.slice(index) };
        return take(call.args[index] ?? call.named[parameter.names[0].name] ?? parameter.value ?? UNKNOWN);
      });
    });
  }

  // The expressions that one stands for in turn: what a name was given, or the item that
  // `list[0]` or `table.key` is. Null for one that stands for itself.
  function behind(node, depth) {
    if (node.kind === 'name') return meanings(node);
    if (node.kind === 'either') return node.of;
    if (node.kind === 'each') return [node.of];
    if (node.kind === 'item') return together(node, () => itemsOf(node.of, depth + 1));
    if (node.kind === 'index') return pick(node, depth + 1);
    const { of, name } = node.kind === 'call' ? node.of : node;
    if (node.kind === 'call' && name === 'get' && of && node.args[0]) return [...pick({ of, index: node.args[0] }, depth + 1), ...node.args.slice(1)];
    if (node.kind !== 'member') return null;
    const found = inTables(of, name, depth + 1);
    return found.length > 0 ? found : null;
  }

  // What `read` makes of each of them, and of what the script's own function gives back,
  // which is read with the arguments of this very call.
  function follow(node, depth, read) {
    if (node.kind === 'round') return [hold(node.item, node.choice, () => read(node.of))];
    const all = behind(node, depth);
    if (all || node.kind !== 'call') return all?.map(read) ?? null;
    const own = node.of.kind === 'function' ? [node.of.it] : node.of.kind === 'name' ? functionsOf.get(node.of.name) : undefined;
    return own?.flatMap((of) => hold(of, node, () => of.returns.map(read))) ?? null;
  }

  // An expression followed to the end.
  function valuesOf(node, depth = 0) {
    if (tired(depth)) return [];
    return follow(node, depth, (one) => valuesOf(one, depth + 1))?.flat() ?? [node];
  }

  function tablesOf(node, depth = 0) {
    return valuesOf(node, depth).flatMap((one) => (one.kind === 'object' ? [one] : one.kind === 'sum' ? [one.left, one.right].flatMap((side) => tablesOf(side, depth + 1)) : []));
  }
  function inTables(node, key, depth) {
    return tablesOf(node, depth).flatMap(({ named, others }) => [
      ...(Object.hasOwn(named, key) ? [named[key]] : []),
      ...others.flatMap((one) => {
        if (one.kind === 'rest') return inTables(one.of, key, depth + 1);
        const entry = one.kind === 'each' ? one.of : one;
        return entry.kind === 'entry' && (strings(entry.key, depth + 1) ?? [key]).some((name) => name === key || name.includes('$')) ? [entry.value] : [];
      }),
    ]);
  }

  function pick({ of, index }, depth) {
    if (index.kind === 'number') return listsOf(of, depth).map((items) => items.at(index.value) ?? UNKNOWN);
    return (strings(index, depth) ?? []).flatMap((key) => (Object.hasOwn(ENVIRONMENT, key) ? [textOf(ENVIRONMENT[key])] : inTables(of, key, depth)));
  }

  const itemsOf = (node, depth) => listsOf(node, depth).flat();

  // The lists that an expression may stand for, each as the expressions of its items. None
  // when it is no list, or one that cannot be followed.
  function listsOf(node, depth = 0) {
    if (tired(depth)) return [];
    if (node.kind === 'name' && NOTHING.test(node.name)) return [[]];
    const next = (one) => listsOf(one, depth + 1);
    const found = follow(node, depth, next);
    if (found) return found.every((lists) => lists.length === 0) ? [] : found.flatMap((lists) => (lists.length > 0 ? lists : [[SOMETHING]]));
    const both = (left, right) => pairs(left.length > 0 ? left : [[SOMETHING]], right.length > 0 ? right : [[SOMETHING]], (a, b) => [...a, ...b]);
    if (node.kind === 'list') {
      // One round of a comprehension for each item that its loop goes through.
      const rounds = ({ of, loop }) => next(itemOf.get(loop)?.of ?? UNKNOWN).map((items) => items.map((choice) => ({ kind: 'round', of, item: itemOf.get(loop), choice })));
      const parts = node.items.map((item) => (item.kind === 'rest' ? next(item.of) : item.kind === 'each' ? rounds(item) : [[item]]));
      return parts.length === 0 ? [[]] : parts.reduce(both);
    }
    if (node.kind === 'object') return [entriesOf(node, depth).map(([key]) => key)];
    if (node.kind === 'sum') {
      const [left, right] = [next(node.left), next(node.right)];
      return left.length + right.length === 0 ? [] : both(left, right);
    }
    if (node.kind === 'member' && node.name === 'argv') return [argv.map(textOf)];
    if (node.kind === 'slice') return next(node.of).map((items) => items.slice(node.from));
    if (node.kind !== 'call') return [];
    const { args } = node;
    const { name, of } = node.of;
    const first = args[0] ?? of ?? UNKNOWN;
    const pair = (...items) => ({ kind: 'list', items });
    if (first === UNKNOWN && /^(list|set|tuple|dict|Set|Map|Array)$/.test(name)) return [[]];
    if (/^(sorted|list|set|tuple|dict|reversed|Set|Map|from|keys)$/.test(name)) return next(first);
    if (name === 'enumerate') return next(first).map((items) => items.map((item) => pair(UNKNOWN, item)));
    if (/^(entries|items|values)$/.test(name)) {
      const tables = tablesOf(first, depth + 1).map((table) => entriesOf(table, depth));
      if (tables.length === 0) return name === 'values' ? next(first) : next(first).map((items) => items.map((item) => pair(UNKNOWN, item)));
      return tables.map((entries) => entries.map(([key, value]) => (name === 'values' ? value : pair(key, value))));
    }
    if (name === 'walk') return [[pair(first, UNKNOWN, UNKNOWN)]];
    if (/^(glob|iglob|rglob|globSync)$/.test(name)) return [[of && moduleOf(of) === undefined && strings(of, depth + 1) ? { kind: 'path', parts: [of, first] } : first]];
    if (/^(split|splitlines)$/.test(name) && of) {
      const isShell = of.name === 'shlex';
      const glue = isShell || !args[0] ? undefined : strings(args[0], depth + 1)?.[0];
      if (args[0] && !isShell && glue === undefined) return [];
      const cut = (text) => (name === 'splitlines' ? text.split('\n') : glue ? text.split(glue) : text.split(/\s+/).filter(Boolean));
      return (strings(isShell ? first : of, depth + 1) ?? []).map((text) => cut(text).map(textOf));
    }
    if (name === 'slice' && of) return next(of).map((items) => items.slice(args[0]?.value ?? 0));
    if (name === 'map' && args.length > 0) {
      // list.map(change), and map(change, list) in python
      const [change, list] = python ? args : [first, of];
      return list ? next(list).map((items) => items.map((item) => ({ kind: 'call', of: change, args: [item], named: {} }))) : [];
    }
    if (name === 'concat' && of) return args.map((one) => (next(one).length > 0 ? next(one) : [[one]])).reduce(both, next(of));
    return /^(filter|sort|reverse|toSorted|copy)$/.test(name) && of ? next(of) : [];
  }

  // What a table holds, as [key, value]: first what has a plain key.
  function entriesOf({ named, others }, depth) {
    const more = others.flatMap((one) => {
      if (one.kind === 'rest') return tablesOf(one.of, depth + 1).flatMap((table) => entriesOf(table, depth + 1));
      const entry = one.kind === 'each' ? one.of : one;
      return [entry.kind === 'entry' ? [entry.key === UNKNOWN ? SOMETHING : entry.key, entry.value] : [entry === UNKNOWN ? SOMETHING : entry, UNKNOWN]];
    });
    return [...Object.entries(named).map(([key, value]) => [textOf(key), value]), ...more];
  }

  // The module that the `x` of `x.y()` stands for, or undefined.
  function moduleOf(node) {
    if (node.kind === 'name') return modules.get(node.name) ?? meanings(node).filter((one) => one.kind === 'call').map(moduleOf).find(Boolean);
    if (node.kind === 'member') return node.name === 'path' && moduleOf(node.of) === 'os' ? 'path' : node.name === 'promises' ? moduleOf(node.of) : undefined;
    if (node.kind === 'call' && /^(require|import|__import__|import_module)$/.test(node.of.name)) return modules.get((strings(node.args[0])?.[0] ?? '').replace(/^node:/, ''));
    return undefined;
  }

  // What a call calls: {module, name}, and `of`, the value before its dot.
  function functionOf(node, depth = 0) {
    if (tired(depth)) return {};
    if (node.kind === 'member') return { module: moduleOf(node.of), name: node.name, of: node.of };
    if (node.kind === 'index' && node.index.kind === 'text') return { module: moduleOf(node.of), name: node.index.value, of: node.of };
    if (node.kind === 'call' && node.of.name === 'promisify' && node.args[0]) return functionOf(node.args[0], depth + 1);
    if (node.kind !== 'name') return {};
    const { name } = node;
    if (taken.has(name)) return taken.get(name);
    // const sh = promisify(exec); const run = cp.execSync
    const other = depth > 3 ? undefined : meanings(node).map((one) => functionOf(one, depth + 1)).find((one) => one.module);
    return other ?? { module: modules.get(name) === 'rimraf' ? 'rimraf' : plain(name), name };
  }

  // The strings an expression may stand for, or null when nothing of it is known.
  function strings(node, depth = 0) {
    if (node === undefined || tired(depth)) return null;
    if (node.kind === 'name' && NOTHING.test(node.name)) return [];
    const next = (one) => strings(one, depth + 1);
    const found = node.name === '__dirname' ? null : follow(node, depth, next);
    // os.sep, path.sep, or `sep` that the script takes from one of them.
    if ((node.name ?? node.index?.value) === 'sep' && !found?.length) return ['/'];
    if (found) return found.every((one) => one === null) ? null : [...new Set(found.flatMap((one) => one ?? ['$']))];
    const both = (left, right, join) => (left === null && right === null ? null : pairs(left ?? ['$'], right ?? ['$'], join));
    const each = (one, change) => next(one)?.map(change) ?? null;
    const paths = (nodes, join = joinPath) => nodes.map(next).reduce((left, right) => both(left, right, join));
    // The same for the words between a call's brackets, `...parts` among them.
    const pathsOf = (nodes, join) => {
      const all = listsOf({ kind: 'list', items: nodes }, depth + 1).flatMap((items) => paths(items, join) ?? []);
      return all.length === 0 ? null : all;
    };
    if (node.kind === 'text') return [node.value];
    if (node.kind === 'name') return ['.'];
    if (node.kind === 'sum') return both(next(node.left), next(node.right), (a, b) => a + b);
    if (node.kind === 'path') return paths(node.parts);
    if (node.kind === 'filled') return each(node.of, (text) => text.replace(/%(\(\w+\))?[-\d.]*\w/g, '$'));
    if (node.kind === 'member') {
      if (node.name === 'parent') return each(node.of, folderOf);
      if (Object.hasOwn(ENVIRONMENT, node.name)) return [ENVIRONMENT[node.name]];
      // The program that runs the script.
      return { 'sys.executable': ['python3'], 'process.execPath': ['node'] }[`${node.of.name}.${node.name}`] ?? null;
    }
    if (node.kind !== 'call') return null;
    const { args, named } = node;
    const { module, name, of } = functionOf(node.of);
    if (name === 'join' && (module === 'path' || of === undefined)) {
      // In python an empty last part leaves a slash at the end.
      const join = python ? (a, b) => (b === '' && a !== '' ? `${a.replace(/[\\/]+$/, '')}/` : joinPath(a, b)) : (a, b) => joinPath(a, b.replace(/^[\\/]+/, ''));
      return args.length === 0 ? null : pathsOf(args, join);
    }
    if (name === 'join') {
      const glue = next(python ? of : args[0])?.[0] ?? ',';
      const lists = listsOf(python ? (args[0] ?? UNKNOWN) : of, depth + 1).filter((items) => items.length > 0);
      return lists.length === 0 ? null : lists.flatMap((items) => paths(items, (a, b) => a + glue + b) ?? ['$']);
    }
    if (/^(Path|PurePath|PosixPath|cwd|getcwd)$/.test(name) || (name === 'resolve' && (module === 'path' || of === undefined))) return args.length === 0 ? ['.'] : pathsOf(args);
    if (/^(homedir|home)$/.test(name)) return ['~'];
    if (!python && /^mkdtemp(Sync)?$/.test(name)) return each(args[0], (path) => `${path}new`);
    if (/^(tmpdir|gettempdir|mkdtemp|TemporaryDirectory)$/.test(name)) return named.dir ? each(named.dir, (path) => joinPath(path, 'new')) : [TEMP];
    if (/^(str|String|raw|fspath|URL|fileURLToPath|normalize|normpath|abspath|realpath|realpathSync|expanduser)$/.test(name) && args[0]) return next(args[0]);
    if (name === 'dirname') return each(args[0], folderOf);
    if (of === undefined) return null;
    if (name === 'joinpath') return pathsOf([of, ...args]);
    if (/^(toString|strip|trim|as_posix|absolute|resolve|expanduser)$/.test(name) && args.length === 0) return next(of);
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
  function wordLists(node) {
    const lists = listsOf(node);
    if (lists.length === 0) return null;
    return lists.flatMap((items) => items.map((item) => (strings(item) ?? ['$']).map((word) => [word])).reduce((left, right) => pairs(left, right, (a, b) => [...a, ...b]), [[]]));
  }

  return { strings, wordLists, tablesOf, functionOf, oneByOne, isLost: () => lost };
}
