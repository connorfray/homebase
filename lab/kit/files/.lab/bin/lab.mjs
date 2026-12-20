#!/usr/bin/env node
// The lab's command line: `npm run lab -- <command>` (PROTOCOL.md section 4).
// Commands are added as the kit is built. Each prints at most 15 lines for a session.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { laneInputs, repoRoot, resolveCommit } from '../lib/git.mjs';
import { computeLane, LANES } from '../lib/lanes.mjs';
import { assertValid } from '../lib/schema.mjs';

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));

class UsageError extends Error {}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

// A kit or project file, checked against its schema. `optional` returns null when the
// file is absent; a file that is present but wrong always throws.
function loadConfig(root, name, { optional = false } = {}) {
  let value;
  try {
    value = readJson(join(root, '.lab', `${name}.json`));
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw new Error(`cannot read .lab/${name}.json: ${error.message}`);
  }
  return assertValid(readJson(join(KIT, 'schemas', `${name}.schema.json`)), value, `.lab/${name}.json`);
}

// Splits arguments into flags (--name value, --name) and positionals.
function parseArgs(args, valueFlags = []) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
    } else if (valueFlags.includes(arg.slice(2))) {
      if (args[i + 1] === undefined) throw new UsageError(`${arg} needs a value`);
      flags[arg.slice(2)] = args[(i += 1)];
    } else {
      flags[arg.slice(2)] = true;
    }
  }
  return { flags, positionals };
}

// The base to compare against: origin/main when the clone has it, else main.
function defaultBase(root) {
  for (const ref of ['origin/main', 'main']) {
    try {
      if (resolveCommit(root, ref)) return ref;
    } catch {
      // try the next one
    }
  }
  throw new Error('found neither origin/main nor main to compare with');
}

// lab size: the lane of the current change, computed locally (advisory; lab-gate in CI
// computes the one that counts, from main's rules).
function size(args) {
  const { flags } = parseArgs(args, ['base', 'head']);
  const root = repoRoot(process.cwd());
  const lanes = loadConfig(root, 'lanes');
  const project = loadConfig(root, 'project', { optional: true }) ?? {};
  const base = flags.base ?? defaultBase(root);
  const head = flags.head ?? 'HEAD';
  const result = computeLane({ ...laneInputs(root, base, head), lanes, project });
  if (flags.json) {
    console.log(JSON.stringify({ base, head, ...result }));
    return;
  }
  console.log(`Lane: ${result.lane} (${result.counted.files} files, ${result.counted.lines} counted lines, against ${base})`);
  const shown = result.reasons.slice(0, 10);
  for (const reason of shown) console.log(`- ${reason}`);
  if (result.reasons.length > shown.length) console.log(`- and ${result.reasons.length - shown.length} more`);
  if (result.dependencyChange) console.log('A dependency changed: the Dependencies checks run in every lane.');
  console.log('Local and advisory: lab-gate computes the lane that counts.');
}

const COMMANDS = { size };

function main(argv) {
  const [name, ...args] = argv;
  if (name === undefined || name === 'help' || name === '--help') {
    console.log(`Usage: npm run lab -- <command>\nCommands: ${Object.keys(COMMANDS).join(', ')}\nLanes: ${LANES.join(', ')}`);
    return 0;
  }
  const command = COMMANDS[name];
  if (!command) {
    console.error(`lab: unknown command "${name}". Commands: ${Object.keys(COMMANDS).join(', ')}`);
    return 2;
  }
  try {
    command(args);
    return 0;
  } catch (error) {
    console.error(`lab ${name}: ${error.message}`);
    return error instanceof UsageError ? 2 : 1;
  }
}

process.exitCode = main(process.argv.slice(2));
