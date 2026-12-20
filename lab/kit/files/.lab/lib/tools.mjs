// `lab tools` (PROTOCOL.md section 12, "Laptop and cloud"): gets the tools a cloud
// session lacks. Today that is gitleaks: the pinned release is downloaded from GitHub's
// release host, which is on the cloud allowlist, and its sha256 is checked before
// anything is unpacked. On the laptop gitleaks comes from winget instead.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The pinned release, with the sha256 of each archive from the release's own checksums
// file (gitleaks_8.30.1_checksums.txt, read 2026-12-19).
export const GITLEAKS = {
  version: '8.30.1',
  assets: {
    'linux-x64': { file: 'gitleaks_8.30.1_linux_x64.tar.gz', sha256: '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb' },
    'linux-arm64': { file: 'gitleaks_8.30.1_linux_arm64.tar.gz', sha256: 'e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080' },
  },
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export const toolsDir = (root) => join(root, '.lab', 'tmp', 'tools');
// Where `lab tools` puts gitleaks, for the checks to use when it is not on PATH.
export const gitleaksPath = (root) => join(toolsDir(root), 'gitleaks');

// Installs the pinned gitleaks under .lab/tmp/tools/. Returns {ok, lines}.
//   download  async (url) => Buffer
//   extract   (archivePath, dir) => void: unpacks a .tar.gz
export async function installGitleaks({ root, platform = process.platform, arch = process.arch, download, extract }) {
  const asset = GITLEAKS.assets[`${platform}-${arch}`];
  if (!asset) {
    return {
      ok: false,
      lines: [
        `No pinned gitleaks for ${platform}-${arch}.`,
        platform === 'win32' ? 'On the laptop, run: winget install --id Gitleaks.Gitleaks' : 'Install gitleaks with your system\'s package manager.',
      ],
    };
  }
  const dir = toolsDir(root);
  const marker = join(dir, 'gitleaks.sha256');
  if (existsSync(gitleaksPath(root)) && existsSync(marker) && readFileSync(marker, 'utf8').trim() === asset.sha256) {
    return { ok: true, lines: [`gitleaks ${GITLEAKS.version} is already here.`] };
  }
  const url = `https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS.version}/${asset.file}`;
  const bytes = await download(url);
  const digest = sha256(bytes);
  if (digest !== asset.sha256) {
    // Nothing is written or unpacked: a wrong archive never reaches the disk.
    return { ok: false, lines: [`The download of ${asset.file} does not match its pinned sha256.`, `Expected ${asset.sha256}`, `Got      ${digest}`, 'Nothing was installed.'] };
  }
  mkdirSync(dir, { recursive: true });
  const archive = join(dir, asset.file);
  writeFileSync(archive, bytes);
  try {
    extract(archive, dir);
  } finally {
    rmSync(archive, { force: true });
  }
  if (!existsSync(gitleaksPath(root))) return { ok: false, lines: [`${asset.file} held no gitleaks binary.`] };
  writeFileSync(marker, `${asset.sha256}\n`);
  return { ok: true, lines: [`gitleaks ${GITLEAKS.version} installed in .lab/tmp/tools/ (sha256 checked).`] };
}

export async function downloadBytes(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`download failed: ${response.status} ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

export function extractTarGz(archive, dir) {
  execFileSync('tar', ['-xzf', archive, '-C', dir, 'gitleaks'], { stdio: ['ignore', 'pipe', 'pipe'] });
}
