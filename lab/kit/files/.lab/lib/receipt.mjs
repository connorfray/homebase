// Records kept in PR text (PROTOCOL.md section 6): the receipt in the PR body, the sticky
// review record and the sticky gate comment. Each is one HTML comment holding JSON:
//   <!-- lab-receipt:v1 {...} -->
// The PR body is the durable record, so reading is strict: two records of one kind, JSON
// that does not parse, or a value that does not fit its schema is never read as valid.

import { createHash } from 'node:crypto';

import { validate } from './schema.mjs';

export const MARKERS = { receipt: 'lab-receipt:v1', review: 'lab-review:v1', gate: 'lab-gate:v1' };

function markerFor(kind) {
  const marker = MARKERS[kind];
  if (!marker) throw new Error(`unknown record kind: ${kind}`);
  return marker;
}

function patternFor(kind) {
  return new RegExp(`<!-- ${markerFor(kind).replace('.', '\\.')} ([\\s\\S]*?) -->`, 'g');
}

// The record as one HTML comment. "<" and ">" are written as JSON escapes, so no value
// can end the comment early or open another one.
export function renderRecord(kind, value) {
  const json = JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<!-- ${markerFor(kind)} ${json} -->`;
}

// Reads the record of one kind from PR text. Returns {status, value?, errors?}:
//   none     no record
//   ok       exactly one record, which parses and fits the schema
//   many     more than one record: none of them is trusted
//   invalid  the record does not parse or does not fit the schema
export function readRecord(kind, text, schema) {
  const found = [...String(text ?? '').matchAll(patternFor(kind))];
  if (found.length === 0) return { status: 'none' };
  if (found.length > 1) return { status: 'many', errors: [`${found.length} ${markerFor(kind)} records`] };
  let value;
  try {
    value = JSON.parse(found[0][1]);
  } catch (error) {
    return { status: 'invalid', errors: [`not JSON: ${error.message}`] };
  }
  const errors = validate(schema, value).map((e) => `${e.path}: ${e.message}`);
  return errors.length > 0 ? { status: 'invalid', errors } : { status: 'ok', value };
}

// Puts the record into the text: in place of every record of that kind already there,
// or at the end.
export function upsertRecord(kind, text, value) {
  const rendered = renderRecord(kind, value);
  const body = String(text ?? '');
  let placed = false;
  const replaced = body.replace(patternFor(kind), () => {
    if (placed) return '';
    placed = true;
    return rendered;
  });
  if (placed) return replaced;
  return body.trim() === '' ? rendered : `${body.replace(/\s+$/, '')}\n\n${rendered}`;
}

// The sha256 of a kit file as text: line endings are normalized to LF first, so a
// checkout with CRLF on Windows has the same digest as the release.
export function digestText(content) {
  const text = typeof content === 'string' ? content : Buffer.from(content).toString('utf8');
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}
