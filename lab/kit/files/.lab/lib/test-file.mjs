// Reads a test file (PROTOCOL.md section 5): its tests, and all that is written there that
// decides whether each of them runs. Whether one did run is for the runner's own report to
// say: diffguard.mjs holds the two against each other.

import { BEFORE_VALUE, readTokens } from './script-parser.mjs';

// Vitest takes any name that starts with `test` or ends in `Test` for a test.
const TEST = /^it$|^test|Test$/;
const BLOCK = /^(describe|suite)$/;
// What may stand behind either, as in `it.concurrent.each(rows)('adds %i', …)`.
const WORD = /^(each|for|only|fails|failing|concurrent|sequential|serial|parallel|shuffle|describe|skip|todo|fixme|skipIf|runIf)$/;
const CHECK = /^(expect|assert)/;
const HOOK = /^(before|around)(Each|All)$/;
const PARTNER = { ')': '(', ']': '[', '}': '{' };
const NO_CALL = /^(if|for|while|switch|catch|with|function|async|return|await|typeof|new|else|do|in|of)$/;

// The brackets, words and signs of a text, and the questions the rest asks about them. A
// token is known by its number.
function reader(text) {
  const tokens = readTokens(text, false);
  // The bracket around each token, and the other one of each pair. In a JSX text an
  // apostrophe hides the rest of its line, so a closing bracket looks for one of its kind.
  const up = [];
  const pair = [];
  const open = [];
  tokens.forEach(({ type, value }, i) => {
    const at = type === 'sign' && PARTNER[value] ? open.findLastIndex((o) => tokens[o].value === PARTNER[value]) : -1;
    if (at >= 0) {
      pair[open[at]] = i;
      pair[i] = open[at];
      open.length = at;
    }
    up.push(open.at(-1) ?? -1);
    if (type === 'sign' && /^[([{]$/.test(value)) open.push(i);
  });

  const is = (i, ...signs) => tokens[i]?.type === 'sign' && signs.includes(tokens[i].value);
  const isName = (i, pattern = /./) => tokens[i]?.type === 'name' && pattern.test(tokens[i].value);
  const isText = (i) => tokens[i]?.type === 'text' || tokens[i]?.isString === true;
  const endOf = (i) => (is(i, '(', '[', '{') ? (pair[i] ?? tokens.length) : i); // its last token
  const say = (from, to) => tokens.slice(from, to).map(({ value }) => value).join(' ');

  // The arguments between the brackets at `o`: the first token of each, and the one after it.
  function argumentsAt(o) {
    const list = [];
    const end = endOf(o);
    for (let k = o + 1, from = k; k <= end; k = endOf(k) + 1) {
      if (k < end && !is(k, ',')) continue;
      if (k > from) list.push([from, k]);
      from = k + 1;
    }
    return list;
  }

  // The token after a type such as `<Row, string>` at `i`, or `i` when there is none.
  function afterType(i) {
    if (!is(i, '<')) return i;
    for (let k = i, depth = 0; k < tokens.length && k < i + 200; k = endOf(k) + 1) {
      if (is(k, '<')) depth += 1;
      else if (is(k, '>') && (depth -= 1) === 0) return is(k + 1, '(') ? k + 1 : i;
    }
    return i;
  }

  // The first token of the function whose parameters, or the type after them, end at `i`.
  function parametersAt(i) {
    if (is(i, ')')) return pair[i] ?? i;
    for (let k = i; k > up[i] + 1 && !is(k, ',', ';', '=', '=>'); k = is(k, ')', ']', '}') ? (pair[k] ?? k) - 1 : k - 1) {
      if (is(k, ':') && is(k - 1, ')')) return pair[k - 1] ?? k;
    }
    return i;
  }

  // The token after the expression that starts at `k`.
  function afterExpression(k) {
    let i = k;
    while (i < tokens.length && up[i] === up[k] && !is(i, ';', ',')) {
      i = endOf(i) + 1;
      const isOver = isName(i - 1) ? !BEFORE_VALUE.test(tokens[i - 1].value) && !isName(i - 1, /^(async|function|class|as|satisfies|instanceof)$/) : !(tokens[i - 1]?.type === 'sign') || is(i - 1, ')', ']', '}');
      // Two values side by side: a new statement, where no semicolon says so.
      if (isOver && tokens[i]?.type !== 'sign' && !isName(i, /^(as|satisfies|instanceof|in|of)$/)) return i;
    }
    return i;
  }

  return { tokens, up, pair, is, isName, isText, endOf, say, argumentsAt, afterType, parametersAt, afterExpression };
}

// The tests of a text: {testAt, all}.
function readTests(text) {
  const { tokens, up, pair, is, isName, isText, endOf, say, argumentsAt, afterType, parametersAt, afterExpression } = reader(text);

  // ---- The calls of `it`, `test` and `describe`

  // The call that starts with the name at `i`, or null when it calls no such function:
  //   open      the bracket before its title
  //   switches  what turns it off: `. skip`, `. runIf ( x )`; `rows` the lists it runs for
  //   isOff     true when a switch asks for no condition
  function callAt(i) {
    const call = { switches: [], rows: [], isBlock: BLOCK.test(tokens[i].value), isOff: false, isOnly: false };
    let k = afterType(i + 1);
    while (is(k, '.') && isName(k + 1)) {
      const word = tokens[k + 1].value;
      if (!WORD.test(word)) return null;
      const from = k;
      k = afterType(k + 2);
      // .skipIf(x)('title'), .each(rows)('title'), .each`table`('title')
      if (isText(k) || (is(k, '(') && is(endOf(k) + 1, '('))) k = endOf(k) + 1;
      if (/^(skip|todo|fixme|skipIf|runIf)$/.test(word)) call.switches.push(say(from, k));
      if (/^(each|for)$/.test(word)) call.rows.push(say(from, k));
      call.isBlock ||= word === 'describe';
      call.isOnly ||= word === 'only';
      call.isOff ||= /^(skip|todo|fixme)$/.test(word);
    }
    return is(k, '(') && !isText(k) ? { ...call, open: k } : null;
  }

  // The title that starts at `from` and ends before `to`: its `name`, to show and to know
  // it by, and the `parts` of it that are fixed. The formats of `each` (`%s`, `$name`) and the
  // code in a template may stand for anything, so they part it.
  function titleOf([from, to] = [0, 0]) {
    let parts = null;
    if (to - from === 1 && tokens[from].type === 'text') parts = [tokens[from].value];
    else if (tokens[from]?.isString && endOf(from) === to - 1) {
      parts = [];
      for (let k = from + 1; k < to - 1; k = endOf(k) + 1) if (!is(k, '+')) parts.push(is(k, '(') ? null : tokens[k].value);
    }
    if (parts === null) return { name: say(from, to), parts: ['', ''] };
    return { name: parts.map((part) => part ?? '…').join(''), parts: parts.flatMap((part) => (part === null ? [''] : part.split(/%[sdifjoOc#$%]|\$[\w.$]+/))) };
  }

  // The function given to a call: its first token, and the `{` of its body or null.
  function functionOf(list) {
    for (const [from, to] of list.slice(1)) {
      for (let k = from; k < to; k = endOf(k) + 1) {
        if (is(k, '=>')) return { from, body: is(k + 1, '{') ? k + 1 : null };
        if (!isName(k, /^function$/)) continue;
        while (k < to && !is(k, '{')) k = endOf(k) + 1;
        return { from, body: k < to ? k : null };
      }
    }
    return null;
  }

  // The options `skip` and `todo` of a call, unless they say no, and those it takes from a
  // name, which stand before its function: a name after that is a time limit. A plain
  // `true` is the only one that Vitest's list knows of.
  function optionsOf(list, code) {
    const found = [];
    for (const [from, to] of list.slice(1)) {
      if (is(from, '{')) {
        for (const [key, end] of argumentsAt(from)) if (is(key, '...') || (/^(skip|todo)$/.test(tokens[key].value) && !/^: (false|undefined|null|0)$/.test(say(key + 1, end)))) found.push(say(key, end));
      } else if (from < code) found.push(say(from, to));
    }
    return { found, isOff: found.some((option) => /^(skip|todo) : true\b/.test(option)) };
  }

  // ---- What stands around a call

  const isControl = (i) => is(i, '{') && (isName(i - 1, /^(else|try|finally|do)$/) || (is(i - 1, ')') && isName(pair[i - 1] - 1, /^(if|for|while|switch|catch|with)$/)));
  // Every `return`, by the blocks it leaves: those around it, up to the function's own.
  const returns = new Map();
  tokens.forEach((_, i) => {
    if (!isName(i, /^return$/) || is(i - 1, '.')) return;
    for (let o = up[i]; is(o, '{'); o = isControl(o) ? up[o] : -1) returns.set(o, [...(returns.get(o) ?? []), i]);
  });

  // The first token of what stands left of the operator at `i`.
  function startOf(i) {
    let k = i;
    while (k > up[i] + 1 && !is(k - 1, ';', ',', '{', '}', '=>', '=', '?', ':')) k = is(k - 1, ')', ']') ? (pair[k - 1] ?? k - 1) : k - 1;
    return k;
  }
  // The `if` that the `else` at `i` belongs to, or the `else` itself when there is none.
  function ifOf(i) {
    for (let k = i - 1; k > up[i]; k = (is(k, ')', ']', '}') ? (pair[k] ?? k) : k) - 1) if (isName(k, /^if$/)) return k;
    return i;
  }
  // The first token of the call whose arguments stand in the bracket at `o`, or -1.
  function calleeOf(o) {
    for (let k = o - 1; k >= 0; ) {
      if (is(k, '>')) {
        for (let depth = 0; k >= 0; k -= 1) if ((depth += is(k, '>') ? 1 : is(k, '<') ? -1 : 0) === 0) break;
        k -= 1;
      } else if (is(k, ')', ']')) k = (pair[k] ?? 0) - 1;
      else if (tokens[k].type === 'text') k -= 1;
      else if (!isName(k) || isName(k, NO_CALL)) return -1;
      else if (is(k - 1, '.')) k -= 2;
      else return k;
    }
    return -1;
  }

  // The name of the function that starts at `k`, or '' for one without.
  const nameOf = (k) => {
    const at = isName(k - 1, /^async$/) ? k - 1 : k;
    return (is(at - 1, '=', ':') && isName(at - 2) && tokens[at - 2].value) || '';
  };

  // What stands around the token `k`, up to the bracket `top`:
  //   titles   those of the blocks it is in, the outermost first
  //   why      the conditions, switches and unknown functions that decide over it
  //   rows     the loops it is in
  //   within   the names of the functions it is in that are called elsewhere, if at all.
  //            Other blocks can stand around these.
  function around(k, top = -1) {
    const found = { titles: [], why: [], rows: [], within: [], isWhole: true, isListed: true, isOff: false, isOnly: false };
    let inFunction = null; // the name of one of which no call is known yet
    const leave = () => {
      if (inFunction !== null) found.within.push(inFunction);
      found.isWhole &&= inFunction === null;
      inFunction = null;
    };
    for (;;) {
      // On its left: `x && it(…)`, `if (x) it(…)`, `else it(…)`, `() => it(…)`
      for (let from = -1; from !== k; ) {
        from = k;
        const before = k - 1;
        if (before <= up[k]) break;
        if (is(before, '&&', '||', '??', '?', ':')) found.why.push(say((k = startOf(before)), from));
        else if (isName(before, /^else$/)) found.why.push(`${say((k = ifOf(before)), endOf(k + 1) + 1)} else`);
        else if (is(before, ')') && isName(pair[before] - 1, /^(if|for|while)$/)) {
          k = pair[before] - 1;
          (isName(k, /^if$/) ? found.why : found.rows).push(say(k, from));
        } else if (is(before, '=>')) {
          leave();
          k = parametersAt(before - 1);
          inFunction = nameOf(k);
        } else if (isName(before, /^(return|await|void|async)$/)) k = before;
      }
      // A return in front of it, in the same block.
      if (top < 0) for (const i of returns.get(up[k]) ?? []) if (i < k) found.why.push(`${around(i, up[k]).why.join(' ')} return`);
      const o = up[k];
      if (o === top || o < 0) {
        leave();
        return found;
      }
      const before = o - 1;
      if (is(o, '(') && !isText(o)) {
        const from = calleeOf(o);
        const call = from < 0 ? null : callAt(from);
        if (call?.isBlock && call.open === o) {
          const list = argumentsAt(o);
          const options = optionsOf(list, functionOf(list)?.from ?? 0);
          if (found.isWhole) found.titles.unshift(titleOf(list[0]));
          found.why.push(...call.switches, ...options.found, ...ownName(from));
          found.rows.push(...call.rows);
          found.isOff ||= call.isOff || options.isOff;
          found.isListed &&= call.switches.length === 0 && !options.isOff;
          found.isOnly ||= call.isOnly;
        } else if (from >= 0 && /^(forEach|map|flatMap)$/.test(tokens[before].value)) found.rows.push(say(from, o));
        else if (from >= 0) {
          // Another function decides, such as `withDb(…)`.
          found.isWhole = false;
          found.why.push(say(from, o));
        }
        if (from >= 0) inFunction = null;
        k = from < 0 ? o : from;
      } else {
        leave();
        if (is(o, '{') && isName(before, /^try$/)) found.why.push(`try ${say(o, k)}`);
        if (is(o, '{') && isName(before, /^else$/)) {
          k = ifOf(before);
          found.why.push(`${say(k, endOf(k + 1) + 1)} else`);
        } else if (isControl(o) && is(before, ')')) {
          k = pair[before] - 1;
          if (isName(k, /^(for|while)$/)) found.rows.push(say(k, o));
          else found.why.push(say(k, o));
        } else if (is(o, '{') && is(before, '=>')) {
          k = parametersAt(before - 1);
          inFunction = nameOf(k);
        } else if (is(o, '{') && is(parametersAt(before), '(')) {
          k = parametersAt(before); // `function rows(a: string): void {`
          inFunction = isName(k - 1) && !isName(k - 1, /^function$/) ? tokens[k - 1].value : nameOf(k - 1);
          while (k > up[o] + 1 && (isName(k - 1) || is(k - 1, '*'))) k -= 1;
        } else k = o;
      }
    }
  }

  // ---- The tests

  // True when the value that starts at `i` is a function: `async (a) => …`, `a => …`
  function isFunctionAt(i) {
    const k = isName(i, /^async$/) ? i + 1 : i;
    const next = endOf(k) + 1;
    return isName(k, /^function$/) || is(next, '=>') || (is(k, '(') && is(next, ':'));
  }
  // The names this file gives a value: for each, where it does and the text of that, and
  // whether it is a function.
  const definitions = new Map();
  tokens.forEach((_, i) => {
    if (!isName(i, /^(const|let|var|function)$/)) return;
    const names = is(i + 1, '{', '[') ? tokens.slice(i + 2, endOf(i + 1)) : [tokens[i + 1]];
    const isDeclared = isName(i, /^function$/);
    let end = afterExpression(i + 1);
    if (isDeclared) for (end = i + 1; end < tokens.length && !is(end, '{', ';'); ) end = endOf(end) + 1;
    let value = i + 1;
    while (value < end && !is(value, '=')) value = endOf(value) + 1;
    const definition = { place: i, said: say(i, isDeclared ? endOf(end) + 1 : end), isFunction: isDeclared || isFunctionAt(value + 1) };
    for (const token of names) if (token?.type === 'name') definitions.set(token.value, [...(definitions.get(token.value) ?? []), definition]);
  });
  // The name of the test or block called at `i`, when it is one of the project's own.
  const ownName = (i) => (/^(it|test|describe|suite)$/.test(tokens[i].value) && !definitions.has(tokens[i].value) ? [] : [tokens[i].value]);
  // These texts, with the definitions of the names in them that the test from `i` to `end`
  // sees: those in the blocks around it, and its own.
  function inFull(texts, i, end) {
    const blocks = new Set([-1]);
    for (let o = up[i]; o >= 0; o = up[o]) blocks.add(o);
    const whole = [...texts];
    const seen = new Set();
    for (const said of whole) {
      for (const [name] of said.matchAll(/(?<!\. |[\w$])[A-Za-z_$][\w$]*/g)) {
        if (seen.has(name)) continue;
        seen.add(name);
        for (const known of definitions.get(name) ?? []) {
          const isSeen = blocks.has(up[known.place]) || (known.place > i && known.place < end);
          if (isSeen && !whole.includes(known.said)) whole.push(known.said);
        }
      }
    }
    return whole.join('\n');
  }

  // Where this file calls or passes on the functions of these names, each with the
  // conditions there: `if ( process . env . DB ) storeContract ( make )`.
  const calls = new Map();
  function callsOf(names) {
    for (const name of names) {
      if (calls.has(name)) continue;
      const found = [];
      calls.set(name, found);
      tokens.forEach((_, i) => {
        if (!isName(i) || tokens[i].value !== name || isName(i - 1, /^(function|const|let|var)$/)) return;
        const { why, rows, within } = around(i);
        found.push([...why, ...rows, say(i, is(i + 1, '(') ? endOf(i + 1) + 1 : i + 1), ...callsOf(within)].join(' '));
      });
    }
    return names.flatMap((name) => calls.get(name));
  }

  // The returns that end a test before it checked anything, though more follows.
  function emptyReturns(body) {
    if (body === null) return [];
    const end = endOf(body);
    let check = body;
    while (check < end && !isName(check, CHECK)) check += 1;
    return (returns.get(body) ?? [])
      .filter((i) => i < check && i + 1 !== check && !(isName(i + 1, /^await$/) && i + 2 === check) && (up[i] !== body || check < end))
      .map((i) => `${around(i, body).why.join(' ')} return`.trim());
  }

  // The calls of `skip`, such as `ctx.skip()`, from the token `from` up to `to`.
  function skipsIn(from, to, top) {
    const found = [];
    for (let k = from; k < to; k += 1) {
      const at = isName(k, /^skip$/) && is(k + 1, '(') ? calleeOf(k + 1) : -1;
      if (at >= 0) found.push([...around(at, top).why, say(at, endOf(k + 1) + 1)].join(' '));
    }
    return found;
  }

  // The test that is called at `i`, or null. A test is given a function after its title, or
  // the name of one: a helper such as `testEnv({ DB })` is not, nor is `testUser('Ann', role)`.
  function testAt(i) {
    if (!isName(i, TEST) || is(i - 1, '.') || isName(i - 1, /^function$/)) return null;
    const call = callAt(i);
    if (call === null || call.isBlock) return null;
    const list = argumentsAt(call.open);
    const code = functionOf(list);
    const named = isText(list[0]?.[0]) && isName(i, /^(it|test)$|Test$/) ? list.findLast(([from, to], n) => n > 0 && isName(from) && !is(to - 1, ')')) : undefined;
    if (code === null && named === undefined && !call.switches.some((word) => /^\. todo/.test(word))) return null;
    return { i, end: endOf(call.open), call, list, from: code?.from ?? named?.[0] ?? endOf(call.open), body: code?.body ?? null };
  }

  function describeTest({ i, end, call, list, from, body }, everywhere, hooks) {
    const outside = around(i);
    const options = optionsOf(list, from);
    const own = titleOf(list[0]);
    const titles = [...outside.titles, own];
    const why = [...call.switches, ...options.found, ...ownName(i), ...skipsIn(from, end, call.open), ...outside.why, ...everywhere];
    return {
      name: own.name,
      path: JSON.stringify(titles.map(({ name }) => name)),
      titles: titles.map(({ parts }) => parts),
      isWhole: outside.isWhole,
      isListed: outside.isListed && call.switches.length === 0 && !options.isOff,
      isOff: outside.isOff || call.isOff || options.isOff,
      isOnly: outside.isOnly || call.isOnly,
      isMade: (definitions.get(tokens[i].value) ?? []).some(({ isFunction }) => isFunction),
      why: inFull(why, i, end),
      rows: inFull([...call.rows, ...outside.rows], i, end),
      calls: outside.within.length === 0 ? null : callsOf(outside.within),
      text: [say(i, end + 1), ...hooks].join('\n'),
      empty: emptyReturns(body),
      at: tokens[i].at,
    };
  }

  function all() {
    const found = tokens.flatMap((_, i) => testAt(i) ?? []);
    // A `skip` in none of them, such as one in a `beforeEach`, can stop any of them.
    const everywhere = [];
    let from = 0;
    for (const { i, end } of [...found, { i: tokens.length }]) {
      for (let k = from; k < i; k += 1) {
        const at = isName(k, /^skip$/) && is(k + 1, '(') ? calleeOf(k + 1) : -1;
        if (at >= 0 && !(callAt(at)?.isBlock && functionOf(argumentsAt(callAt(at).open)))) everywhere.push(...skipsIn(k, k + 1));
      }
      from = Math.max(from, end + 1);
    }
    const hooks = tokens.flatMap((_, i) => (isName(i, HOOK) && is(i + 1, '(') ? [say(i, endOf(i + 1) + 1)] : []));
    return found.map((test) => describeTest(test, everywhere, hooks));
  }
  return { testAt, all };
}

// True when `text` starts with a test, and not with a helper such as `testEnv({ DB })`.
export const startsWithTest = (text) => readTests(text).testAt(0) !== null;

// The tests of a file, in their order:
//   name      its title, and `path` with those of the blocks around it
//   titles    the same titles as the run's report can have them: the fixed parts of each,
//             with anything in between; `isWhole` false when others can stand in front of
//             them, and `isMade` true when a function of this file makes the test, maybe
//             with a title of its own
//   why       all that can keep it from running, with what this file says of the names in
//             it; '' when there is nothing
//   isOff     true when that is no condition: `.skip`, `{ todo: true }`
//   isListed  true when it is on Vitest's list, which looks at no condition
//   rows      the lists it runs for, in the same way
//   calls     where the function it is in is called in this file, or null when it is in none
//   text      the test itself, and the hooks of its file
//   empty     the returns that end it before its first check
export function testsIn(source) {
  const text = source.replaceAll('\r\n', '\n');
  let line = 1;
  let read = 0;
  return readTests(text).all().map(({ at, ...test }) => {
    for (; read < at; read += 1) if (text[read] === '\n') line += 1;
    return { ...test, line };
  });
}
