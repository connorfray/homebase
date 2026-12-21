// Lab state on disk (PROTOCOL.md section 6): .lab/work/<branch>/state.json for one change
// and .lab/work/canary.json for the hooks' last fires. Only scripts and hooks write here
// (the guard's G8 keeps the lead out). Every read and write is checked against the
// schema, and writes go through a lock and a rename, so two hooks running at once cannot
// leave half a file or lose each other's update.

import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertValid } from './schema.mjs';

const SCHEMAS = join(dirname(dirname(fileURLToPath(import.meta.url))), 'schemas');
const schemaCache = new Map();
const LOCK_WAIT_MS = 3000;
const LOCK_STALE_MS = 10_000;

export function loadSchema(name) {
  if (!schemaCache.has(name)) {
    schemaCache.set(name, JSON.parse(readFileSync(join(SCHEMAS, `${name}.schema.json`), 'utf8')));
  }
  return schemaCache.get(name);
}

// The agents and MCP tools the project lets its sessions use beyond the lab's own, from
// .lab/project.json, which a session changes only with `gate change`. A file that cannot
// be read allows none, and `problem` says why.
export function projectExtras(root) {
  try {
    const text = readFileSync(join(root, '.lab', 'project.json'), 'utf8');
    const project = assertValid(loadSchema('project'), JSON.parse(text), '.lab/project.json');
    return { agents: project.extraAgents ?? [], mcpTools: project.extraMcpTools ?? [] };
  } catch (error) {
    return { agents: [], mcpTools: [], problem: error.message.split('\n')[0].slice(0, 160) };
  }
}

export const workDir = (root) => join(root, '.lab', 'work');
// A branch name with "/" becomes nested folders: .lab/work/lab/x/state.json.
export const branchDir = (root, branch) => join(workDir(root), ...branch.split('/'));
export const statePath = (root, branch) => join(branchDir(root, branch), 'state.json');
export const canaryPath = (root) => join(workDir(root), 'canary.json');

function readJsonFile(path, schemaName, label) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} is not JSON: ${error.message}`);
  }
  return assertValid(loadSchema(schemaName), value, label);
}

function writeJsonFile(path, schemaName, label, value) {
  assertValid(loadSchema(schemaName), value, label);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temp, path);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Runs fn while holding the lab's lock (a folder, which the file system creates
// atomically). A lock left behind by a process that died is taken over after 10 seconds.
export function withLock(root, fn) {
  const lock = join(workDir(root), '.lock');
  mkdirSync(workDir(root), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let age = 0;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue; // released between the two calls: try again at once
      }
      if (age > LOCK_STALE_MS) {
        try {
          rmdirSync(lock);
        } catch {
          // another process took it over first
        }
      } else if (Date.now() > deadline) {
        throw new Error('the lab state is locked by another process');
      } else {
        sleep(25);
      }
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      // already gone
    }
  }
}

// The state of the change on `branch`, or null when there is none.
export function readState(root, branch) {
  return readJsonFile(statePath(root, branch), 'state', `.lab/work/${branch}/state.json`);
}

export function writeState(root, branch, state) {
  writeJsonFile(statePath(root, branch), 'state', `.lab/work/${branch}/state.json`, state);
}

// Reads the state, applies fn to it and writes the result, all under the lock.
// Returns the new state, or null (writing nothing) when there is no state.
export function updateState(root, branch, fn) {
  return withLock(root, () => {
    const state = readState(root, branch);
    if (state === null) return null;
    const next = fn(state) ?? state;
    writeState(root, branch, next);
    return next;
  });
}

export function readCanaries(root) {
  return readJsonFile(canaryPath(root), 'canary', '.lab/work/canary.json') ?? [];
}

// Records that a hook fired: one entry per event, the latest. A canary file that cannot
// be read is replaced, since it only holds last-fire times.
export function recordCanary(root, entry) {
  withLock(root, () => {
    let canaries;
    try {
      canaries = readCanaries(root);
    } catch {
      canaries = [];
    }
    const next = [...canaries.filter((c) => c.event !== entry.event), entry];
    writeJsonFile(canaryPath(root), 'canary', '.lab/work/canary.json', next);
  });
}

// The review briefs of a branch, as `lab review-brief` wrote them:
// [{round, seat, text}] from .lab/work/<branch>/review-brief-<round>-<seat>.md.
export function listBriefs(root, branch) {
  const dir = branchDir(root, branch);
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const briefs = [];
  for (const name of names.sort()) {
    const m = /^review-brief-([1-9]\d*)-([1-9]\d*)\.md$/.exec(name);
    if (m) briefs.push({ round: Number(m[1]), seat: Number(m[2]), text: readFileSync(join(dir, name), 'utf8') });
  }
  return briefs;
}

// What the guard needs from a change's state.
export function approvalsOf(state) {
  const values = new Set((state?.approvals ?? []).map((approval) => approval.value));
  return { gateChange: values.has('gate change'), allowWeb: values.has('allow web') };
}
