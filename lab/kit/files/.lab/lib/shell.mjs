// Shell command reading for the guard (PROTOCOL.md section 12).
// parseCommands() breaks a command line at && || ; | |& & and newlines, and also returns
// the commands found inside subshells, command substitutions, groups and script blocks,
// so `cd app && git push` and `echo $(git push)` are each seen. readCommand() turns one
// simple command into its words, the files its redirects write and the texts its
// here-strings put on its input.
//
// This is not a full shell parser. Where it cannot tell, it returns a command too many
// rather than one too few, and it says when a quote, bracket or here-document never closed,
// since an unbalanced line may hide a command.

// The escape character of each dialect. `cmd` is what `cmd /c` reads.
const ESCAPE = { bash: '\\', powershell: '`', cmd: '^' };
export const DIALECTS = Object.keys(ESCAPE);

// What scan() leaves in place of a substitution or a group, and of a PowerShell here-string.
export const PLACEHOLDER = '$(...)';
export const HERE_STRING = 'here-string';

// Set when a quote, bracket or here-document never closes. The code below is
// synchronous, so one module-level flag per parse is safe.
let unterminated = false;
let nesting = 0; // how many expressions endOfExpression() is in

const hasSingleQuotes = (dialect) => dialect !== 'cmd';
const hasSubstitutions = (dialect) => dialect !== 'cmd';

// Index just past the closing quote of the single-quoted string opening at `start`. In
// bash's $'...' form (`ansi`) a backslash escapes.
function endOfSingle(text, start, dialect, ansi = false) {
  let i = start + 1;
  while (i < text.length) {
    if (ansi && text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === "'") {
      if (dialect === 'powershell' && text[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  unterminated = true;
  return text.length;
}

// Index just past the closing quote of the double-quoted string opening at `start`.
// Command substitutions inside it still run, so their contents go to `nested`.
function endOfDouble(text, start, dialect, nested) {
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === ESCAPE[dialect] && dialect !== 'cmd') {
      i += 2;
    } else if (c === '"') {
      if (dialect === 'powershell' && text[i + 1] === '"') {
        i += 2;
      } else {
        return i + 1;
      }
    } else if ((c === '$' && text[i + 1] === '(') || (c === '`' && dialect === 'bash')) {
      i = hasSubstitutions(dialect) ? endOfSubstitution(text, i, dialect, nested) : i + 1;
    } else {
      i += 1;
    }
  }
  unterminated = true;
  return text.length;
}

function endOfBacktick(text, start) {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === '\\') i += 2;
    else if (text[i] === '`') return i + 1;
    else i += 1;
  }
  unterminated = true;
  return text.length + 1;
}

// Index just past the `$(...)`, `$((...))` or `...` in backticks at `start`. What it runs
// goes to `nested`.
function endOfSubstitution(text, start, dialect, nested) {
  if (text[start] === '`') {
    const end = endOfBacktick(text, start);
    nested.push(text.slice(start + 1, end - 1));
    return end;
  }
  const arithmetic = dialect === 'bash' ? endOfExpression(text, start + 1, nested) : -1;
  if (arithmetic >= 0) return arithmetic;
  const end = endOfGroup(text, start + 1, dialect);
  nested.push(text.slice(start + 2, end - 1));
  return end;
}

// Index just past the bash arithmetic `((...))` or test `[[...]]` at `start`, or -1 when
// there is none: `((ls); ls)` is a subshell in a subshell. A `<`, `&&` or `(` in one is no
// shell operator, but its substitutions run and go to `nested`.
function endOfExpression(text, start, nested) {
  const open = text.slice(start, start + 2);
  if ((open !== '((' && open !== '[[') || nesting > 6) return -1; // each level is read twice
  const was = unterminated;
  nesting += 1;
  const inner = [];
  let depth = 0;
  let i = start + 2;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') i += 2;
    else if (c === "'") i = endOfSingle(text, i, 'bash');
    else if (c === '"') i = endOfDouble(text, i, 'bash', inner);
    else if (c === '`' || (c === '$' && text[i + 1] === '(')) i = endOfSubstitution(text, i, 'bash', inner);
    else {
      if (open === '[[' && text.startsWith(']]', i) && /\s/.test(text[i - 1]) && /^($|[\s;&|)])/.test(text.slice(i + 2, i + 3))) depth = -1;
      if (open === '((' && c === '(') depth += 1;
      if (open === '((' && c === ')') depth -= 1;
      if (depth < 0) {
        if (!text.startsWith(open === '((' ? '))' : ']]', i)) break;
        nested.push(...inner);
        nesting -= 1;
        return i + 2;
      }
      i += 1;
    }
  }
  nesting -= 1;
  unterminated = was;
  return -1;
}

// A bash here-document operator at `i` ("<<WORD", "<<-WORD", "<<'WORD'"), or null.
function readHeredoc(text, i) {
  if (text[i] !== '<' || text[i + 1] !== '<' || text[i + 2] === '<') return null;
  const m = /^<<-?[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][\w.-]*))/.exec(text.slice(i, i + 200));
  if (!m) return null;
  const quoted = m[1] !== undefined || m[2] !== undefined || m[0].includes('\\');
  return { length: m[0].length, word: m[1] ?? m[2] ?? m[3], quoted, tabs: m[0].startsWith('<<-') };
}

// A PowerShell here-string at `i`, which runs up to a line that starts with its closing
// mark, or null: its text and where it ends.
function readHereString(text, i) {
  if (text[i] !== '@') return null;
  const open = /^@(['"])[ \t]*\n/.exec(text.slice(i, i + 200));
  if (!open) return null;
  const from = i + open[0].length;
  const close = text.indexOf(`\n${open[1]}@`, from - 1);
  if (close < 0) unterminated = true;
  return { body: text.slice(from, close < 0 ? text.length : Math.max(from, close)), expands: open[1] === '"', end: close < 0 ? text.length : close + 3 };
}

// Reads the here-document bodies that start at `i` (the first character after a newline).
// Returns where the text continues and each body.
function heredocBodies(text, i, heredocs) {
  let at = i;
  const bodies = [];
  for (const doc of heredocs) {
    let body = '';
    let closed = false;
    while (at < text.length && !closed) {
      const nl = text.indexOf('\n', at);
      const end = nl < 0 ? text.length : nl;
      const raw = text.slice(at, end);
      const line = doc.tabs ? raw.replace(/^\t+/, '') : raw;
      at = nl < 0 ? text.length : nl + 1;
      if (line === doc.word) closed = true;
      else body += `${raw}\n`;
    }
    if (!closed) unterminated = true;
    bodies.push(body);
  }
  return { at, bodies };
}

// The command substitutions in the body of a here-document or here-string, where a quote is
// a character like any other, or, with `quotes`, in a list of words.
function substitutionsIn(text, dialect, quotes = false) {
  const nested = [];
  const was = unterminated;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === ESCAPE[dialect]) i += 2;
    else if (quotes && c === "'") i = endOfSingle(text, i, dialect, dialect === 'bash' && text[i - 1] === '$');
    else if (quotes && c === '"') i = endOfDouble(text, i, dialect, nested);
    else if ((c === '$' && text[i + 1] === '(') || (c === '`' && dialect === 'bash')) i = endOfSubstitution(text, i, dialect, nested);
    else i += 1;
  }
  unterminated = was;
  return nested;
}

// Where the comment at `i` ends, or -1 when there is none. `wordStart` says that a word may
// start here: a # inside a word is a character of it.
function endOfComment(text, i, dialect, wordStart) {
  if (dialect === 'cmd') return -1;
  if (dialect === 'powershell' && text.startsWith('<#', i)) {
    const end = text.indexOf('#>', i);
    return end < 0 ? text.length : end + 2;
  }
  if (text[i] !== '#' || !wordStart) return -1;
  const end = text.indexOf('\n', i);
  return end < 0 ? text.length : end;
}

// True when the ")" at `at` ends the pattern of a `case` branch, as in `$(case $x in a) ls;;
// esac)`, and so closes no bracket.
function endsPattern(text, start, at) {
  if (text[at] !== ')' || text.indexOf('esac', at) < 0) return false;
  const before = text.slice(start + 1, at);
  const count = (pattern) => before.match(pattern)?.length ?? 0;
  return count(/(?:^|[\s;&|(){}])case\s[^\n;]*?\sin(?=\s)/g) > count(/(?:^|[\s;&|(){}])esac(?![\w-])/g);
}

// True when a bash command may start at `i`, where alone `{` and `}` are more than letters.
function atCommand(text, i) {
  const before = text.slice(Math.max(0, i - 200), i);
  return /(?:^|(?<=(?:^|[^\\])(?:\\\\)*)[;&|\n()])[ \t]*$|(?:^|[\s;&|(){}])(?:then|do|else|elif|if|while|until|time|coproc(?:[ \t]+\w+)?|!|fi|done|esac|\{|\})[ \t]+$/.test(before);
}

// Index just past the bracket that closes the "(" or "{" at `start`. An unclosed group
// runs to the end of the text (returned as length + 1, so slice(…, end - 1) keeps it all).
function endOfGroup(text, start, dialect) {
  const open = text[start];
  const close = open === '(' ? ')' : '}';
  const bash = dialect === 'bash';
  const expansion = open === '{' && text[start - 1] === '$'; // `${x%% #*}` holds no comment
  const opened = []; // where each bracket that is still open stands
  const counts = (i) => {
    if (!bash || i === start) return true;
    if (open === '(') return text[i] === '(' || !endsPattern(text, opened.at(-1), i);
    if (expansion) return text[i] === '}';
    return atCommand(text, i) && /^($|[\s;&|()<>])/.test(text.slice(i + 1, i + 2));
  };
  let heredocs = [];
  let i = start;
  while (i < text.length) {
    const c = text[i];
    const doc = bash && !expansion ? readHeredoc(text, i) : null;
    const comment = expansion ? -1 : endOfComment(text, i, dialect, i > start && /[\s;&|(){}]/.test(text[i - 1]));
    const hereString = dialect === 'powershell' ? readHereString(text, i) : null;
    if (c === ESCAPE[dialect]) {
      i += 2;
    } else if (hereString) {
      i = hereString.end;
    } else if (c === "'" && hasSingleQuotes(dialect)) {
      i = endOfSingle(text, i, dialect, bash && text[i - 1] === '$');
    } else if (c === '"') {
      i = endOfDouble(text, i, dialect, []);
    } else if (doc) {
      heredocs.push(doc);
      i += doc.length;
    } else if (bash && text.startsWith('<<<', i)) {
      i += 3;
    } else if (c === '$' && text[i + 1] === '{') {
      i = endOfGroup(text, i + 1, dialect);
    } else if (bash && c === '$' && text[i + 1] === '(') {
      i = endOfSubstitution(text, i, dialect, []);
    } else if (comment >= 0) {
      i = comment;
    } else if (c === '\n' && heredocs.length > 0) {
      // A here-document body is data: a quote or bracket in it closes nothing.
      i = heredocBodies(text, i + 1, heredocs).at;
      heredocs = [];
    } else {
      // `((1 << n))` holds no here-document.
      const expression = bash && c === '(' && i > start && !/[<>]/.test(text[i - 1]) ? endOfExpression(text, i, []) : -1;
      if (expression >= 0) {
        i = expression;
        continue;
      }
      if (c === open && counts(i)) opened.push(i);
      if (c === close && counts(i)) {
        opened.pop();
        if (opened.length === 0) return i + 1;
      }
      i += 1;
    }
  }
  unterminated = true;
  return text.length + 1;
}

// The redirect operators of each dialect, the longest first.
const OPERATORS = { bash: /<<<|<<|<>|<&|<|&>>|&>|>>|>&|>\||>/y, powershell: />>|>&|>/y, cmd: /<&|<|>>|>&|>/y };

function operatorAt(text, i, dialect) {
  if (text[i] !== '<' && text[i] !== '>' && text[i] !== '&') return '';
  OPERATORS[dialect].lastIndex = i;
  return OPERATORS[dialect].exec(text)?.[0] ?? '';
}

// Words after which a command starts: a group or a test behind them is no argument.
const BEFORE_COMMAND = /^(?:(?:then|do|else|elif|if|while|until|time(?:\s+-p)?|coproc(?:\s+\w+)?|!)(?:\s+|$))*$/;
// The pattern of a `case` branch, behind which one starts too: `case $x in a)`, `*.ts)`.
const BRANCH = /^(?:case\s[\s\S]*\sin\s+)?(?:\$\(\.\.\.\)|[^()\s][^()]*\))$/;
const mayStart = (before) => BEFORE_COMMAND.test(before) || (before.endsWith(')') && BRANCH.test(before));
// The words before the body of a function, or of a `for ((...))`.
const BEFORE_BODY = /^(?:function\s+\S+(?:\s+\$\(\.\.\.\))?|[^\s$]+\s+\$\(\.\.\.\)|for)$/;
// The PowerShell words after whose brackets a new statement may start on the same line.
const OPENS_BLOCK = /^(?:if|elseif|else|foreach|for|while|switch|do|until|try|catch|finally|trap|function|filter|begin|process|end)(?![\w-])/i;
const OPENS_PARAMETERS = /(?:^|[\s\]])param$/i;
// The start of a list that a name gets: `files=(` or `declare -a files+=(`, and in PowerShell
// `$files = @(` or `foreach ($f in @(`.
const LIST = {
  bash: /(?:^|\s)([A-Za-z_]\w*)(?:\[[^\]\s]*\])?(\+?)=$/,
  powershell: /\$\{?(?:\w+:)?(\w+)\}?\s*(?:(\+?)=|(\sin))\s*$/i,
};

// `out` is {commands, pipes, lists}, as parseCommands() returns them.
function scan(text, dialect, out) {
  const escape = ESCAPE[dialect];
  const bash = dialect === 'bash';
  const powershell = dialect === 'powershell';
  let cur = '';
  let wordStart = true;
  let heredocs = [];
  let pipe = { documents: [] };
  let i = 0;
  const flush = (piped = false) => {
    const command = cur.trim();
    // A call operator whose script block was reported on its own leaves nothing to run.
    if (command !== '' && !(powershell && command === '&')) {
      out.commands.push(command);
      out.pipes.push(pipe);
      // A line that ends in `|` goes on in the next one.
      if (!piped) pipe = { documents: [] };
    }
    cur = '';
    wordStart = true;
  };
  const nest = (inner) => scan(inner, dialect, out);
  // Notes the list between the brackets `from` and `end` when a name gets it.
  const list = (from, end) => {
    const [, name, plus, loop] = LIST[dialect]?.exec(cur.slice(-200)) ?? [];
    if (name !== undefined) out.lists.push({ name, text: text.slice(from + 1, end - 1), isAdded: plus === '+', isLoop: loop !== undefined });
    return name !== undefined;
  };
  // Takes the text up to `end` into the current word.
  const take = (end) => {
    cur += text.slice(i, end);
    wordStart = false;
    i = Math.min(end, text.length);
  };

  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    const doc = bash ? readHeredoc(text, i) : null;
    const comment = endOfComment(text, i, dialect, wordStart);
    const operator = operatorAt(text, i, dialect);
    const hereString = powershell ? readHereString(text, i) : null;
    if (c === escape && next === '\n') {
      i += 2; // line continuation
    } else if (c === escape && next !== undefined) {
      take(i + 2);
    } else if (hereString) {
      if (hereString.expands) substitutionsIn(hereString.body, dialect).forEach(nest);
      pipe.documents.push(hereString.body);
      cur += `'${HERE_STRING}'`;
      wordStart = false;
      i = hereString.end;
    } else if (bash && c === '$' && next === "'") {
      take(endOfSingle(text, i + 1, dialect, true));
    } else if (c === "'" && hasSingleQuotes(dialect)) {
      take(endOfSingle(text, i, dialect));
    } else if (c === '"') {
      const nested = [];
      const end = endOfDouble(text, i, dialect, nested);
      nested.forEach(nest);
      take(end);
    } else if (comment >= 0) {
      i = comment;
    } else if (c === '$' && next === '{') {
      const end = endOfGroup(text, i + 1, dialect);
      substitutionsIn(text.slice(i + 2, end - 1), dialect, true).forEach(nest); // `${x:-$(ls)}`
      take(end);
    } else if (hasSubstitutions(dialect) && (((c === '$' || c === '@') && next === '(') || (c === '`' && bash))) {
      const nested = [];
      const end = endOfSubstitution(text, i, dialect, nested);
      if (c === '@') list(i + 1, end);
      nested.forEach(nest);
      cur += PLACEHOLDER;
      i = Math.min(end, text.length);
      wordStart = false;
    } else if (bash && c === '(' && LIST.bash.test(cur.slice(-200))) {
      const end = endOfGroup(text, i, dialect);
      list(i, end);
      substitutionsIn(text.slice(i + 1, end - 1), dialect, true).forEach(nest);
      cur += '()';
      i = Math.min(end, text.length);
    } else if (c === '(' || (c === '{' && (powershell || (wordStart && /\s/.test(next ?? '') && (mayStart(cur.trim()) || BEFORE_BODY.test(cur.trim())))))) {
      // Arithmetic, or a subshell, a group or a script block, whose commands are reported on
      // their own. Where a command may start they leave no word behind, nor does a script
      // block that a call operator runs (`& { ... }`).
      const before = cur.trim();
      const nested = [];
      let end = bash && !/[<>]$/.test(cur) ? endOfExpression(text, i, nested) : -1; // `<((` opens a subshell
      if (end < 0) {
        end = endOfGroup(text, i, dialect);
        nested.push(text.slice(i + 1, end - 1));
      }
      if (powershell && c === '(') list(i, end);
      nested.forEach(nest);
      const leavesNothing = bash ? mayStart(before) || before === 'for' : before === '' || (c === '{' && powershell && (before === '&' || before === '.'));
      cur += leavesNothing ? ' ' : ` ${PLACEHOLDER} `;
      wordStart = true; // so the body of `f(){ ls; }` is a group too
      if (powershell && (c === '{' ? OPENS_BLOCK.test(before) : OPENS_PARAMETERS.test(before))) flush();
      i = Math.min(end, text.length);
    } else if (bash && wordStart && c === '[' && next === '[' && mayStart(cur.trim())) {
      const nested = [];
      const end = endOfExpression(text, i, nested);
      nested.forEach(nest);
      cur += end < 0 ? '[[' : '[[ ]]';
      i = end < 0 ? i + 2 : end;
      wordStart = false;
    } else if (doc) {
      heredocs.push({ ...doc, pipe });
      cur += ' ';
      i += doc.length;
    } else if (operator !== '') {
      take(i + operator.length);
    } else if (c === '\n') {
      flush();
      i += 1;
      if (heredocs.length > 0) {
        const { at, bodies } = heredocBodies(text, i, heredocs);
        heredocs.forEach((d, n) => {
          d.pipe.documents.push(bodies[n]);
          // The body of an unquoted here-document still expands substitutions.
          if (!d.quoted) substitutionsIn(bodies[n], dialect).forEach(nest);
        });
        heredocs = [];
        i = at;
      }
    } else if (c === ';') {
      flush();
      i += 1;
    } else if (c === '&' && powershell && next !== '&' && cur.trim() === '') {
      take(i + 1); // the call operator: the word after it is the program
      wordStart = true;
    } else if (c === '&' || c === '|') {
      flush(c === '|' && next !== '|');
      i += next === c || (c === '|' && next === '&') ? 2 : 1;
    } else {
      cur += c;
      wordStart = /\s/.test(c);
      i += 1;
    }
  }
  flush();
  if (heredocs.length > 0) unterminated = true;
}

function known(dialect) {
  if (!DIALECTS.includes(dialect)) throw new Error(`unknown shell dialect: ${dialect}`);
}

// Every simple command in a command line, nested ones included, and whether a quote,
// bracket or here-document never closed. `pipes` holds the pipeline of each command, the
// same object for commands joined by `|`: {documents}, the texts of its here-documents and
// of its PowerShell here-strings, each of which leaves the word HERE_STRING. `lists` holds
// the lists in brackets that the line gives to a name: {name, text}, with `isAdded` for
// `name+=(...)` and `isLoop` for one that a PowerShell loop goes through.
export function parseCommands(text, dialect) {
  known(dialect);
  const out = { commands: [], pipes: [], lists: [] };
  unterminated = false;
  scan(String(text).replace(/\r\n/g, '\n'), dialect, out);
  return { ...out, unbalanced: unterminated };
}

export function splitCommands(text, dialect) {
  return parseCommands(text, dialect).commands;
}

const ANSI_ESCAPES = { n: '\n', t: '\t', r: '\r' };

// The word that starts at `start`, quotes removed, and where it ends: at a space, or at what
// `ends` matches.
function readWord(command, start, dialect, ends = /\s/) {
  let word = '';
  let i = start;
  while (i < command.length && !ends.test(command[i]) && operatorAt(command, i, dialect) === '') {
    const c = command[i];
    const ansi = dialect === 'bash' && c === '$' && command[i + 1] === "'";
    if (c === ESCAPE[dialect] && i + 1 < command.length) {
      word += command[i + 1];
      i += 2;
    } else if (ansi || (c === "'" && hasSingleQuotes(dialect)) || c === '"') {
      const from = ansi ? i + 1 : i;
      const end = c === '"' ? endOfDouble(command, i, dialect, []) : endOfSingle(command, from, dialect, ansi);
      const closed = end - 1 > from && command[end - 1] === command[from];
      const inner = command.slice(from + 1, closed ? end - 1 : end);
      if (ansi) word += inner.replace(/\\([\s\S])/g, (_, e) => ANSI_ESCAPES[e] ?? e);
      else if (dialect === 'cmd') word += inner;
      else if (dialect === 'powershell') word += c === '"' ? inner.replace(/""/g, '"').replace(/`([\s\S])/g, '$1') : inner.replace(/''/g, "'");
      else word += c === '"' ? inner.replace(/\\(["\\$`\n])/g, (_, e) => (e === '\n' ? '' : e)) : inner;
      i = end;
    } else if (c === '$' && command[i + 1] === '{') {
      const end = Math.min(endOfGroup(command, i + 1, dialect), command.length);
      word += command.slice(i, end);
      i = end;
    } else {
      word += c;
      i += 1;
    }
  }
  return { word, end: i };
}

// A redirect with the number, `*` or `{name}` in front of it: `2>`, `*>`, `&>>`.
const REDIRECT = { bash: /(?:\d*|\{\w+\})(?=[<>])|(?=&>)/y, powershell: /[*\d]?(?=>)/y, cmd: /\d?(?=[<>])/y };

function redirectAt(command, i, dialect) {
  REDIRECT[dialect].lastIndex = i;
  const prefix = REDIRECT[dialect].exec(command);
  if (!prefix) return null;
  const at = i + prefix[0].length;
  const operator = operatorAt(command, at, dialect);
  return operator === '' ? null : { operator, end: at + operator.length };
}

// What a PowerShell statement assigns to, up to its `=`: `$x =`, `[string]$x =`,
// `$env:CI +=`, `$a, $b =`, and `name =` in a hashtable.
const VARIABLE = String.raw`(?:\[(?:[^[\]]|\[[^\]]*\])*\]\s*)*\$(?:\{[^}]*\}|[\w:?^$]+)(?:\.[\w-]+|\[[^\]]*\])*`;
const ASSIGNMENT = new RegExp(String.raw`^\s*(?:(${VARIABLE}(?:\s*,\s*${VARIABLE})*)\s*|(?:"[^"\n]*"|'[^'\n]*'|[\w.-]+)\s+)(?:[-+*/%]|\?\?)?=(?!=)\s*`);
// The start of a PowerShell statement that is a value, such as "text", $x.Count or 1..3. No
// value goes on with a word: `$x push` is a line whose variable was filled in before it ran,
// as in `iex "$x push"`.
const VALUE = /^\s*(?:["'@![]|\$(?!\{?[\w:]+\}?\s+[a-z])|-(?:not|bnot)\b|\d[\d.]*(?:[kmgt]b)?(?![\w]))/i;

// Reads one simple command.
//   words    its words, quotes removed and redirects left out
//   outputs  the files its redirects write
//   inputs   the texts of its here-strings (`<<< "text"`)
//   sets     PowerShell: what it assigns to, such as `$env:CI`, or, with `isLoop`, the
//            variable of a loop, as in `foreach ($file in $files)`
//   values   PowerShell: the words of a statement that is a value, such as 'a', 'b'. It runs
//            no command, so it has no `words`
//   text     PowerShell: what a statement prints that is one string, or strings in a list
export function readCommand(command, dialect) {
  known(dialect);
  const read = { words: [], outputs: [], inputs: [], sets: [], isLoop: false, values: undefined, text: undefined };
  let i = 0;
  let isValue = false;
  if (dialect === 'powershell') {
    for (let more = true; more; ) {
      const m = ASSIGNMENT.exec(command.slice(i)) ?? /^\s*(?:return|(\$\w+)(\s+in))\s+(?=\S)/i.exec(command.slice(i));
      if (m?.[1]) read.sets.push(m[1]);
      if (m?.[2]) read.isLoop = true;
      i += m?.[0].length ?? 0;
      more = Boolean(m);
    }
    isValue = VALUE.test(command.slice(i));
    const call = /^\s*&(?!&)/.exec(command.slice(i));
    if (call) {
      read.words.push('&');
      i += call[0].length;
    }
  }
  let commas = 0;
  while (i < command.length) {
    const isComma = isValue && command[i] === ',';
    if (isComma || /\s/.test(command[i])) {
      if (isComma) commas += 1;
      i += 1;
      continue;
    }
    const redirect = redirectAt(command, i, dialect);
    if (redirect === null) {
      const { word, end } = readWord(command, i, dialect, isValue ? /[\s,]/ : undefined);
      read.words.push(word);
      i = Math.max(end, i + 1);
      continue;
    }
    const { operator } = redirect;
    let at = redirect.end;
    while (/[ \t]/.test(command[at] ?? '')) at += 1;
    const { word, end } = readWord(command, at, dialect);
    i = Math.max(end, redirect.end);
    if (operator === '<<<') read.inputs.push(word);
    // `2>&1` and `>&-` name no file.
    else if (operator !== '<' && operator !== '<<' && operator !== '<&' && !(operator === '>&' && /^(\d+-?|-)$/.test(word)) && word !== '') read.outputs.push(word);
  }
  if (isValue) {
    read.values = read.words;
    if (read.words.length === commas + 1) read.text = read.words.join('\n');
    read.words = [];
  }
  return read;
}
