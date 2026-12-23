// `lab check migrations` (PROTOCOL.md section 5): the static part of the D1 migrations
// check. A migration that has run cannot be taken back, so:
// - a migration file that is on the base is not changed or removed;
// - the numbers in a migrations folder have no gap and no repeat;
// - a DROP, a RENAME or a DELETE without WHERE carries `-- lab: destructive-ok <reason>`
//   on its own line or the line above.
// Applying the migrations to a local database is the mapped `migrations` command.

import { posix } from 'node:path';

const MIGRATION = /(^|\/)migrations\/[^/]+\.sql$/i;
const MARKER = /--\s*lab:\s*destructive-ok\s+\S/i;

export const isMigration = (path) => MIGRATION.test(path);
// The number a migration's file name starts with ("0003_add_orders.sql" is 3), or null.
export function migrationNumber(path) {
  const m = /^(\d+)[_-]/.exec(posix.basename(path));
  return m ? Number.parseInt(m[1], 10) : null;
}

// Splits SQL into statements: [{text, line, endLine}]. `text` has comments removed and
// the insides of quoted strings and names blanked, so a keyword inside either is not
// read as SQL.
export function statements(sql) {
  const out = [];
  let text = '';
  let line = 1;
  let startLine = null;
  const push = (endLine) => {
    if (text.trim() !== '') out.push({ text: text.trim().replace(/\s+/g, ' '), line: startLine, endLine });
    text = '';
    startLine = null;
  };
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      i -= 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) {
        if (sql[i] === '\n') line += 1;
        i += 1;
      }
      i += 1;
      text += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      if (startLine === null) startLine = line;
      text += ch;
      i += 1;
      // A doubled quote inside a string is an escaped quote.
      while (i < sql.length && !(sql[i] === ch && sql[i + 1] !== ch)) {
        if (sql[i] === ch) i += 1;
        if (sql[i] === '\n') line += 1;
        i += 1;
      }
      text += ch;
      continue;
    }
    if (ch === ';') {
      push(line);
      continue;
    }
    if (ch === '\n') {
      line += 1;
      text += ' ';
      continue;
    }
    if (startLine === null && !/\s/.test(ch)) startLine = line;
    text += ch;
  }
  push(line);
  return out;
}

// Why a statement is destructive, or null.
export function destructive(statement) {
  const upper = statement.toUpperCase();
  if (/\bDROP\b/.test(upper)) return 'DROP';
  if (/\bRENAME\b/.test(upper)) return 'RENAME';
  if (/^DELETE\b/.test(upper) && !/\bWHERE\b/.test(upper)) return 'DELETE without WHERE';
  if (/^TRUNCATE\b/.test(upper)) return 'TRUNCATE';
  return null;
}

// Whether a migration takes something away. The marker is the lead's word, so it does not count here.
export const isDestructive = (sql) => statements(sql.replace(/\r\n/g, '\n')).some((statement) => destructive(statement.text) !== null);

// The destructive statements of one migration that carry no marker.
export function unmarked(sql) {
  const lines = sql.split('\n');
  const marked = (statement) => {
    // The marker is on a line of the statement, or alone on the line just above it. A
    // marker that trails the statement before does not reach down to this one.
    for (let n = statement.line; n <= statement.endLine; n += 1) if (MARKER.test(lines[n - 1] ?? '')) return true;
    const above = lines[statement.line - 2] ?? '';
    return above.trimStart().startsWith('--') && MARKER.test(above);
  };
  return statements(sql)
    .map((statement) => ({ ...statement, why: destructive(statement.text) }))
    .filter((statement) => statement.why !== null && !marked(statement));
}

// What is wrong with a change's migrations: a list of problems. Empty means it passes.
//   changed   [{path}] from the diff
//   baseFiles every file path on the base
//   headFiles every file path on the head
//   read      (path) => the file's text on the head, or null
export function migrationProblems({ changed, baseFiles, headFiles, read }) {
  const problems = [];
  const onBase = new Set(baseFiles.filter(isMigration));
  const onHead = new Set(headFiles.filter(isMigration));
  const touched = changed.map((file) => file.path).filter(isMigration);
  for (const path of touched) {
    if (onBase.has(path)) problems.push(`${path} is already on the base: ${onHead.has(path) ? 'a migration that may have run is not edited' : 'a migration that may have run is not removed'}. Add a new migration instead`);
  }
  // Numbers, for each folder the change touches.
  for (const dir of new Set(touched.map((path) => posix.dirname(path)))) {
    const files = [...onHead].filter((path) => posix.dirname(path) === dir).sort();
    if (files.length === 0) continue;
    const numbered = files.map((path) => ({ path, number: migrationNumber(path) }));
    for (const { path } of numbered.filter((f) => f.number === null)) problems.push(`${path} does not start with a number`);
    const numbers = numbered.filter((f) => f.number !== null).sort((a, b) => a.number - b.number);
    for (let i = 1; i < numbers.length; i += 1) {
      const [before, now] = [numbers[i - 1], numbers[i]];
      if (now.number === before.number) problems.push(`${now.path} repeats the number of ${posix.basename(before.path)}`);
      else if (now.number !== before.number + 1) problems.push(`${dir}: the numbers jump from ${before.number} to ${now.number}`);
    }
    // A new migration goes after every one that is on the base.
    const lastOld = Math.max(-1, ...numbers.filter((f) => onBase.has(f.path)).map((f) => f.number));
    for (const f of numbers.filter((f) => !onBase.has(f.path) && f.number < lastOld)) problems.push(`${f.path} is numbered before ${lastOld}, which is already on the base: it would never run where the others have`);
  }
  // Destructive statements in the migrations this change adds.
  for (const path of touched.filter((p) => onHead.has(p) && !onBase.has(p))) {
    const sql = read(path);
    if (sql === null) continue;
    for (const statement of unmarked(sql.replace(/\r\n/g, '\n'))) {
      problems.push(`${path}:${statement.line} ${statement.why} needs \`-- lab: destructive-ok <reason>\` on the line above`);
    }
  }
  return problems;
}
