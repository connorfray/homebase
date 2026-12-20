// `lab notebook lint` (PROTOCOL.md section 11): checks the project notebook, docs/lab/,
// without a model. Pages cite code in frontmatter; a citation that no longer matches the
// code is stale. Stale citations warn, and fail only when this change touched the cited
// file, so the PR that moves the code also fixes the page.

import { createHash } from 'node:crypto';

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const NOTEBOOK = 'docs/lab/';
// Lines and bytes each page may hold. Orientation stays small on purpose.
export const BUDGETS = {
  'docs/lab/index.md': { lines: 150, bytes: 8 * 1024 },
  'docs/lab/glossary.md': { lines: 150 },
  'docs/lab/pitfalls.md': { lines: 250 },
  'docs/lab/standards.md': { lines: 150 },
};
const ADR = /^docs\/lab\/decisions\/\d{4}-[a-z0-9-]+\.md$/;
const ADR_MAX_LINES = 60;

// Splits a page into its frontmatter fields and its body. The evidence list is a JSON
// array, which is also valid YAML, on one line or several.
export function readPage(text) {
  const clean = String(text).replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(clean);
  if (!m) return { fields: {}, evidence: [], body: clean };
  const fields = {};
  let evidence = [];
  const lines = m[1].split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const at = lines[i].indexOf(':');
    if (at <= 0) continue;
    const key = lines[i].slice(0, at).trim();
    let value = lines[i].slice(at + 1).trim();
    if (key === 'x-lab-evidence') {
      while (!value.endsWith(']') && i + 1 < lines.length) value += `\n${lines[(i += 1)]}`;
      evidence = JSON.parse(value); // throws on a list that is not JSON: the caller reports it
    } else {
      fields[key] = value;
    }
  }
  return { fields, evidence, body: clean.slice(m[0].length) };
}

// The sha256 a citation of these lines should carry: the lines as LF text.
export function spanDigest(fileText, lines) {
  const m = /^(\d+)(?:-(\d+))?$/.exec(String(lines));
  if (!m) return null;
  const all = String(fileText).replace(/\r\n/g, '\n').split('\n');
  const start = Number(m[1]);
  const end = Number(m[2] ?? m[1]);
  if (start < 1 || end < start || end > all.length) return null;
  return sha256(all.slice(start - 1, end).join('\n'));
}

// The files the pitfalls page cites: a change to one of them is at least standard.
export function pitfallCites(pitfallsText) {
  const paths = [];
  for (const line of String(pitfallsText ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const m = /^- cites:[ \t]*(.+)$/.exec(line.trim());
    if (m) paths.push(...m[1].split(',').map((p) => p.trim()).filter((p) => p !== '' && !p.startsWith('<')));
  }
  return [...new Set(paths)];
}

// Lints the notebook.
//   head     {path: text} for every file under docs/lab/ at the head
//   base     the same at the merge base (empty for a first install)
//   readFile (path) => text | null: any file of the repository at the head
//   changed  the paths this change touched
//   imported files a CLAUDE.md or AGENTS.md imports
// Returns {errors, warnings}.
export function lintNotebook({ head, base = {}, readFile, changed = [], imported = [] }) {
  const errors = [];
  const warnings = [];
  const touched = new Set(changed);

  for (const [path, budget] of Object.entries(BUDGETS)) {
    const text = head[path];
    if (text === undefined) continue;
    const lines = text.replace(/\r\n/g, '\n').trimEnd().split('\n').length;
    if (lines > budget.lines) errors.push(`${path}: ${lines} lines, over its budget of ${budget.lines}`);
    if (budget.bytes && Buffer.byteLength(text) > budget.bytes) errors.push(`${path}: over its budget of ${budget.bytes / 1024} KB`);
  }
  // Notebook pages are reference a session chooses to read. Imported, they would load
  // into every session as instructions.
  for (const path of imported) {
    if (path.toLowerCase().startsWith(NOTEBOOK)) errors.push(`${path} is imported by a CLAUDE.md or AGENTS.md: never @import notebook pages`);
  }

  for (const [path, text] of Object.entries(head)) {
    let page;
    try {
      page = readPage(text);
    } catch (error) {
      errors.push(`${path}: the x-lab-evidence list is not a JSON array (${error.message})`);
      continue;
    }
    for (const cite of Array.isArray(page.evidence) ? page.evidence : []) {
      const label = `${path}: citation ${cite?.id ?? '(no id)'}`;
      if (typeof cite?.path !== 'string' || typeof cite?.id !== 'string') {
        errors.push(`${label} needs an id and a path`);
        continue;
      }
      const stale = (why) => (touched.has(cite.path) ? errors : warnings).push(`${label} is stale: ${why}${touched.has(cite.path) ? ' (this change touched the file: update the page)' : ''}`);
      const file = readFile(cite.path);
      if (file === null) {
        stale(`${cite.path} does not exist`);
        continue;
      }
      if (typeof cite.symbol === 'string' && !file.includes(cite.symbol)) stale(`${cite.symbol} is not in ${cite.path}`);
      if (cite.lines !== undefined || cite.span_sha256 !== undefined) {
        const digest = spanDigest(file, cite.lines);
        if (digest === null) stale(`lines ${cite.lines} are not in ${cite.path}`);
        else if (digest !== cite.span_sha256) stale(`lines ${cite.lines} of ${cite.path} changed`);
      }
    }

    if (ADR.test(path)) {
      const lines = text.replace(/\r\n/g, '\n').trimEnd().split('\n').length;
      if (lines > ADR_MAX_LINES) errors.push(`${path}: ${lines} lines, over ${ADR_MAX_LINES}`);
      if (!['proposed', 'accepted', 'deprecated'].includes(page.fields.status)) errors.push(`${path}: status must be proposed, accepted or deprecated`);
      if (page.fields.status === 'deprecated' && !page.fields.superseded_by) errors.push(`${path}: a deprecated decision names what superseded it (superseded_by)`);
      // Once accepted, a decision's text does not change: a new record supersedes it.
      const before = base[path] === undefined ? null : readPage(base[path]);
      if (before !== null && before.fields.status !== 'proposed' && before.body.trim() !== page.body.trim()) {
        errors.push(`${path}: an accepted decision is immutable. Write a new record and mark this one deprecated`);
      }
    }
  }
  for (const path of Object.keys(base)) {
    if (ADR.test(path) && head[path] === undefined && readPage(base[path]).fields.status !== 'proposed') {
      errors.push(`${path}: an accepted decision was deleted. Mark it deprecated instead`);
    }
  }

  // Each pitfall names what enforces it: an invariant with no check is only a hope.
  const pitfalls = head['docs/lab/pitfalls.md'];
  if (pitfalls !== undefined) {
    const withoutFences = pitfalls.replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, '');
    for (const entry of withoutFences.split(/^## /m).slice(1)) {
      const name = entry.split('\n')[0].trim();
      if (!/^P-\d+\b/.test(name)) continue;
      for (const field of ['rule', 'enforced_by']) {
        // Spaces only after the colon: an empty field must not read the next line as its value.
        const m = new RegExp(`^- ${field}:[ \\t]*(.*)$`, 'm').exec(entry);
        if (!m || m[1].trim() === '' || m[1].trim().startsWith('<')) errors.push(`docs/lab/pitfalls.md: ${name.split(' ')[0]} has no ${field}`);
      }
    }
  }
  return { errors, warnings };
}
