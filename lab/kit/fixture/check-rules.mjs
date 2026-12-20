#!/usr/bin/env node
// Checks the seeded architecture rules against the real dependency-cruiser (PROTOCOL.md
// section 5: "each rule has a must-fail fixture"). It needs the network, so it is not
// part of kit-test. Run it from a homebase clone after changing a rule or a fixture:
//
//   node lab\kit\fixture\check-rules.mjs
//
// It copies this fixture app and the seeded .dependency-cruiser.cjs to a temp folder,
// runs `npm install` there, and then shows that:
//   - the clean app breaks no rule;
//   - each folder under must-fail/, laid over the app, breaks its own rule and no other.

import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED = join(dirname(HERE), 'seed', '.dependency-cruiser.cjs');
const shell = true;

// The names of the rules broken in `dir`, sorted, without repeats.
function broken(dir) {
  const options = { cwd: dir, encoding: 'utf8', shell, maxBuffer: 64 * 1024 * 1024 };
  // The exit code is taken from the plain command, which is the one `lab check` runs.
  const plain = spawnSync('npx depcruise apps packages', options);
  const run = { ...spawnSync('npx depcruise apps packages --output-type json', options), status: plain.status };
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    throw new Error(`depcruise printed no JSON (exit ${run.status}): ${run.stderr.slice(0, 400)}`);
  }
  const errors = report.summary.violations.filter((violation) => violation.rule.severity === 'error');
  return { rules: [...new Set(errors.map((violation) => violation.rule.name))].sort(), exit: run.status };
}

const work = mkdtempSync(join(tmpdir(), 'lab-kit-fixture-'));
let failed = 0;
const report = (ok, text) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};
try {
  const installed = join(work, 'installed');
  cpSync(HERE, installed, { recursive: true, filter: (source) => !/[\\/](must-fail|node_modules)([\\/]|$)/.test(source) });
  execFileSync('npm install --no-audit --no-fund', { cwd: installed, stdio: ['ignore', 'ignore', 'inherit'], shell: true });

  cpSync(SEED, join(installed, '.dependency-cruiser.cjs'));
  const clean = broken(installed);
  report(clean.rules.length === 0 && clean.exit === 0, `the clean app breaks no rule (exit ${clean.exit}${clean.rules.length > 0 ? `; broke ${clean.rules.join(', ')}` : ''})`);

  const { forbidden } = (await import(`file://${SEED.replaceAll('\\', '/')}`)).default;
  const cases = readdirSync(join(HERE, 'must-fail')).sort();
  for (const rule of forbidden.map((r) => r.name)) {
    if (!cases.includes(rule)) report(false, `${rule}: no must-fail folder`);
  }
  for (const rule of cases) {
    cpSync(join(HERE, 'must-fail', rule), installed, { recursive: true });
    const result = broken(installed);
    report(result.rules.length === 1 && result.rules[0] === rule && result.exit !== 0, `${rule}: broke [${result.rules.join(', ')}], exit ${result.exit}`);
    // Take the overlay out again: back to the clean app.
    for (const file of readdirSync(join(HERE, 'must-fail', rule), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())) {
      rmSync(join(installed, file.parentPath.slice(join(HERE, 'must-fail', rule).length), file.name));
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(failed === 0 ? 'Every rule has a must-fail fixture that breaks it, and only it.' : `${failed} checks failed.`);
process.exitCode = failed === 0 ? 0 : 1;
