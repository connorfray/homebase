// Runs the project's own commands, such as its tests, for the lab's checks (PROTOCOL.md
// section 5), each with a time limit.

import { spawnSync } from 'node:child_process';

export const LIMIT_MS = 20 * 60 * 1000;
// Node stops a command that prints more than its buffer holds, and its default is 1 MB.
const MAX_OUTPUT = 256 * 1024 * 1024;

// Why the lab ended a run itself, or null. Such a run has no exit code and often leaves no
// report, so without these words it reads as a crash of the project's own.
//   result  what spawnSync returned
export const stoppedBy = (result, limitMs) => (result.error?.code === 'ETIMEDOUT' ? `the lab's ${limitMs / 60_000}-minute time limit stopped it` : null);

// Runs one command line: {exit, stdout, stderr, stopped}. `stopped` is what stoppedBy()
// says. `exit` is 1 for a run that ended without an exit code, and never 0 for one the lab
// stopped: a program may catch the signal and exit 0, with its work half done.
export function runCommand(command, { cwd, env = {}, limitMs = LIMIT_MS }) {
  const result = spawnSync(command, { cwd, shell: true, encoding: 'utf8', timeout: limitMs, maxBuffer: MAX_OUTPUT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const stopped = stoppedBy(result, limitMs);
  const exit = result.status ?? 1;
  return { exit: stopped !== null && exit === 0 ? 1 : exit, stdout: result.stdout ?? '', stderr: result.stderr ?? '', stopped };
}
