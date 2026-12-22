// Reads `git diff` output (unified format, --no-renames) into files with their added and
// removed lines, for the secret scan and diff-guard (PROTOCOL.md section 5).

// git quotes a path that holds unusual characters: "a\tb.txt". Octal escapes are bytes
// of UTF-8.
function unquotePath(raw) {
  if (!(raw.startsWith('"') && raw.endsWith('"'))) return raw;
  const bytes = [];
  const body = raw.slice(1, -1);
  const simple = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] !== '\\') {
      bytes.push(...Buffer.from(body[i], 'utf8'));
    } else if (/^[0-7]{3}/.test(body.slice(i + 1))) {
      bytes.push(Number.parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(simple[body[i + 1]] ?? body.charCodeAt(i + 1));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function headerPath(line, prefix) {
  const raw = line.slice(4).replace(/\t.*$/, '');
  if (raw === '/dev/null') return null;
  const path = unquotePath(raw);
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

// Returns [{path, isNew, isDeleted, binary, added, removed, kept}], where the last three are
// lists of {line, text}: `kept` holds the unchanged lines that git shows around a change.
// `path` is the new path, or the old one for a deleted file. Line numbers are those of the
// new file, and for removed lines those of the old one.
export function parseDiff(text) {
  const files = [];
  let file = null;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = { path: null, isNew: false, isDeleted: false, binary: false, added: [], removed: [], kept: [] };
      files.push(file);
      inHunk = false;
      // A file with no content change (a mode change, an empty file) has no ---/+++ lines.
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      if (m) file.path = m[2];
    } else if (file === null) {
      // text before the first file header
    } else if (!inHunk && line.startsWith('new file mode')) {
      file.isNew = true;
    } else if (!inHunk && line.startsWith('deleted file mode')) {
      file.isDeleted = true;
    } else if (!inHunk && line.startsWith('Binary files ')) {
      file.binary = true;
    } else if (!inHunk && line.startsWith('--- ')) {
      const path = headerPath(line, 'a/');
      if (path === null) file.isNew = true;
      else file.path = path;
    } else if (!inHunk && line.startsWith('+++ ')) {
      const path = headerPath(line, 'b/');
      if (path === null) file.isDeleted = true;
      else file.path = path;
    } else if (line.startsWith('@@ ')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (!m) throw new Error(`unreadable hunk header: ${line}`);
      oldLine = Number(m[1]);
      newLine = Number(m[2]);
      inHunk = true;
    } else if (inHunk && line.startsWith('+')) {
      file.added.push({ line: newLine, text: line.slice(1) });
      newLine += 1;
    } else if (inHunk && line.startsWith('-')) {
      file.removed.push({ line: oldLine, text: line.slice(1) });
      oldLine += 1;
    } else if (inHunk && line.startsWith(' ')) {
      file.kept.push({ line: newLine, text: line.slice(1) });
      oldLine += 1;
      newLine += 1;
    }
    // "\ No newline at end of file" and blank separators need nothing.
  }
  for (const f of files) {
    if (f.path === null) throw new Error('a file in the diff has no readable path');
  }
  return files;
}
