// Reads the text of a script for node or python into tokens and expressions, for
// guard-scripts.mjs. It is no full parser: what it does not know, it skips.

export const UNKNOWN = { kind: 'unknown' };

// ---- Words and signs

const SIGN = /=>|===?|!==?|<=|>=|\+=|-=|\*\*|&&|\|\||\?\?|\?\.|\.\.\.|->|:=|[^\s\w]/y;
const NAME = /[A-Za-z_$][\w$]*/y;
const NUMBER = /\d[\w.]*/y;
const REGEX = /\/(?:[^\\/[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
const PYTHON_STRING = /([rbuf]{0,2})('''|"""|'|")/iy;
const LINE_END = /\n(?:[ \t]*(?:#[^\n]*)?\n)*([ \t]*)/y; // with the blank lines and comments after it
export const BEFORE_VALUE = /^(return|typeof|case|in|of|delete|void|throw|new|do|else|yield|await|and|or|not|if|elif|while|assert|lambda)$/;
const at = (pattern, text, i) => ((pattern.lastIndex = i), pattern.exec(text));

const ESCAPES = { n: '\n', t: '\t', r: '\r', '\n': '' };
const unescape = (text) =>
  text.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|u\{(1?[\da-f]{1,5})\}|([\s\S]))/gi, (_, x, u, long, c) => (c === undefined ? String.fromCodePoint(parseInt(x ?? u ?? long, 16)) : (ESCAPES[c] ?? c)));

// Index of the `}` that closes the expression starting at `i` inside a string.
function endOfInner(text, i) {
  let depth = 0;
  for (let k = i; k < text.length; k += 1) {
    if (text[k] === '\\') k += 1;
    else if (text[k] === '{') depth += 1;
    else if (text[k] === '}') {
      if (depth === 0) return k;
      depth -= 1;
    } else if (/['"`]/.test(text[k])) k = Math.max(k, text.indexOf(text[k], k + 1));
  }
  return text.length;
}

// Reads the string whose body starts at `i` and ends at `quote`: its parts, {text} or
// {code}, and the index after it. `mark` opens the code inside it: "${" or "{".
function readString(text, i, quote, { raw = false, mark = null } = {}) {
  const parts = [];
  let from = i;
  let k = i;
  const flush = () => parts.push({ text: raw ? text.slice(from, k) : unescape(text.slice(from, k)) });
  while (k < text.length && !text.startsWith(quote, k)) {
    if (text[k] === '\n' && quote.length === 1 && quote !== '`') break;
    if (text[k] === '\\' || (mark === '{' && /^(\{\{|\}\})/.test(text.slice(k, k + 2)))) k += 2;
    else if (mark !== null && text.startsWith(mark, k)) {
      flush();
      const end = endOfInner(text, k + mark.length);
      const code = text.slice(k + mark.length, end);
      // An f-string's expression may end in a format: `{x!r}`, `{x:>8}`, `{x=}`.
      parts.push({ code: mark === '{' ? code.replace(/(![rsa])?(:[^'"\])}]*)?$|=$/, '') : code });
      k = end + 1;
      from = k;
    } else k += 1;
  }
  k = Math.min(k, text.length);
  flush();
  return { parts, end: text.startsWith(quote, k) ? k + quote.length : k };
}

// The words and signs of a script. Each knows the bracket around it (`up`), and an opening
// bracket the one that closes it (`close`). A python line end carries the indentation of
// the next line. Comments are left out.
export function readTokens(source, python) {
  const tokens = [];
  const open = [];
  const push = (type, value, more) => tokens.push({ type, value, up: open.at(-1) ?? -1, ...more });
  const sign = (value, more) => {
    const start = /^[)\]}]$/.test(value) ? open.pop() : undefined;
    if (start !== undefined) tokens[start].close = tokens.length;
    push('sign', value, more);
    if (/^[([{]$/.test(value)) open.push(tokens.length - 1);
  };
  const afterValue = () => {
    const last = tokens.at(-1);
    if (last?.type === 'name') return !BEFORE_VALUE.test(last.value);
    return last !== undefined && (last.type !== 'sign' || /^[)\]}]$/.test(last.value));
  };
  // `a${b}c` reads as ("a" + (b) + "c").
  const addString = (parts) => {
    if (parts.length === 1) return push('text', parts[0].text);
    const depth = open.length;
    sign('(', { isString: true });
    parts.forEach(({ text, code }, n) => {
      if (n > 0) sign('+');
      if (code === undefined) return push('text', text);
      sign('(');
      read(code);
      open.length = depth + 2;
      return sign(')');
    });
    return sign(')');
  };
  const skipTo = (text, mark, i) => (text.indexOf(mark, i) < 0 ? text.length : text.indexOf(mark, i));
  function read(text) {
    for (let i = 0; i < text.length; ) {
      const c = text[i];
      let m;
      if (c === '\n' && python) {
        m = at(LINE_END, text, i);
        if (open.length === 0) push('line', '\n', { indent: m[1].length });
      } else if (/\s/.test(c)) m = [c];
      else if (python ? c === '#' : text.startsWith('//', i)) m = [text.slice(i, skipTo(text, '\n', i))];
      else if (!python && text.startsWith('/*', i)) m = [text.slice(i, skipTo(text, '*/', i + 2) + 2)];
      else if (c === '\\') m = ['  '];
      else if (python ? (m = at(PYTHON_STRING, text, i)) : /['"`]/.test(c)) {
        const prefix = python ? m[1].toLowerCase() : '';
        const options = python ? { raw: prefix.includes('r'), mark: prefix.includes('f') ? '{' : null } : { mark: c === '`' ? '${' : null };
        const { parts, end } = readString(text, i + (python ? m[0].length : 1), python ? m[2] : c, options);
        addString(parts);
        i = end;
        continue;
      } else if ((m = at(NAME, text, i))) push('name', m[0]);
      else if ((m = at(NUMBER, text, i))) push('number', m[0]);
      else if (!python && c === '/' && !afterValue() && (m = at(REGEX, text, i))) push('regex', '');
      else {
        m = at(SIGN, text, i) ?? [c];
        sign(m[0] === '?.' ? '.' : m[0]);
      }
      i += m[0].length;
    }
  }
  if (python) push('line', '\n', { indent: 0 });
  read(source);
  return tokens;
}

// ---- Expressions

// Reads the expressions of a script. primary(i) is the value that starts at token `i`, such
// as `a.b(c)[d]`, and expression(i) a whole one, each with the token after it. `calls`
// collects every call, `functions` every function.
export function makeParser(tokens, python) {
  const calls = [];
  const functions = [];
  const done = new Map();
  const is = (i, ...signs) => tokens[i]?.type === 'sign' && signs.includes(tokens[i].value);
  const isName = (i, ...names) => tokens[i]?.type === 'name' && (names.length === 0 || names.includes(tokens[i].value));
  const isString = (i) => tokens[i]?.type === 'text' || tokens[i]?.isString === true;
  const closeOf = (i) => tokens[i]?.close ?? tokens.length;
  // The token after the one at `i`, or after its closing bracket.
  const past = (i) => (is(i, '(', '[', '{') ? closeOf(i) : i) + 1;

  // What stands between the brackets at `i`: its expressions in order, and those with a name.
  function inside(i) {
    const end = closeOf(i);
    const list = [];
    const named = {};
    for (let k = i + 1; k < end; k += 1) {
      const key = (isName(k) || tokens[k].type === 'text') && is(k + 1, is(i, '{') ? ':' : '=') ? tokens[k].value : null;
      const { node, end: next } = expression(key === null ? k : k + 2);
      if (key !== null) named[key] = node;
      else list.push(node);
      if (key === null && is(i, '{') && node.kind === 'name') named[node.name] = node; // {cwd}
      // On to the comma: a comprehension or a type may stand before it.
      for (k = Math.max(next, k); k < end && !is(k, ','); ) k = past(k);
    }
    return { list, named };
  }

  // The parameters between the brackets at `i`, or the one name at `i`.
  function parametersAt(i) {
    if (!is(i, '(')) return [{ name: tokens[i]?.value }];
    const list = [];
    for (let k = i + 1; k < closeOf(i); k += 1) {
      const rest = is(k, '...', '*');
      if (rest) k += 1;
      const one = { name: isName(k) ? tokens[k].value : undefined, rest };
      for (; k < closeOf(i) && !is(k, ','); k = past(k)) if (is(k, '=')) one.value = expression(k + 1).node;
      list.push(one);
    }
    return list;
  }

  function addFunction(name, from, parameters, body) {
    const it = { name, from, parameters: parametersAt(parameters), to: closeOf(body) };
    functions.push(it);
    if (!is(body, '{')) it.to = expression(body).end;
    return { node: { kind: 'function', it }, end: past(it.to - (is(body, '{') ? 0 : 1)) };
  }

  function start(i) {
    const token = tokens[i];
    if (token === undefined || token.type === 'line') return { node: UNKNOWN, end: i };
    if (token.type === 'text') return { node: { kind: 'text', value: token.value }, end: i + 1 };
    if (token.type === 'number') return { node: { kind: 'number', value: Number(token.value) }, end: i + 1 };
    if (token.type === 'regex') return { node: UNKNOWN, end: i + 1 };
    if (token.type === 'name') {
      if (isName(i, 'new', 'await', 'async')) return primary(i + 1);
      if (isName(i, 'typeof', 'not', 'delete', 'void', 'yield')) return { node: UNKNOWN, end: primary(i + 1).end };
      if (!python && is(i + 1, '=>')) return addFunction(undefined, i, i, i + 2);
      if (!python && isName(i, 'function')) {
        let k = i + 1;
        while (k < tokens.length && !is(k, '(')) k += 1;
        return addFunction(isName(i + 1) ? tokens[i + 1].value : undefined, i, k, past(k));
      }
      return { node: { kind: 'name', name: token.value, at: i }, end: i + 1 };
    }
    if (is(i, '...', '*')) {
      const { node, end } = primary(i + 1);
      return { node: { kind: 'rest', of: node }, end };
    }
    if (is(i, '-', '+', '!', '~')) return { node: UNKNOWN, end: primary(i + 1).end };
    if (!is(i, '(', '[', '{')) return { node: UNKNOWN, end: i };
    const end = past(i);
    if (is(i, '(') && is(end, '=>')) return addFunction(undefined, i, i, end + 1);
    const { list, named } = inside(i);
    if (is(i, '{')) return { node: { kind: 'object', named }, end };
    return { node: is(i, '(') && list.length === 1 && !is(end - 2, ',') ? list[0] : { kind: 'list', items: list }, end };
  }

  function primary(i) {
    if (done.has(i)) return done.get(i);
    let { node, end } = start(i);
    const call = (args, named = {}) => {
      node = { kind: 'call', of: node, args, named, at: i };
      calls.push(node);
    };
    for (;;) {
      if (is(end, '.') && isName(end + 1)) {
        node = { kind: 'member', of: node, name: tokens[end + 1].value };
        end += 2;
      } else if (isString(end) && (python ? /^(text|sum)$/ : /^(name|member)$/).test(node.kind)) {
        const next = start(end); // 'a' 'b' in python, and $`git push`
        if (python) node = { kind: 'sum', left: node, right: next.node };
        else call([next.node]);
        end = next.end;
      } else if (is(end, '(') && !/^(text|number)$/.test(node.kind)) {
        const { list, named } = inside(end);
        call(list, named);
        end = past(end);
      } else if (is(end, '[')) {
        const index = inside(end).list[0] ?? UNKNOWN;
        const cut = [end + 1, end + 2].find((k) => is(k, ':'));
        node = cut ? { kind: 'slice', of: node, from: index.value ?? 0 } : { kind: 'index', of: node, index };
        end = past(end);
      } else break;
    }
    const result = { node, end };
    done.set(i, result);
    return result;
  }

  const chain = (next, signs, combine) => (i) => {
    let { node, end } = next(i);
    while (is(end, ...signs)) {
      const right = next(end + 1);
      node = combine(tokens[end].value, node, right.node);
      end = Math.max(right.end, end + 1);
    }
    return { node, end };
  };
  const product = chain(primary, ['/', '%', '*', '**'], (sign, left, right) => (sign === '/' ? { kind: 'path', parts: [left, right] } : sign === '%' ? { kind: 'filled', of: left } : UNKNOWN));
  const sum = chain(product, ['+', '-'], (sign, left, right) => (sign === '+' ? { kind: 'sum', left, right } : UNKNOWN));

  function expression(i) {
    let { node, end } = sum(i);
    for (;;) {
      if (is(end, '?')) {
        const yes = expression(end + 1);
        const no = is(yes.end, ':') ? expression(yes.end + 1) : yes;
        return { node: { kind: 'either', of: [yes.node, no.node] }, end: no.end };
      }
      if (python && isName(end, 'if')) {
        const test = expression(end + 1);
        if (!isName(test.end, 'else')) return { node, end };
        const no = expression(test.end + 1);
        return { node: { kind: 'either', of: [node, no.node] }, end: no.end };
      }
      const or = is(end, '||', '??', '&&') || isName(end, 'or', 'and');
      if (!or && !is(end, '==', '===', '!=', '!==', '<', '>', '<=', '>=') && !isName(end, 'in', 'is', 'instanceof')) return { node, end };
      const right = sum(end + 1);
      node = or ? { kind: 'either', of: [node, right.node] } : UNKNOWN;
      end = Math.max(right.end, end + 1);
    }
  }

  return { calls, functions, is, isName, closeOf, past, primary, expression, addFunction, parametersAt };
}
