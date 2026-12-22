// Runs one command line for run.mjs and, at its time limit, stops it together with
// everything it started. Node's own limit ends only the shell: the test run inside it goes
// on in the background, and on Windows it keeps its folder locked.
//   node limited.mjs <limit in milliseconds> <command line>
// Exits with the command's exit code. After a stop it exits with 1, and it has written
// "stopped" to file descriptor 3.

import { spawn, spawnSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

// How long a program has to end by itself once it is told to.
const GRACE_MS = 3000;

// `pid` and every process below it, read from the system's process table.
function family(pid) {
  const table = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? '';
  const rows = table.split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const found = [pid];
  for (const parent of found) found.push(...rows.filter(([, ppid]) => ppid === parent).map(([id]) => id));
  return found;
}

// Sends `signal` to each process. Returns the ones that were still there.
const send = (pids, signal) =>
  pids.filter((pid) => {
    try {
      return process.kill(pid, signal);
    } catch {
      return false; // it has ended
    }
  });

async function stop(pid) {
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  let left = send(family(pid), 'SIGTERM');
  for (const end = Date.now() + GRACE_MS; left.length > 0 && Date.now() < end; left = send(left, 0)) await wait(50);
  send(left.flatMap(family), 'SIGKILL');
}

const [limit, command] = process.argv.slice(2);
const child = spawn(command, { shell: true, stdio: ['ignore', 'inherit', 'inherit'] });
const ended = new Promise((resolve) => {
  child.on('exit', (code) => resolve(code ?? 1));
  child.on('error', (error) => {
    console.error(error.message);
    resolve(1);
  });
});
const first = await Promise.race([ended, wait(Number(limit), 'limit', { ref: false })]);
if (first === 'limit') {
  writeSync(3, 'stopped');
  await stop(child.pid);
}
process.exit(first === 'limit' ? 1 : first);
