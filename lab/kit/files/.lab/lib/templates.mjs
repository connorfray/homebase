// Fills the kit's templates (.lab/templates/*.md). A slot is {{name}}. Rendering is one
// pass: a value is inserted as it is and never read for slots itself, so text from a
// diff or from Connor's words cannot pull another value into the page. A slot with no
// value, or a value with no slot, throws.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATES = join(dirname(dirname(fileURLToPath(import.meta.url))), 'templates');
const SLOT = /\{\{([a-zA-Z][a-zA-Z0-9]*)\}\}/g;

export const TEMPLATE_NAMES = ['brief', 'door', 'review-brief', 'scout-brief', 'pr-body', 'card'];

export function loadTemplate(name) {
  if (!TEMPLATE_NAMES.includes(name)) throw new Error(`unknown template: ${name}`);
  return readFileSync(join(TEMPLATES, `${name}.md`), 'utf8').replace(/\r\n/g, '\n');
}

// The slot names a template uses, each once, in order of first use.
export function slotsOf(template) {
  return [...new Set([...template.matchAll(SLOT)].map((m) => m[1]))];
}

export function render(template, values) {
  const slots = slotsOf(template);
  for (const name of slots) {
    if (typeof values[name] !== 'string') throw new Error(`template slot {{${name}}} has no text value`);
  }
  for (const name of Object.keys(values)) {
    if (!slots.includes(name)) throw new Error(`the template has no slot {{${name}}}`);
  }
  return template.replace(SLOT, (_, name) => values[name]);
}
