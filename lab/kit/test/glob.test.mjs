import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  firstFileMatch,
  firstPathMatch,
  globToRegExp,
  normalizePath,
} from '../files/.lab/lib/glob.mjs';

const matches = (glob, path) => globToRegExp(glob).test(path);

test('"*" stays inside one path segment', () => {
  assert.equal(matches('*.md', 'README.md'), true);
  assert.equal(matches('*.md', 'docs/README.md'), false);
  assert.equal(matches('src/*.ts', 'src/a.ts'), true);
  assert.equal(matches('src/*.ts', 'src/lib/a.ts'), false);
});

test('"**/" matches zero or more folders', () => {
  assert.equal(matches('**/*.md', 'README.md'), true);
  assert.equal(matches('**/*.md', 'a/b/README.md'), true);
  assert.equal(matches('**/wrangler.*', 'wrangler.jsonc'), true);
  assert.equal(matches('**/wrangler.*', 'cloud/auth/wrangler.jsonc'), true);
  assert.equal(matches('**/wrangler.*', 'cloud/mywrangler.jsonc'), false);
});

test('"/**" matches the folder and everything under it', () => {
  assert.equal(matches('.github/**', '.github/workflows/ci.yml'), true);
  assert.equal(matches('.github/**', '.github'), true);
  assert.equal(matches('.github/**', '.githubx/ci.yml'), false);
  assert.equal(matches('**/migrations/**', 'db/migrations/0001.sql'), true);
  assert.equal(matches('**/migrations/**', 'migrations/0001.sql'), true);
});

test('matching ignores case', () => {
  assert.equal(matches('.lab/**', '.LAB/rules.json'), true);
  assert.equal(matches('**/CLAUDE.md', 'app/claude.MD'), true);
});

test('regular-expression characters in a glob are literal', () => {
  assert.equal(matches('.npmrc', 'xnpmrc'), false);
  assert.equal(matches('a+b(1).txt', 'a+b(1).txt'), true);
  assert.equal(matches('a+b(1).txt', 'aab1.txt'), false);
});

test('unsupported syntax throws instead of silently not matching', () => {
  for (const glob of ['{a,b}.ts', '[ab].ts', '!secret', 'a\\b', '/abs', 'a**b', '**a/b', '']) {
    assert.throws(() => globToRegExp(glob), undefined, glob);
  }
});

test('normalizePath gives repo-relative POSIX paths', () => {
  assert.equal(normalizePath('src\\lib\\auth.ts'), 'src/lib/auth.ts');
  assert.equal(normalizePath('./src/a.ts'), 'src/a.ts');
  for (const bad of ['/etc/passwd', 'C:\\x\\y', '../x', 'a/../b', 'a//b', '']) {
    assert.throws(() => normalizePath(bad), undefined, bad);
  }
});

test('firstFileMatch matches only the file itself', () => {
  assert.equal(firstFileMatch(['**/*.md'], 'docs/a.md'), '**/*.md');
  // A folder named like a Markdown file must not make the code inside it "docs".
  assert.equal(firstFileMatch(['**/*.md'], 'notes.md/evil.ts'), undefined);
});

test('firstPathMatch also matches any folder above the file', () => {
  assert.equal(firstPathMatch(['**/*session*'], 'src/sessions/store.ts'), '**/*session*');
  assert.equal(firstPathMatch(['**/*auth*'], 'AuthProvider.tsx'), '**/*auth*');
  assert.equal(firstPathMatch(['**/*auth*'], 'src/lib/store.ts'), undefined);
});
