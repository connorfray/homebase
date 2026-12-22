// The Dependencies check's lockfile part (PROTOCOL.md section 5). Every package in a
// package-lock.json must come from the npm registry, and the name and version in its
// `resolved` URL must be the entry's own: an edited lockfile can otherwise point one
// package at another package's tarball, or at another host.

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { runCommand } from './run.mjs';

const REGISTRY = 'https://registry.npmjs.org/';

// The package name of a lockfile entry: its `name` when it has one (an alias), or else
// the part of its path after the last node_modules/.
export function entryName(path, entry) {
  if (typeof entry.name === 'string' && entry.name !== '') return entry.name;
  const at = path.lastIndexOf('node_modules/');
  return at < 0 ? null : path.slice(at + 'node_modules/'.length);
}

// The one registry URL a package of this name and version may resolve to.
export function expectedUrl(name, version) {
  const base = name.startsWith('@') ? name.slice(name.indexOf('/') + 1) : name;
  // A version's build metadata (after "+") is not part of the tarball's file name.
  return `${REGISTRY}${name}/-/${base}-${String(version).split('+')[0]}.tgz`;
}

// What is wrong with a lockfile: a list of problems. Empty means it passes.
export function lockfileProblems(text, file = 'package-lock.json') {
  let lock;
  try {
    lock = JSON.parse(text);
  } catch {
    return [`${file} is not JSON`];
  }
  if (lock === null || typeof lock.packages !== 'object' || lock.packages === null) {
    return [`${file} has no "packages" map: lockfile version 2 or 3 is needed (npm 7 or later writes it)`];
  }
  const problems = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '' || entry === null || typeof entry !== 'object') continue;
    // A workspace link, or a workspace's own folder: no tarball.
    if (entry.link === true || !path.includes('node_modules/')) continue;
    const where = `${file}: ${path}`;
    if (typeof entry.resolved !== 'string') {
      // A bundled package ships inside its parent's tarball.
      if (entry.inBundle !== true) problems.push(`${where} has no \`resolved\` URL`);
      continue;
    }
    if (!entry.resolved.startsWith(REGISTRY)) {
      problems.push(`${where} resolves outside the npm registry (${entry.resolved.slice(0, 80)})`);
      continue;
    }
    const name = entryName(path, entry);
    if (name === null || typeof entry.version !== 'string') {
      problems.push(`${where} has no name or version to check its URL against`);
      continue;
    }
    if (entry.resolved !== expectedUrl(name, entry.version)) {
      problems.push(`${where} is ${name}@${entry.version}, and its URL names another tarball (${entry.resolved.slice(REGISTRY.length, REGISTRY.length + 80)})`);
    }
    if (typeof entry.integrity !== 'string' || entry.integrity === '') problems.push(`${where} has no integrity hash`);
  }
  return problems;
}

export const isLockfile = (path) => /(^|\/)package-lock\.json$/.test(path);

// The two npm audits of section 5. Both need the network and an installed tree, so they
// run only where node_modules is there.
export const AUDIT = 'npm audit --omit=dev --audit-level=high --json';
export const SIGNATURES = 'npm audit signatures --json';
const AUDIT_LIMIT_MS = 5 * 60 * 1000;
const shellExec = (command, cwd) => runCommand(command, { cwd, limitMs: AUDIT_LIMIT_MS });

// Reads `npm audit --json` (npm 11): how many high and critical advisories. Null when
// the output is not an audit report.
export function auditCounts(json) {
  try {
    const counts = JSON.parse(json)?.metadata?.vulnerabilities;
    if (!Number.isInteger(counts?.high) || !Number.isInteger(counts?.critical)) return null;
    return { high: counts.high, critical: counts.critical };
  } catch {
    return null;
  }
}

// Reads `npm audit signatures --json` (npm 11): the packages with an invalid or a missing
// registry signature, as names. Null when the output is not that report.
export function signatureFaults(json) {
  try {
    const report = JSON.parse(json);
    if (!Array.isArray(report?.invalid) || !Array.isArray(report?.missing)) return null;
    const name = (entry) => (typeof entry === 'string' ? entry : `${entry?.name ?? '?'}@${entry?.version ?? '?'}`);
    return { invalid: report.invalid.map(name), missing: report.missing.map(name) };
  } catch {
    return null;
  }
}

// Runs both audits. Returns {ran, warnings, problems}.
//   An advisory warns and does not block: a new advisory against an old dependency must
//   not stop an unrelated change. A package whose signature is invalid or missing blocks.
//   An audit that could not run (no network, say) warns.
export function runAudits({ root, exec = shellExec }) {
  if (!existsSync(join(root, 'package-lock.json')) || !existsSync(join(root, 'node_modules'))) return { ran: false, warnings: [], problems: [] };
  const warnings = [];
  const problems = [];
  const noReport = (name, { stopped }) => `\`${name}\` gave no report${stopped ? ` (${stopped})` : ''}`;
  const audit = exec(AUDIT, root);
  const counts = auditCounts(audit.stdout ?? '');
  if (counts === null) warnings.push(`${noReport('npm audit', audit)}: the advisories were not checked`);
  else if (counts.high + counts.critical > 0) warnings.push(`npm audit: ${counts.critical} critical and ${counts.high} high advisories against production dependencies`);
  const signatures = exec(SIGNATURES, root);
  const faults = signatureFaults(signatures.stdout ?? '');
  if (faults === null) warnings.push(`${noReport('npm audit signatures', signatures)}: the signatures were not checked`);
  else {
    if (faults.invalid.length > 0) problems.push(`invalid registry signature: ${faults.invalid.slice(0, 5).join(', ')}`);
    if (faults.missing.length > 0) problems.push(`missing registry signature: ${faults.missing.slice(0, 5).join(', ')}`);
  }
  return { ran: true, warnings, problems };
}
