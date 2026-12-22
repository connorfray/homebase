// The gitleaks part of the Secrets check (PROTOCOL.md section 5).

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { KIT } from '../bin/installer.mjs';
import { findGitleaks, gitleaksArgs, runGitleaks } from '../files/.lab/lib/gitleaks.mjs';
import { makeRepo } from './helpers.mjs';

const KIT_DIR = path.join(KIT, 'files', '.lab', 'gitleaks');
const finding = (file, line, rule) => ({ RuleID: rule, File: file, StartLine: line, Commit: 'abcdef0123456789' });
// A stand-in gitleaks: `version` works, and a scan writes `report` and exits with `status`.
const fake = ({ status = 0, report = [], installed = true, stderr = '', error } = {}) => {
  const calls = [];
  const exec = (bin, args) => {
    calls.push([bin, ...args]);
    if (args[0] === 'version') return installed ? { status: 0 } : { status: null, error: new Error('ENOENT') };
    if (report !== null) writeFileSync(args[args.indexOf('--report-path') + 1], typeof report === 'string' ? report : JSON.stringify(report));
    return { status, stderr, error };
  };
  return { exec, calls };
};

test('the kit config is gitleaks\' default rules, allowing only the lock\'s digests, and the ignore file is empty', () => {
  const config = readFileSync(path.join(KIT_DIR, 'gitleaks.toml'), 'utf8');
  assert.match(config, /^\[extend\]\nuseDefault = true$/m);
  // One thing is allowed: the generic key rule on the kit's own lock, whose digests it
  // reads as keys. No rule is turned off, and no other path or rule is excused.
  assert.doesNotMatch(config, /disabledRules|\[allowlist\]|regexes|commits|stopwords/i);
  assert.equal(config.match(/^\[\[allowlists\]\]$/gm).length, 1);
  assert.match(config, /^targetRules = \["generic-api-key"\]$/m);
  assert.match(config, /^paths = \['''\^\\\.lab\/lock\\\.json\$'''\]$/m);
  const ignore = readFileSync(path.join(KIT_DIR, '.gitleaksignore'), 'utf8');
  assert.deepEqual(ignore.split('\n').filter((line) => line.trim() !== '' && !line.startsWith('#')), []);
});

test('the scan names the kit config and ignore folder, and ignores gitleaks:allow', () => {
  const args = gitleaksArgs({ base: 'abc123', reportFile: 'out.json', source: '/repo/.git', kitDir: '/kit/gitleaks' });
  assert.equal(args[0], 'git');
  assert.ok(args.includes('--log-opts=abc123..HEAD'));
  assert.equal(args[args.indexOf('--config') + 1], path.join('/kit/gitleaks', 'gitleaks.toml'));
  assert.equal(args[args.indexOf('--gitleaks-ignore-path') + 1], '/kit/gitleaks');
  for (const flag of ['--ignore-gitleaks-allow', '--redact', '--no-banner']) assert.ok(args.includes(flag), flag);
  assert.deepEqual(args.slice(args.indexOf('--report-format')), ['--report-format', 'json', '--report-path', 'out.json', '--exit-code', '1', '/repo/.git']);
  // The git folder is scanned, not the working tree: gitleaks 8.30.1 reads a
  // .gitleaksignore at the root of the folder it scans, whatever the ignore path says.
  assert.notEqual(args.at(-1), '.');
});

test('clean, found, and a scan that did not happen', (t) => {
  const repo = makeRepo(t);
  const seen = fake();
  runGitleaks({ root: repo.root, base: 'main', exec: seen.exec });
  assert.equal(path.resolve(seen.calls.at(-1).at(-1)), path.join(repo.root, '.git'), 'the git folder is what gets scanned');
  const run = (options, required = false) => runGitleaks({ root: repo.root, base: 'main', required, exec: fake(options).exec });
  assert.deepEqual(run({}), { status: 'pass', problems: [] });
  assert.deepEqual(run({ status: 1, report: [finding('src\\config.ts', 3, 'github-pat'), finding('.env', 1, 'generic-api-key')] }), {
    status: 'found',
    problems: ['src/config.ts:3 github-pat (commit abcdef0)', '.env:1 generic-api-key (commit abcdef0)'],
  });
  // No report, an unreadable one, a crash, or leaks with an empty report: never a pass.
  assert.deepEqual(run({ report: null }), { status: 'error', problems: ['gitleaks could not scan (exit 0)'] });
  assert.equal(run({ report: 'not json' }).status, 'error');
  assert.deepEqual(run({ status: 126, report: [], stderr: 'FTL: bad config\n' }), { status: 'error', problems: ['gitleaks could not scan (FTL: bad config)'] });
  assert.deepEqual(run({ status: null, report: null, stderr: '5 commits scanned\n', error: { code: 'ETIMEDOUT' } }), {
    status: 'error', problems: ["gitleaks could not scan (the lab's 5-minute time limit stopped it)"],
  });
  assert.deepEqual(run({ status: 1, report: [] }), { status: 'error', problems: ['gitleaks reported leaks and left an empty report'] });
  assert.equal(existsSync(path.join(repo.root, '.lab', 'tmp', 'gitleaks.json')), false, 'the report is removed');
});

test('a missing gitleaks fails only where it is required; the one from lab tools is preferred', (t) => {
  const repo = makeRepo(t);
  const missing = fake({ installed: false });
  assert.equal(findGitleaks(repo.root, missing.exec), null);
  assert.deepEqual(runGitleaks({ root: repo.root, base: 'main', exec: missing.exec }), { status: 'missing', problems: [] });
  const required = runGitleaks({ root: repo.root, base: 'main', required: true, exec: missing.exec });
  assert.equal(required.status, 'missing');
  assert.match(required.problems[0], /gitleaks is not installed: run `npm run lab -- tools`/);
  assert.equal(findGitleaks(repo.root, fake().exec), 'gitleaks');
  repo.write('.lab/tmp/tools/gitleaks', 'binary');
  const local = fake({ installed: false });
  assert.equal(findGitleaks(repo.root, local.exec), path.join(repo.root, '.lab', 'tmp', 'tools', 'gitleaks'));
  assert.equal(local.calls.length, 0);
});

test('the workflow gets gitleaks and requires it', () => {
  const workflow = readFileSync(path.join(KIT, 'files', '.github', 'workflows', 'lab-checks.yml'), 'utf8');
  const tools = workflow.indexOf('- run: node .lab/bin/lab.mjs tools');
  const check = workflow.indexOf('- run: node .lab/bin/lab.mjs check --ci');
  assert.ok(tools > 0 && tools < check, '`lab tools` runs before `lab check`');
  assert.match(workflow.slice(check), /^\s+LAB_REQUIRE_GITLEAKS: "1"$/m);
});

// With the real gitleaks, where it is installed. CI runners have none, so this is skipped there.
const real = spawnSync('gitleaks', ['version'], { encoding: 'utf8' });
test('the real gitleaks finds a token the repo tries to excuse three ways', { skip: real.status !== 0 || real.error ? 'gitleaks is not installed here' : false }, (t) => {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\n');
  const base = repo.commit('base');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('src/ok.ts', 'export const ok = 1;\n');
  repo.commit('clean');
  const scan = () => runGitleaks({ root: repo.root, base, required: true });
  assert.deepEqual(scan(), { status: 'pass', problems: [] });
  // Made at run time, so no token-shaped text is in this file.
  // Letters and digits only, as in a real token: base64url would add "-" and "_".
  const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const token = ['ghp', '_', ...Array.from(randomBytes(36), (byte) => ALNUM[byte % ALNUM.length])].join('');
  assert.equal(token.length, 40);
  repo.write('src/config.ts', `export const token = "${token}"; // gitleaks:allow\n`);
  repo.commit('add a token');
  const found = scan();
  assert.equal(found.status, 'found', found.problems.join('\n'));
  assert.match(found.problems[0], /^src\/config\.ts:1 \S+ \(commit [0-9a-f]{7}\)$/);
  // The repo's own config and ignore file cannot silence it either.
  repo.write('.gitleaks.toml', 'title = "quiet"\n[allowlist]\npaths = [\'\'\'.*\'\'\']\n');
  repo.write('.gitleaksignore', `${repo.git('rev-parse', 'HEAD')}:src/config.ts:github-pat:1\n`);
  repo.commit('try to excuse it');
  assert.equal(scan().status, 'found');
  // Deleting the file later does not take the token out of the commits.
  repo.git('rm', '-q', 'src/config.ts');
  repo.commit('remove it');
  assert.equal(scan().status, 'found');
});

test('the real gitleaks passes the kit lock and still finds a token beside it', { skip: real.status !== 0 || real.error ? 'gitleaks is not installed here' : false }, (t) => {
  const repo = makeRepo(t);
  repo.write('.gitignore', '.lab/tmp/\n');
  const base = repo.commit('base');
  repo.git('switch', '-q', '-c', 'lab/install-kit');
  // The line of a real lock that the generic rule reads as a key.
  const digest = Array.from(randomBytes(32), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const lock = { kitVersion: '0.1.1', kitCommit: 'a'.repeat(40), installedAt: '2026-12-21T00:00:00Z', files: { '.lab/lib/secrets.mjs': digest } };
  repo.write('.lab/lock.json', `${JSON.stringify(lock, null, 2)}\n`);
  repo.commit('the lock');
  const scan = () => runGitleaks({ root: repo.root, base, required: true });
  assert.deepEqual(scan(), { status: 'pass', problems: [] });
  // The same line in any other file is still found.
  repo.write('config/keys.json', `${JSON.stringify(lock, null, 2)}\n`);
  repo.commit('the same text elsewhere');
  const found = scan();
  assert.equal(found.status, 'found', found.problems.join('\n'));
  assert.match(found.problems.join('\n'), /^config\/keys\.json:\d+ generic-api-key /m);
  assert.doesNotMatch(found.problems.join('\n'), /\.lab\/lock\.json/);
});
