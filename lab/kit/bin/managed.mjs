// `lab.mjs install-managed` (PROTOCOL.md Stage 5d): the managed laptop guard. Connor runs
// it once in an Administrator PowerShell. It writes Claude Code's managed settings file
// and puts the guard, with a copy of the kit's own files, in a folder beside it. Both sit
// under Program Files, which only an administrator can write to.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { KIT } from './installer.mjs';

// The Windows managed settings file is C:\Program Files\ClaudeCode\managed-settings.json.
export const managedDir = (env = process.env) => join(env.ProgramFiles ?? 'C:\\Program Files', 'ClaudeCode');
export const GUARD_NAME = 'lab-managed-guard.mjs';

const isOurs = (group) => (group.hooks ?? []).some((hook) => (hook.args ?? []).some((arg) => typeof arg === 'string' && arg.endsWith(GUARD_NAME)));

// The managed settings with the lab's part merged in. What is already in the file stays:
// other keys, other deny rules and other hooks. An earlier copy of the lab's own hook
// groups is replaced.
export function mergeManaged(existing, template, guardPath) {
  const ours = JSON.parse(JSON.stringify(template).replaceAll('<GUARD>', guardPath.replaceAll('\\', '/')));
  const result = { ...existing };
  const deny = [...(existing.permissions?.deny ?? [])];
  for (const rule of ours.permissions.deny) if (!deny.includes(rule)) deny.push(rule);
  result.permissions = { ...existing.permissions, disableBypassPermissionsMode: ours.permissions.disableBypassPermissionsMode, deny };
  const kept = (existing.hooks?.PreToolUse ?? []).filter((group) => !isOurs(group));
  result.hooks = { ...existing.hooks, PreToolUse: [...kept, ...ours.hooks.PreToolUse] };
  return result;
}

// Writes the guard and the settings file. Returns {ok, lines}.
//   dir  the ClaudeCode folder under Program Files (a temp folder in kit-test)
export function installManaged({ dir = managedDir(), kit = KIT, env = process.env, platform = process.platform }) {
  if (env.CLAUDECODE === '1') {
    return { ok: false, lines: ['This is a Claude Code shell. Close every session and use an Administrator PowerShell window: no session may write the managed file.'] };
  }
  if (platform !== 'win32') return { ok: false, lines: ['install-managed is built for Windows only: it knows the managed settings path only there.'] };
  const settingsPath = join(dir, 'managed-settings.json');
  const labDir = join(dir, 'lab');
  const guardPath = join(labDir, GUARD_NAME);
  let existing = {};
  if (existsSync(settingsPath)) {
    try {
      existing = JSON.parse(readFileSync(settingsPath, 'utf8'));
    } catch {
      return { ok: false, lines: [`${settingsPath} exists and is not JSON. Fix or remove it first: nothing was changed.`] };
    }
  }
  const template = JSON.parse(readFileSync(join(kit, 'optional', 'managed', 'managed-settings.json'), 'utf8'));
  try {
    // The guard and its copy of the kit go in first, so the settings never name a
    // script that is not there.
    rmSync(labDir, { recursive: true, force: true });
    mkdirSync(labDir, { recursive: true });
    cpSync(join(kit, 'files', '.lab'), join(labDir, 'kit'), { recursive: true });
    writeFileSync(guardPath, readFileSync(join(kit, 'optional', 'managed', 'guard.mjs')));
    writeFileSync(settingsPath, `${JSON.stringify(mergeManaged(existing, template, guardPath), null, 2)}\n`);
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') {
      return { ok: false, lines: [`Windows refused the write to ${dir}.`, 'Open the Start menu, type PowerShell, choose "Run as administrator", approve the Windows prompt, and run this again there.'] };
    }
    throw error;
  }
  return {
    ok: true,
    lines: [
      `Managed guard installed: ${settingsPath}`,
      `The guard script is ${guardPath}.`,
      'Close this administrator window now. Never start Claude Code from an administrator window.',
      'Test it: in a scratch repo with the kit and {"disableAllHooks": true} in .claude\\settings.local.json, a force push must still be denied.',
    ],
  };
}
