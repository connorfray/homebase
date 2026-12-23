#!/usr/bin/env node
// The kit's own command line, run from a homebase clone (PROTOCOL.md section 12):
//   node <homebase>\lab\kit\bin\lab.mjs install | update | repair   in a project folder
//   node lab\kit\bin\lab.mjs release                                in homebase
// Run it in a plain PowerShell window, with every Claude Code session closed. Two forms work
// on GitHub's copy of a project instead of a folder here, and may run in a session:
//   node lab\kit\bin\lab.mjs rollout <owner/name>
//   node lab\kit\bin\lab.mjs setup --repo <owner/name>

import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';

import { askCommands, buildRelease, installProblems, KIT, proposalsFor, runInstall, widgetHooksDiffer } from './installer.mjs';
import { installManaged } from './managed.mjs';
import { rollout } from './rollout.mjs';
import { setupApi, setupRepo } from './setup.mjs';

const HOMEBASE = dirname(dirname(KIT));
const REPO = /^[\w.-]+\/[\w.-]+$/;
// npm, git and the lab's own commands, run in the window or session this is run in.
const run = (line, cwd) => spawnSync(line, { cwd, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

async function main(argv) {
  const [command] = argv;
  if (command === 'setup' && argv[1] === '--repo' && REPO.test(argv[2] ?? '') && argv.length === 3) {
    for (const line of setupRepo({ api: setupApi(argv[2]) })) console.log(line);
    return 0;
  }
  if (command === 'setup' && !argv.includes('--repo')) {
    if (process.env.CLAUDECODE === '1') {
      console.error('lab: setup changes repository protection. Close every session and run it in a plain PowerShell window, or name the repository: setup --repo <owner/name>.');
      return 1;
    }
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
    if (!m) throw new Error('origin is not a GitHub repository');
    for (const line of setupRepo({ api: setupApi(`${m[1]}/${m[2]}`), enforce: argv.includes('--enforce') })) console.log(line);
    return 0;
  }
  if (command === 'rollout' && REPO.test(argv[1] ?? '')) {
    const result = rollout({ repo: argv[1], homebase: HOMEBASE, run });
    for (const line of result.lines) console.log(line);
    return result.ok ? 0 : 1;
  }
  if (command === 'install-managed') {
    const result = installManaged({});
    for (const line of result.lines) console.log(line);
    return result.ok ? 0 : 1;
  }
  if (['install', 'update', 'repair', 'uninstall'].includes(command)) {
    const project = process.cwd();
    const fresh = argv.includes('--new');
    // On a first install, in a terminal, Connor settles each command before anything
    // is written. `--yes` takes the proposals as they are.
    let commands;
    const proposed = command === 'install' && installProblems({ project, homebase: HOMEBASE, mode: command, fresh }).length === 0 ? proposalsFor({ project, fresh }) : null;
    if (proposed !== null && process.stdin.isTTY && !argv.includes('--yes')) {
      console.log('The commands `lab check` will run. A command a lane needs and that is UNMAPPED fails the check.');
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      try {
        commands = await askCommands({ proposed, ask: (question) => prompt.question(question) });
      } finally {
        prompt.close();
      }
    }
    const result = runInstall({ project, homebase: HOMEBASE, mode: command, fresh, run: command === 'uninstall' ? null : run, commands });
    for (const line of result.lines) console.log(line);
    return result.ok ? 0 : 1;
  }
  if (command === 'release') {
    if (widgetHooksDiffer(HOMEBASE)) {
      console.error("lab: homebase's .claude/settings.json has other hooks for the session widget than the kit. Copy them, unedited, into merge/settings.lab.json and files/.lab/settings.lab.json, and run this again.");
      return 1;
    }
    const release = buildRelease();
    writeFileSync(join(KIT, 'release.json'), `${JSON.stringify(release, null, 2)}\n`);
    console.log(`release.json written for kit ${release.kitVersion}: ${Object.keys(release.files).length} kit files.`);
    console.log(`Commit it in a homebase PR. After the merge, tag main: git tag lab-kit-v${release.kitVersion}`);
    return 0;
  }
  console.error('Usage: lab.mjs install [--new] [--yes] | update | repair | uninstall | setup [--enforce | --repo <owner/name>] | rollout <owner/name> | install-managed | release');
  return 2;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(`lab: ${error.message}`);
  process.exitCode = 1;
}
