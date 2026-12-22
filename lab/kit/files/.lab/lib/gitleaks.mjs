// The gitleaks part of the Secrets check (PROTOCOL.md section 5). gitleaks scans the
// commits of the change with the kit's own config and ignore file and with
// `gitleaks:allow` comments ignored, so nothing a PR can edit in the repo silences it.
// The lab's own secret patterns (secrets.mjs) run as well; this is the second scanner.
//
// Tested on gitleaks 8.30.1: `--config` does replace a .gitleaks.toml in the repo, but
// `--gitleaks-ignore-path` does not stop gitleaks from also reading a .gitleaksignore at
// the root of the folder it scans. So the scan is pointed at the repository's git folder,
// not its working tree: the commits are the same, and a PR cannot put a file in there.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { git } from './git.mjs';
import { stoppedBy } from './run.mjs';
import { gitleaksPath } from './tools.mjs';

const KIT_GITLEAKS = join(dirname(dirname(fileURLToPath(import.meta.url))), 'gitleaks');
const TIMEOUT_MS = 5 * 60 * 1000;

const defaultExec = (bin, args, cwd) => spawnSync(bin, args, { cwd, encoding: 'utf8', timeout: TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });

// The gitleaks to run: the one `lab tools` installed, or else the one on PATH. Null when
// there is none.
export function findGitleaks(root, exec = defaultExec) {
  const local = gitleaksPath(root);
  if (existsSync(local)) return local;
  const probe = exec('gitleaks', ['version'], root);
  return probe.status === 0 && !probe.error ? 'gitleaks' : null;
}

// The arguments of one scan of the commits in base..HEAD.
//   source  the git folder to scan (`git rev-parse --absolute-git-dir`)
export function gitleaksArgs({ base, reportFile, source, kitDir = KIT_GITLEAKS }) {
  return [
    'git',
    `--log-opts=${base}..HEAD`,
    '--config', join(kitDir, 'gitleaks.toml'),
    '--gitleaks-ignore-path', kitDir,
    '--ignore-gitleaks-allow',
    '--no-banner',
    '--redact',
    '--report-format', 'json',
    '--report-path', reportFile,
    '--exit-code', '1',
    source,
  ];
}

// Runs the scan. Returns {status: 'pass' | 'found' | 'error' | 'missing', problems}.
//   required  true when a missing gitleaks must fail (lab-checks sets LAB_REQUIRE_GITLEAKS)
export function runGitleaks({ root, base, required = false, exec = defaultExec }) {
  const bin = findGitleaks(root, exec);
  if (bin === null) {
    return { status: 'missing', problems: required ? ['gitleaks is not installed: run `npm run lab -- tools` (cloud) or `winget install --id Gitleaks.Gitleaks` (laptop)'] : [] };
  }
  const reportFile = join(root, '.lab', 'tmp', 'gitleaks.json');
  mkdirSync(dirname(reportFile), { recursive: true });
  rmSync(reportFile, { force: true });
  const source = git(['rev-parse', '--absolute-git-dir'], { cwd: root }).trim();
  const run = exec(bin, gitleaksArgs({ base, reportFile, source }), root);
  let findings = null;
  try {
    findings = JSON.parse(readFileSync(reportFile, 'utf8'));
  } catch {
    // no report: decided below
  }
  rmSync(reportFile, { force: true });
  // Exit 0 is clean and 1 is leaks found. Anything else, or no report, is a scan that
  // did not happen, which is never a pass.
  if (![0, 1].includes(run.status) || !Array.isArray(findings)) {
    const why = stoppedBy(run, TIMEOUT_MS) ?? (String(run.stderr ?? '').trim().split('\n').pop()?.slice(0, 160) || `exit ${run.status}`);
    return { status: 'error', problems: [`gitleaks could not scan (${why})`] };
  }
  if (run.status === 1 && findings.length === 0) return { status: 'error', problems: ['gitleaks reported leaks and left an empty report'] };
  const problems = findings.map((f) => `${String(f.File).replaceAll('\\', '/')}:${f.StartLine} ${f.RuleID} (commit ${String(f.Commit).slice(0, 7)})`);
  return { status: problems.length === 0 ? 'pass' : 'found', problems };
}
