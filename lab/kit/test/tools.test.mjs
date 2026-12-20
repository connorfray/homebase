// `lab tools`: the pinned gitleaks download (PROTOCOL.md section 12, "Laptop and cloud").

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { GITLEAKS, gitleaksPath, installGitleaks, toolsDir } from '../files/.lab/lib/tools.mjs';
import { makeRepo } from './helpers.mjs';

// A stand-in archive whose sha256 is put in place of the pinned one for the test.
const ARCHIVE = Buffer.from('a pretend gitleaks archive');
const DIGEST = createHash('sha256').update(ARCHIVE).digest('hex');

function withPinned(t, sha256) {
  const saved = { ...GITLEAKS.assets['linux-x64'] };
  GITLEAKS.assets['linux-x64'].sha256 = sha256;
  t.after(() => Object.assign(GITLEAKS.assets['linux-x64'], saved));
}
const install = (repo, overrides = {}) => {
  const calls = { urls: [], extracted: 0 };
  return installGitleaks({
    root: repo.root,
    platform: 'linux',
    arch: 'x64',
    download: async (url) => { calls.urls.push(url); return ARCHIVE; },
    extract: (archive, dir) => { calls.extracted += 1; assert.deepEqual(readFileSync(archive), ARCHIVE); writeFileSync(path.join(dir, 'gitleaks'), 'binary'); },
    ...overrides,
  }).then((result) => ({ ...result, calls }));
};

test('the pins are a version and a full sha256 per platform, from the release host', () => {
  assert.match(GITLEAKS.version, /^\d+\.\d+\.\d+$/);
  for (const [key, asset] of Object.entries(GITLEAKS.assets)) {
    assert.match(key, /^linux-(x64|arm64)$/);
    assert.match(asset.sha256, /^[0-9a-f]{64}$/);
    assert.ok(asset.file.includes(GITLEAKS.version) && asset.file.endsWith('.tar.gz'), key);
  }
});

test('a download that matches its pinned sha256 is unpacked, and the archive is removed', async (t) => {
  const repo = makeRepo(t);
  withPinned(t, DIGEST);
  const result = await install(repo);
  assert.equal(result.ok, true, result.lines.join('\n'));
  assert.deepEqual(result.calls.urls, [`https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS.version}/gitleaks_${GITLEAKS.version}_linux_x64.tar.gz`]);
  assert.equal(existsSync(gitleaksPath(repo.root)), true);
  assert.deepEqual(readdirSync(toolsDir(repo.root)).sort(), ['gitleaks', 'gitleaks.sha256']);
  assert.match(result.lines[0], /installed in \.lab\/tmp\/tools\/ \(sha256 checked\)/);
  // Already there, for this pin: nothing is downloaded again.
  const again = await install(repo);
  assert.deepEqual([again.ok, again.calls.urls.length], [true, 0]);
  assert.match(again.lines[0], /is already here/);
});

test('a download that does not match is refused, and nothing reaches the disk', async (t) => {
  const repo = makeRepo(t);
  // The real pin stays in place: the stand-in archive cannot match it.
  const result = await install(repo);
  assert.equal(result.ok, false);
  assert.match(result.lines.join('\n'), /does not match its pinned sha256\.\nExpected 551f6fc8.*\nGot {6}[0-9a-f]{64}\nNothing was installed\./);
  assert.equal(result.calls.extracted, 0);
  assert.equal(existsSync(toolsDir(repo.root)), false);
});

test('a changed pin replaces what was installed for the old one', async (t) => {
  const repo = makeRepo(t);
  withPinned(t, DIGEST);
  await install(repo);
  writeFileSync(path.join(toolsDir(repo.root), 'gitleaks.sha256'), `${'0'.repeat(64)}\n`);
  const result = await install(repo);
  assert.deepEqual([result.ok, result.calls.urls.length, result.calls.extracted], [true, 1, 1]);
});

test('an archive without the binary, an unsupported platform and a failed download', async (t) => {
  const repo = makeRepo(t);
  withPinned(t, DIGEST);
  const empty = await install(repo, { extract: () => {} });
  assert.equal(empty.ok, false);
  assert.match(empty.lines[0], /held no gitleaks binary/);
  const windows = await install(repo, { platform: 'win32' });
  assert.deepEqual([windows.ok, windows.calls.urls.length], [false, 0]);
  assert.match(windows.lines.join('\n'), /No pinned gitleaks for win32-x64\.\nOn the laptop, run: winget install --id Gitleaks\.Gitleaks/);
  await assert.rejects(install(repo, { download: async () => { throw new Error('download failed: 503'); } }), /download failed: 503/);
});
