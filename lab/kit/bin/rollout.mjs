// `lab.mjs rollout <owner/name>` (PROTOCOL.md section 12): updates a project to the release in
// this homebase clone without its folder on the laptop. It clones the project into a folder of
// its own, runs `update` there and opens the kit PR.
//
// `update` refuses to run in a Claude Code session, since it rewrites the guard which that
// session runs under. A rollout touches nothing but its own clone, and the gate holds every
// file of the PR to the release on homebase main. So it may run in one.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runInstall } from './installer.mjs';

// npm 10 drops entries from a lockfile that npm 11 wrote.
const NPM = 11;

const firstLines = (text, count) => String(text ?? '').trim().split('\n').slice(0, count);

// Returns {ok, lines}.
//   repo  "owner/name"
//   run   (command, cwd) => {status, stdout, stderr}
//   from  where to clone from
export function rollout({ repo, homebase, run, env = process.env, from = `https://github.com/${repo}.git` }) {
  const version = firstLines(run('npm --version', homebase).stdout, 1)[0];
  if (!(Number.parseInt(version, 10) >= NPM)) return { ok: false, lines: [`A rollout needs npm ${NPM} or newer, and this is npm ${version || 'nowhere to be found'}.`] };
  const folder = mkdtempSync(join(tmpdir(), 'lab-rollout-'));
  const project = join(folder, 'project');
  const stopped = (lines) => ({ ok: false, lines: [...lines, `The clone is kept: ${project}`] });
  const cloned = run(`git clone --quiet "${from}" "${project}"`, homebase);
  if (cloned.status !== 0) return stopped([`${repo} could not be cloned:`, ...firstLines(cloned.stderr, 3)]);
  const { CLAUDECODE: _session, ...plain } = env;
  const result = runInstall({ project, homebase, mode: 'update', env: plain, run, throwaway: true });
  if (!result.ok) return stopped(result.lines);
  let lines = [`${repo}: ${result.lines[0]}`];
  if (result.branch !== undefined) {
    const shipped = run('node .lab/bin/lab.mjs pr --kit-update', project);
    if (shipped.status !== 0) return stopped([...lines, 'Its PR could not be opened:', ...firstLines(shipped.stderr || shipped.stdout, 3)]);
    lines = [...lines, ...firstLines(shipped.stdout, 5)];
  }
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  return { ok: true, lines };
}
