// What a command line gives to its own variables (PROTOCOL.md section 12), so that the
// guard can read a command that is held in one: `CMD="npm test"; $CMD`, `cmd=(npm test);
// "${cmd[@]}"`, `for c in "npm test"; do $c; done`, `set -- npm test; "$@"`, or
// `$exe = 'npm'; & $exe test`. It knows neither the environment nor what a program prints.

import { inputTexts } from './guard-launchers.mjs';
import { parseCommands, PLACEHOLDER, readCommand } from './shell.mjs';

const MOST = 500; // the most commands that one may stand for
const FEW = 5; // the most values that `+=` adds to
const DEEPEST = 5; // the most variables that lead from one to the next

const NAME = /^[A-Za-z_]\w*$/;
const ASSIGNMENT = /^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/;
// What stands behind the `$` or in the braces of a variable: its name, the item it takes,
// and in bash the first of several items, or what stands in for one that is not set.
const VARIABLE = {
  bash: /^(\w+|[@*])(?:\[([^\]]*)\])?(?::(\d+)(?::\d+)?|:?[-=]([\s\S]*))?$/,
  powershell: /^(?:\w+:)?(\w+)(?:\[([^\]]*)\])?$/,
};

// Only bash minds the case of a name.
const keyOf = (name, dialect) => (dialect === 'bash' ? name : name.toLowerCase());

// The words of a text, as a shell takes apart what a variable holds. A substitution in it
// stays whole.
const split = (text) => text.match(/(?:\$\((?:[^()]|\([^()]*\))*\)|`[^`]*`|\S)+/g) ?? [];

// The variable that a word is, when it is one and no more: {name, index, from, other}. In
// PowerShell `@words` stands for the items of a list too.
function variableIn(word, dialect) {
  const braced = /^\$\{([\s\S]*)\}$/.exec(word);
  const inner = braced?.[1] ?? (word.startsWith('$') || (dialect === 'powershell' && /^@\w+$/.test(word)) ? word.slice(1) : '');
  const [, name, index, from, other] = (dialect === 'bash' ? VARIABLE.bash : VARIABLE.powershell).exec(inner) ?? [];
  return name === undefined || (!braced && (from ?? other) !== undefined) ? null : { name, index, from, other };
}

// What a word stands for when it is a variable that the line gives something: commands, each
// as a list of words. `apart` makes commands of a text. Null when the line does not tell.
function valuesOf(word, variables, dialect, apart) {
  const variable = variableIn(word, dialect);
  if (!variable) return null;
  const { name, index, from, other } = variable;
  const commandsOf = ({ items, isList }) => {
    if (!isList) return items.flatMap(apart);
    const [, first, last] = /^(\d+)\.\.(.*)$/.exec(index) ?? []; // $cmd[1..3]
    if (first !== undefined) return [items.slice(Number(first), /^\d+$/.test(last) ? Number(last) + 1 : undefined)];
    if (/^[@*]$/.test(index ?? name)) return [items.slice(from === undefined ? 0 : from - (index === undefined ? 1 : 0))];
    if (index === undefined && dialect !== 'bash') return [items];
    return (/^\d*$/.test(index ?? '') ? [items[Number(index ?? 0)] ?? ''] : items).flatMap(apart);
  };
  const values = variables.get(name) ?? variables.get(keyOf(name, dialect)) ?? [];
  const found = other ? apart(other) : [];
  for (const value of values) if (found.length < MOST) found.push(...commandsOf(value).slice(0, MOST));
  return found.length === 0 ? null : found;
}

// What each variable of a line is given: a map from its name to the values {items, isList}.
// A list is the words of one command; otherwise each item is a value of its own.
//   read   the commands of the line, as readCommand() returns them
//   line   the lists and pipes that parseCommands() found in it
//   outer  the same map for the line around this one
export function readVariables(read, { lists, pipes }, dialect, outer = new Map()) {
  const variables = new Map(outer);
  const given = new Set();
  const give = (name, items, { isList = false, isAdded = false } = {}) => {
    if (items.length === 0) return;
    const key = keyOf(name, dialect);
    const before = given.has(key) ? variables.get(key) : [];
    // `+=` may add to any value that the name was given before, as after an `if` and `else`.
    const longer = isAdded ? before.slice(-FEW).map((one) => ({ ...one, items: isList ? [...one.items, ...items] : one.items.map((item) => item + items[0]) })) : [];
    given.add(key);
    variables.set(key, [...before, ...(longer.length > 0 ? longer : [{ items, isList }])]);
  };
  // What a loop goes through: `"${cmds[@]}"` stands for the items of that list.
  const itemsOf = (word) => valuesOf(word, variables, dialect, (text) => split(text).map((one) => [one]))?.flat() ?? [word];

  for (const { name, text, isAdded, isLoop } of lists) {
    const inside = parseCommands(text, dialect).commands.map((one) => readCommand(one, dialect));
    const items = inside.flatMap(({ words, values }) => values ?? (dialect === 'bash' ? words : [])).map((item) => item.replace(/^\[[^\]]*\]=/, ''));
    give(name, items, { isList: !isLoop, isAdded });
  }
  for (const [i, { words, values, sets, isLoop }] of read.entries()) {
    if (values) for (const name of sets) give(name.replace(/^.*[$:]|[{}]/gs, ''), isLoop ? values.flatMap(itemsOf) : values, { isList: !isLoop && values.length > 1 });
    if (dialect !== 'bash') continue;
    for (const word of words) {
      const [, name, plus, value] = ASSIGNMENT.exec(word) ?? [];
      if (name !== undefined && value !== '()') give(name, [value], { isAdded: plus === '+' });
    }
    const loop = words.findIndex((word, n) => word === 'for' && words[n + 2] === 'in');
    if (loop >= 0) give(words[loop + 1], words.slice(loop + 3).flatMap(itemsOf));
    const set = words.findIndex((word, n) => word === 'set' && words[n + 1] === '--');
    if (set >= 0) {
      const all = words.slice(set + 2);
      for (const name of ['@', '*']) give(name, all, { isList: true });
      all.slice(0, 9).forEach((word, n) => give(String(n + 1), [word]));
    }
    // `while read -r cmd; do $cmd; done` gets each line of a here-document of this line, or of
    // what is piped into it, or something else.
    const reader = words.indexOf('read');
    if (reader >= 0) {
      const documents = [...new Set(pipes)].flatMap((pipe) => pipe.documents);
      const texts = inputTexts({ documents: [...documents, ...read.flatMap(({ inputs }) => inputs)], commands: read.filter((_, n) => pipes[n] === pipes[i]) });
      const lines = texts.flatMap((text) => text.split('\n')).filter(Boolean);
      for (const name of words.slice(reader + 1)) if (NAME.test(name)) give(name, [...lines.slice(0, MOST), PLACEHOLDER]);
    }
  }
  return variables;
}

// The commands, as lists of words, that these words stand for when the first of them, the
// program, is a variable. Null when the line does not tell what that variable is.
export function spelledOut(tokens, variables, dialect) {
  let left = 10 * MOST; // the words to look at, so that no line keeps the guard busy
  // A value as a command: its words, and one word too for a path that may have a space in it.
  const asCommand = (text) => [split(text), ...(/^(?:[a-z]:|~|\.{1,2}|\$[^\\/\s]*)?[\\/].*\s/i.test(text) ? [[text]] : [])];
  const asWord = (text) => [[text]];
  // Every way to write out `words`, of which the first is the `from`th of the whole command.
  // Its second word may hold several too: `$NPM $ARGS`.
  const writeOut = (words, from, depth) => {
    let ways = [[]];
    words.forEach((word, i) => {
      left -= 1;
      const found = depth < DEEPEST && left > 0 ? valuesOf(word, variables, dialect, from + i < 2 ? asCommand : asWord) : null;
      const options = found?.flatMap((one) => writeOut(one, from + i, depth + 1)) ?? [[word]];
      const chosen = ways.length * options.length > MOST ? [[word]] : options;
      if (chosen.length === 1) for (const way of ways) for (const one of chosen[0]) way.push(one);
      else ways = ways.flatMap((way) => chosen.map((option) => [...way, ...option]));
    });
    return ways;
  };
  return valuesOf(tokens[0], variables, dialect, asCommand) && writeOut(tokens, 0, 0).filter((words) => words.length > 0);
}

// The command lines that a text given to a shell stands for: `eval "$CMD"` runs what the
// line gives to CMD.
export function linesBehind(text, variables, dialect) {
  return valuesOf(text.trim(), variables, dialect, (one) => [[one]])?.map((words) => words.join(' ')) ?? [text];
}
