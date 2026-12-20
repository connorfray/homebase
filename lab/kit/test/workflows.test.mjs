// Static checks of homebase's own kit-test workflow (PROTOCOL.md sections 5, 14 and 15).
// The kit's installed workflows get the same checks when they are added.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const text = readFileSync(
  new URL('../../../.github/workflows/kit-test.yml', import.meta.url),
  'utf8',
);
const lines = text.split(/\r?\n/);

test('every action is pinned to a full commit SHA', () => {
  const uses = lines.filter((line) => /^\s*(-\s+)?uses:/.test(line));
  assert.ok(uses.length > 0);
  for (const line of uses) {
    assert.match(line, /uses:\s+[\w.-]+\/[\w./-]+@[0-9a-f]{40}(\s+#.*)?$/, line);
  }
});

test('permissions are explicit and read-only', () => {
  const at = lines.indexOf('permissions:');
  assert.ok(at >= 0, 'top-level permissions block');
  assert.equal(lines[at + 1], '  contents: read');
  assert.doesNotMatch(lines[at + 2], /^\s+\S/, 'no other permission');
  assert.doesNotMatch(text, /:\s*write\b/);
});

test('checkout does not keep credentials', () => {
  assert.match(text, /persist-credentials: false/);
});

test('no run step interpolates PR-controlled data', () => {
  for (const line of lines.filter((l) => /^\s*(-\s+)?run:/.test(l))) {
    assert.doesNotMatch(line, /\$\{\{\s*github\.(event\.|head_ref)/, line);
  }
});

test('runs on Windows and Linux, with no path filter', () => {
  assert.match(text, /windows-latest/);
  assert.match(text, /ubuntu-latest/);
  assert.doesNotMatch(text, /^\s*paths(-ignore)?:/m);
});

test('ends with a job named kit-test that fails unless every leg passed', () => {
  assert.match(text, /^  kit-test:$/m);
  assert.match(text, /^    needs: test$/m);
  assert.match(text, /^    if: always\(\)$/m);
});
