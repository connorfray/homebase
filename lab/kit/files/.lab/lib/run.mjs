// Runs the project's own commands, such as its tests, for the lab's checks (PROTOCOL.md
// section 5), each with a time limit.

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const LIMIT_MS = 20 * 60 * 1000;
// What to do about a command of the project's that ran into its limit.
export const RAISE_LIMIT = '`checkTimeoutMinutes` in .lab/project.json raises it, up to 60';
// limited.mjs keeps to the limit. This much later it is ended too, should it hang.
const SPARE_MS = 60 * 1000;
const LIMITED = fileURLToPath(new URL('./limited.mjs', import.meta.url));
// Node stops a command that prints more than its buffer holds, and its default is 1 MB.
const MAX_OUTPUT = 256 * 1024 * 1024;

// A program's output without its colors.
export const plain = (text) => String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '');
// The first line of a message that says something, without colors.
export const firstLine = (text) => plain(text).split('\n').find((line) => line.trim() !== '')?.trim() ?? '';

// Why the lab ended a run itself, or null. Such a run has no exit code and often leaves no
// report, so without these words it reads as a crash of the project's own.
//   result  what spawnSync returned
export const stoppedBy = (result, limitMs) =>
  result.error?.code === 'ETIMEDOUT' || result.output?.[3] === 'stopped' ? `the lab's ${limitMs / 60_000}-minute time limit stopped it` : null;

// Runs one command line: {exit, stdout, stderr, stopped}. `stopped` is what stoppedBy()
// says. `exit` is 1 for a run that ended without an exit code, and never 0 for one the lab
// stopped: a program may catch the signal and exit 0, with its work half done.
export function runCommand(command, { cwd, env = {}, limitMs = LIMIT_MS }) {
  const result = spawnSync(process.execPath, [LIMITED, String(limitMs), command], {
    cwd,
    encoding: 'utf8',
    timeout: limitMs + SPARE_MS,
    maxBuffer: MAX_OUTPUT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
  });
  return { exit: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '', stopped: stoppedBy(result, limitMs) };
}
