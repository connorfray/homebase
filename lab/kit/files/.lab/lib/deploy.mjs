// `lab deploy` (PROTOCOL.md section 7, "Deploys"): the laptop deploy, and the fallback
// when deploy-on-merge fails. A deploy comes only from a green main commit and never
// from a session: the guard denies the command (G5), and this script refuses by itself
// when it finds it is in a Claude Code shell.

import { currentBranch, resolveCommit, status, tryGit } from './git.mjs';
import { ciStatus } from './resume.mjs';

// Why a deploy may not run. Empty means go.
//   mainRuns  (sha) => the workflow runs for that commit
export function deployProblems({ root, env, project, mainRuns }) {
  const problems = [];
  if (env.CLAUDECODE === '1') {
    problems.push('this is a Claude Code shell (or an IDE terminal that sets CLAUDECODE): close every session and use a plain PowerShell window');
  }
  if (project.commands.deploy === undefined) problems.push('no deploy command is mapped in .lab/project.json');
  if (currentBranch(root) !== 'main') problems.push('not on main: run `git switch main; git pull`');
  if (status(root).length > 0) problems.push('the tree is not clean');
  const head = resolveCommit(root, 'HEAD');
  const origin = tryGit(['rev-parse', '--verify', '--quiet', 'origin/main^{commit}'], { cwd: root })?.trim() ?? null;
  if (origin !== head) problems.push('HEAD is not origin/main: run `git pull`');
  if (problems.length === 0) {
    let ci;
    try {
      ci = ciStatus(mainRuns(head));
    } catch (error) {
      ci = { status: 'unknown', failed: [], error: error.message };
    }
    if (ci.status === 'red') problems.push(`CI failed at this commit: ${ci.failed.join(', ')}`);
    else if (ci.status !== 'green') problems.push(`CI is not finished and green at this commit${ci.error ? ` (${ci.error})` : ''}: a deploy needs a finished, green run`);
  }
  return problems;
}

// The D1 database the mapped migrations command names:
// "npx wrangler d1 migrations apply <db> --local" names <db>.
export function migrationsDatabase(command) {
  const m = /\bd1 migrations apply ([A-Za-z0-9_-]+)\b/.exec(command ?? '');
  return m ? m[1] : null;
}

// Runs the deploy.
//   run  (command) => {exit, output}: runs one command in the project folder
// Returns {ok, lines}. Whatever happens, it logs out of Cloudflare at the end.
export function runDeploy({ project, run }) {
  const lines = [];
  let ok = true;
  const step = (label, command) => {
    if (!ok) return null;
    const result = run(command);
    lines.push(`${result.exit === 0 ? 'ok  ' : 'FAIL'} ${label}: ${command}`);
    if (result.exit !== 0) {
      ok = false;
      lines.push(...String(result.output ?? '').trimEnd().split('\n').slice(-5).map((line) => `     ${line}`));
    }
    return result;
  };
  try {
    // The build uses exactly the packages CI tested.
    step('install', 'npm ci');
    const db = migrationsDatabase(project.commands.migrations);
    if (db !== null) {
      // The bookmark is the way back if data goes wrong: print it before anything changes.
      const info = step('bookmark', `npx wrangler d1 time-travel info ${db}`);
      if (info?.exit === 0) lines.push(...String(info.output ?? '').trimEnd().split('\n').slice(-4).map((line) => `     ${line}`));
      // A migration goes live before the code that uses it, so it must work with the code
      // that is already running.
      step('migrations', `npx wrangler d1 migrations apply ${db} --remote`);
    }
    step('deploy', project.commands.deploy);
  } finally {
    const out = run('npx wrangler logout');
    lines.push(`${out.exit === 0 ? 'ok  ' : 'FAIL'} logout: npx wrangler logout`);
  }
  lines.push(ok ? 'Deployed.' : 'The deploy did not finish. If the app is broken: `npx wrangler login`, `npx wrangler rollback`, `npx wrangler logout`.');
  return { ok, lines };
}
