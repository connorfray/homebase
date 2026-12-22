// Shell command reading for the guard (PROTOCOL.md section 12).
// parseCommands() breaks a command line at && || ; | |& & and newlines, and also returns
// the commands found inside subshells, command substitutions, groups and script blocks,
// so `cd app && git push` and `echo $(git push)` are each seen. tokenize() turns one
// simple command into words with the quotes removed.
//
// This is not a full shell parser. It is built to over-report: when it cannot tell, it
// returns more commands, never fewer, and it says when a quote, bracket or here-document
// never closed, since an unbalanced line may hide a command.

export const DIALECTS = ['bash', 'powershell'];

const PLACEHOLDER = '$(...)';

// Set when a quote, bracket or here-document never closes. The code below is
// synchronous, so one module-level flag per parse is safe.
let unterminated = false;

function escapeChar(dialect) {
  return dialect === 'powershell' ? '`' : '\\';
}

// Index just past the closing quote of the single-quoted string opening at `start`.
function endOfSingle(text, start, dialect) {
  let i = start + 1;
  while (i < text.length) {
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
  const esc = escapeChar(dialect);
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === esc) {
      i += 2;
    } else if (c === '"') {
      if (dialect === 'powershell' && text[i + 1] === '"') {
        i += 2;
      } else {
        return i + 1;
      }
    } else if (c === '$' && text[i + 1] === '(') {
      const end = endOfGroup(text, i + 1, dialect);
      nested.push(text.slice(i + 2, end - 1));
      i = end;
    } else if (c === '`' && dialect === 'bash') {
      const end = endOfBacktick(text, i);
      nested.push(text.slice(i + 1, end - 1));
      i = end;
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

// A bash here-document operator at `i` ("<<WORD", "<<-WORD", "<<'WORD'"), or null.
function readHeredoc(text, i) {
  if (text[i] !== '<' || text[i + 1] !== '<' || text[i + 2] === '<') return null;
  const m = /^<<-?[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][\w.-]*))/.exec(text.slice(i));
  if (!m) return null;
  const quoted = m[1] !== undefined || m[2] !== undefined || m[0].includes('\\');
  return { length: m[0].length, word: m[1] ?? m[2] ?? m[3], quoted, tabs: m[0].startsWith('<<-') };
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

// The command substitutions in text that expands like a double-quoted string.
function substitutionsIn(text, dialect) {
  const nested = [];
  const was = unterminated;
  endOfDouble(`"${text.replace(/"/g, ' ')}"`, 0, dialect, nested);
  unterminated = was;
  return nested;
}

// Index just past the bracket that closes the "(" or "{" at `start`. An unclosed group
// runs to the end of the text (returned as length + 1, so slice(…, end - 1) keeps it all).
function endOfGroup(text, start, dialect) {
  const open = text[start];
  const close = open === '(' ? ')' : '}';
  const esc = escapeChar(dialect);
  let depth = 0;
  let heredocs = [];
  let i = start;
  while (i < text.length) {
    const c = text[i];
    const doc = dialect === 'bash' ? readHeredoc(text, i) : null;
    if (c === esc) {
      i += 2;
    } else if (c === "'") {
      i = endOfSingle(text, i, dialect);
    } else if (c === '"') {
      i = endOfDouble(text, i, dialect, []);
    } else if (doc) {
      heredocs.push(doc);
      i += doc.length;
    } else if (c === '\n' && heredocs.length > 0) {
      // A here-document body is data: a quote or bracket in it closes nothing.
      i = heredocBodies(text, i + 1, heredocs).at;
      heredocs = [];
    } else {
      if (c === open) depth += 1;
      if (c === close) {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
      i += 1;
    }
  }
  unterminated = true;
  return text.length + 1;
}

// `out` is {commands, pipes}, as parseCommands() returns them.
function scan(text, dialect, out) {
  const esc = escapeChar(dialect);
  let cur = '';
  let wordStart = true;
  let heredocs = [];
  let pipe = { documents: [] };
  let i = 0;
  const flush = (piped = false) => {
    const command = cur.trim();
    // A call operator whose script block was reported on its own leaves nothing to run.
    if (command !== '' && !(dialect === 'powershell' && command === '&')) {
      out.commands.push(command);
      out.pipes.push(pipe);
      // A line that ends in `|` goes on in the next one.
      if (!piped) pipe = { documents: [] };
    }
    cur = '';
    wordStart = true;
  };
  const nest = (inner) => scan(inner, dialect, out);
  const group = (openAt) => {
    const end = endOfGroup(text, openAt, dialect);
    nest(text.slice(openAt + 1, end - 1));
    return Math.min(end, text.length);
  };

  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    const doc = dialect === 'bash' ? readHeredoc(text, i) : null;
    if (c === esc && next === '\n') {
      i += 2; // line continuation
    } else if (c === esc && next !== undefined) {
      cur += c + next;
      wordStart = false;
      i += 2;
    } else if (dialect === 'powershell' && c === '@' && (next === "'" || next === '"')) {
      // Here-string: data up to a line that starts with the closing mark.
      const close = text.indexOf(`\n${next}@`, i);
      if (close < 0) unterminated = true;
      const end = close < 0 ? text.length : close + 3;
      if (next === '"') substitutionsIn(text.slice(i + 2, end), dialect).forEach(nest);
      pipe.documents.push(text.slice(i + 2, close < 0 ? text.length : close));
      cur += "'here-string'";
      wordStart = false;
      i = end;
    } else if (c === "'") {
      const end = endOfSingle(text, i, dialect);
      cur += text.slice(i, end);
      wordStart = false;
      i = end;
    } else if (c === '"') {
      const nested = [];
      const end = endOfDouble(text, i, dialect, nested);
      nested.forEach(nest);
      cur += text.slice(i, end);
      wordStart = false;
      i = end;
    } else if (c === '#' && wordStart && !(dialect === 'powershell' && next === '>')) {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl; // comment
    } else if (c === '$' && next === '{') {
      const end = Math.min(endOfGroup(text, i + 1, dialect), text.length);
      cur += text.slice(i, end);
      wordStart = false;
      i = end;
    } else if ((c === '$' || c === '@') && next === '(') {
      i = group(i + 1);
      cur += PLACEHOLDER;
      wordStart = false;
    } else if (c === '`' && dialect === 'bash') {
      const end = endOfBacktick(text, i);
      nest(text.slice(i + 1, end - 1));
      cur += PLACEHOLDER;
      wordStart = false;
      i = Math.min(end, text.length);
    } else if (
      c === '(' ||
      (c === '{' && (dialect === 'powershell' || (wordStart && /\s/.test(next ?? ''))))
    ) {
      // A subshell, a group or a script block: its commands are reported on their own.
      // A script block that a call operator runs (`& { ... }`) leaves no word behind,
      // since everything it runs is in that report.
      const before = cur.trim();
      const calledBlock = c === '{' && dialect === 'powershell' && (before === '&' || before === '.');
      i = group(i);
      cur += before === '' || calledBlock ? '' : ` ${PLACEHOLDER} `;
      wordStart = true; // so the body of `f(){ ls; }` is a group too
    } else if (doc) {
      heredocs.push({ ...doc, pipe });
      cur += ' ';
      i += doc.length;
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
    } else if (c === '&' || c === '|') {
      const prev = text[i - 1];
      if (c === '&' && (prev === '>' || prev === '<' || next === '>')) {
        cur += c; // part of a redirect such as 2>&1 or &>
        i += 1;
      } else if (c === '&' && dialect === 'powershell' && next !== '&' && cur.trim() === '') {
        cur += c; // the call operator: the word after it is the program
        i += 1;
      } else {
        flush(c === '|' && next !== '|');
        i += next === c || (c === '|' && next === '&') ? 2 : 1;
      }
    } else {
      cur += c;
      wordStart = /\s/.test(c);
      i += 1;
    }
  }
  flush();
  if (heredocs.length > 0) unterminated = true;
}

// Every simple command in a command line, nested ones included, and whether a quote,
// bracket or here-document never closed. `pipes` holds the pipeline of each command, the
// same object for commands joined by `|`: {documents}, the texts of its here-documents and
// here-strings.
export function parseCommands(text, dialect) {
  if (!DIALECTS.includes(dialect)) throw new Error(`unknown shell dialect: ${dialect}`);
  const out = { commands: [], pipes: [] };
  unterminated = false;
  scan(String(text).replace(/\r\n/g, '\n'), dialect, out);
  return { ...out, unbalanced: unterminated };
}

export function splitCommands(text, dialect) {
  return parseCommands(text, dialect).commands;
}

// The words of one simple command, quotes removed. Redirect operators come out as their
// own tokens (">", ">>", "<", "<<", with any file-descriptor digits dropped), so the word
// after one is the file it writes or reads.
export function tokenize(command, dialect) {
  if (!DIALECTS.includes(dialect)) throw new Error(`unknown shell dialect: ${dialect}`);
  const esc = escapeChar(dialect);
  const tokens = [];
  let cur = '';
  let has = false;
  const push = () => {
    if (has) tokens.push(cur);
    cur = '';
    has = false;
  };
  let i = 0;
  while (i < command.length) {
    const c = command[i];
    if (/\s/.test(c)) {
      push();
      i += 1;
    } else if (c === esc && i + 1 < command.length) {
      cur += command[i + 1];
      has = true;
      i += 2;
    } else if (c === "'") {
      const end = endOfSingle(command, i, dialect);
      const closed = end - 1 > i && command[end - 1] === "'";
      const inner = command.slice(i + 1, closed ? end - 1 : end);
      cur += dialect === 'powershell' ? inner.replace(/''/g, "'") : inner;
      has = true;
      i = end;
    } else if (c === '"') {
      const end = endOfDouble(command, i, dialect, []);
      const closed = end - 1 > i && command[end - 1] === '"';
      const inner = command.slice(i + 1, closed ? end - 1 : end);
      cur +=
        dialect === 'powershell'
          ? inner.replace(/""/g, '"').replace(/`([\s\S])/g, '$1')
          : inner.replace(/\\(["\\$`])/g, '$1');
      has = true;
      i = end;
    } else if (c === '>' || c === '<') {
      if (/^(\d*|&)$/.test(cur)) {
        cur = ''; // a file-descriptor prefix such as 2> or &>
        has = false;
      }
      push();
      let op = c;
      i += 1;
      if (command[i] === c) {
        op += c;
        i += 1;
      }
      if (command[i] === '&' || command[i] === '|') i += 1;
      tokens.push(op);
    } else {
      cur += c;
      has = true;
      i += 1;
    }
  }
  push();
  return tokens;
}
