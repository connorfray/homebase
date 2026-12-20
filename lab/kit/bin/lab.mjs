#!/usr/bin/env node
// The kit's own command line, run from a homebase clone (PROTOCOL.md section 12):
//   node <homebase>\lab\kit\bin\lab.mjs install | update | repair   in a project folder
//   node lab\kit\bin\lab.mjs release                                in homebase
// Run it in a plain PowerShell window, with every Claude Code session closed.

import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { buildRelease, KIT, runInstall } from './installer.mjs';
import { installManaged } from './managed.mjs';
import { setupApi, setupRepo } from './setup.mjs';

const HOMEBASE = dirname(dirname(KIT));

function main(argv) {
  const [command] = argv;
  if (command === 'setup') {
    if (process.env.CLAUDECODE === '1') {
      console.error('lab: setup changes repository protection. Close every session and run it in a plain PowerShell window.');
      return 1;
    }
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
    if (!m) throw new Error('origin is not a GitHub repository');
    for (const line of setupRepo({ api: setupApi(`${m[1]}/${m[2]}`), enforce: argv.includes('--enforce') })) console.log(line);
    return 0;
  }
  if (command === 'install-managed') {
    const result = installManaged({});
    for (const line of result.lines) console.log(line);
    return result.ok ? 0 : 1;
  }
  if (['install', 'update', 'repair', 'uninstall'].includes(command)) {
    // The installer runs `npm install`, `lab baseline` and doctor itself, in this window.
    const run = (line, cwd) => spawnSync(line, { cwd, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const result = runInstall({ project: process.cwd(), homebase: HOMEBASE, mode: command, fresh: argv.includes('--new'), run: command === 'uninstall' ? null : run });
    for (const line of result.lines) console.log(line);
    return result.ok ? 0 : 1;
  }
  if (command === 'release') {
    const release = buildRelease();
    writeFileSync(join(KIT, 'release.json'), `${JSON.stringify(release, null, 2)}\n`);
    console.log(`release.json written for kit ${release.kitVersion}: ${Object.keys(release.files).length} kit files.`);
    console.log(`Commit it in a homebase PR. After the merge, tag main: git tag lab-kit-v${release.kitVersion}`);
    return 0;
  }
  console.error('Usage: lab.mjs install [--new] | update | repair | uninstall | setup [--enforce] | install-managed | release');
  return 2;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`lab: ${error.message}`);
  process.exitCode = 1;
}
