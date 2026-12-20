#!/usr/bin/env node
// The kit's own command line, run from a homebase clone (PROTOCOL.md section 12):
//   node <homebase>\lab\kit\bin\lab.mjs install | update | repair   in a project folder
//   node lab\kit\bin\lab.mjs release                                in homebase
// Run it in a plain PowerShell window, with every Claude Code session closed.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { buildRelease, KIT, runInstall } from './installer.mjs';

const HOMEBASE = dirname(dirname(KIT));

function main(argv) {
  const [command] = argv;
  if (['install', 'update', 'repair'].includes(command)) {
    if (argv.includes('--new')) {
      console.error('lab: `install --new` is not built yet. Use `install` in a repo that has a package.json.');
      return 2;
    }
    const result = runInstall({ project: process.cwd(), homebase: HOMEBASE, mode: command });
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
  console.error('Usage: lab.mjs install | update | repair | release');
  console.error('Not built yet: install --new, setup, install-managed, uninstall.');
  return 2;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`lab: ${error.message}`);
  process.exitCode = 1;
}
