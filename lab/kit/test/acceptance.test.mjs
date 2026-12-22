// Acceptance verdicts (PROTOCOL.md section 5, "Acceptance").

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { EVIDENCE, judgeAcceptance, parseAcceptance } from '../files/.lab/lib/acceptance.mjs';
import { briefPath } from '../files/.lab/lib/brief.mjs';
import { validate } from '../files/.lab/lib/schema.mjs';
import { loadSchema, readState, writeState } from '../files/.lab/lib/state.mjs';
import { makeRepo } from './helpers.mjs';

const brief = (...items) => `# Brief\n\n## Goal\nAdd a total.\n\n## Acceptance checks\nEach check names a command that fails today.\n\n${items.map((item) => `- ${item}`).join('\n')}\n\n## Test seam\nThe cart module.\n`;
const BRIEF = brief(
  'The total multiplies by quantity: `npx vitest run src/cart.test.ts -t "multiplies"` (evidence: test)',
  'The types still build: `npx tsc -b` (evidence: type check)',
  'The cart page shows the total: `npm run dev` (evidence: live run)',
  'The deploy works: `npx wrangler deploy` (evidence: test)',
  'Nothing else changed (evidence: none)',
);

test('the brief\'s acceptance checks are read in order, with ids', () => {
  assert.deepEqual(parseAcceptance(BRIEF), [
    { id: 'A1', what: 'The total multiplies by quantity', command: 'npx vitest run src/cart.test.ts -t "multiplies"', evidence: 'test' },
    { id: 'A2', what: 'The types still build', command: 'npx tsc -b', evidence: 'type check' },
    { id: 'A3', what: 'The cart page shows the total', command: 'npm run dev', evidence: 'live run' },
    { id: 'A4', what: 'The deploy works', command: 'npx wrangler deploy', evidence: 'test' },
    { id: 'A5', what: 'Nothing else changed', command: '', evidence: 'none' },
  ]);
  // Only the acceptance section is read, and Windows line ends do not matter.
  assert.equal(parseAcceptance(BRIEF.replaceAll('\n', '\r\n')).length, 5);
  assert.deepEqual(parseAcceptance('# Brief\n\n## Goal\n- not an acceptance check: `x` (evidence: test)\n'), []);
  assert.deepEqual(parseAcceptance(''), []);
  assert.deepEqual(EVIDENCE, loadSchema('state').$defs.acceptance.properties.evidence.enum);
});

test('a verdict comes from running the command, and only test-runner commands are run', () => {
  const ran = [];
  const passing = (command) => { ran.push(command); return { exit: 0, stopped: null }; };
  const { acceptance, lines } = judgeAcceptance({ briefText: BRIEF, run: passing });
  assert.deepEqual(acceptance, [
    { id: 'A1', verdict: 'VERIFIED', evidence: 'test' },
    { id: 'A2', verdict: 'VERIFIED', evidence: 'type check' },
    // A live run is not something this script can see.
    { id: 'A3', verdict: 'INCONCLUSIVE', evidence: 'live run' },
    // `npx wrangler deploy` is never run by `lab check`, whatever the brief says.
    { id: 'A4', verdict: 'INCONCLUSIVE', evidence: 'none' },
    { id: 'A5', verdict: 'INCONCLUSIVE', evidence: 'none' },
  ]);
  assert.deepEqual(ran, ['npx vitest run src/cart.test.ts -t "multiplies"', 'npx tsc -b']);
  for (const entry of acceptance) assert.deepEqual(validate({ ...loadSchema('state').$defs.acceptance, $defs: loadSchema('state').$defs }, entry), []);
  assert.deepEqual(lines, [
    '- acceptance A1 (The total multiplies by quantity): VERIFIED, by test',
    '- acceptance A2 (The types still build): VERIFIED, by type check',
    '- acceptance A3 (The cart page shows the total): INCONCLUSIVE (a live run is for Connor to see)',
    '- acceptance A4 (The deploy works): INCONCLUSIVE (the lab runs only `npx vitest run`, `npx playwright test` and `npx tsc -b` as verify-by commands)',
    '- acceptance A5 (Nothing else changed): INCONCLUSIVE (it names no evidence)',
  ]);
});

test('command line: lab check records a verdict for each acceptance check of the brief', (t) => {
  const repo = makeRepo(t, { kit: true });
  repo.write('.gitignore', '.lab/work/\n.lab/tmp/\n');
  // A stand-in npx, first on the path: `tsc -b` passes and anything else fails.
  const bin = path.join(repo.root, 'fake-bin');
  mkdirSync(bin);
  const script = path.join(bin, 'fake-npx.mjs');
  writeFileSync(script, "process.exit(process.argv[2] === 'tsc' ? 0 : 1);\n");
  writeFileSync(path.join(bin, 'npx'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(path.join(bin, 'npx'), 0o755);
  writeFileSync(path.join(bin, 'npx.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  const project = JSON.parse(readFileSync(new URL('../seed/.lab/project.json', import.meta.url), 'utf8'));
  repo.write('.lab/project.json', `${JSON.stringify({ ...project, commands: {} }, null, 2)}\n`);
  const base = repo.commit('install the kit');
  repo.git('switch', '-q', '-c', 'lab/x');
  repo.write('README.md', '# Test repo\n\nMore.\n');
  repo.commit('Docs');
  writeState(repo.root, 'lab/x', {
    base, phase: 'build',
    lane: { predicted: 'docs', computed: null, labeled: null, raised: null, effective: 'docs', reasons: [] },
    task: { text: 'say more in the readme', promptSha256: 'b'.repeat(64) },
    approvals: [], decisions: [], checks: [], acceptance: [], reviews: [],
    meter: { reliable: false, contextPeak: 0, transcripts: {} },
    budget: { ceilingUsd: 1.5, prSpendUsd: 0, raisesUsd: [] },
    canaries: {}, outsideText: [],
  });
  mkdirSync(path.dirname(briefPath(repo.root, 'lab/x')), { recursive: true });
  writeFileSync(briefPath(repo.root, 'lab/x'), BRIEF);
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), 'check'], { cwd: repo.root, env: { ...env, [pathKey]: `${bin}${path.delimiter}${env[pathKey] ?? process.env.PATH}` }, encoding: 'utf8' });
  // A check that is not VERIFIED does not fail the step: it goes on Connor's card.
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /- acceptance A1 \(The total multiplies by quantity\): NOT VERIFIED \(`npx vitest run src\/cart\.test\.ts -t "multiplies"` fails\)\n- acceptance A2 \(The types still build\): VERIFIED, by type check\n/);
  assert.deepEqual(readState(repo.root, 'lab/x').acceptance, [
    { id: 'A1', verdict: 'NOT VERIFIED', evidence: 'test' },
    { id: 'A2', verdict: 'VERIFIED', evidence: 'type check' },
    { id: 'A3', verdict: 'INCONCLUSIVE', evidence: 'live run' },
    { id: 'A4', verdict: 'INCONCLUSIVE', evidence: 'none' },
    { id: 'A5', verdict: 'INCONCLUSIVE', evidence: 'none' },
  ]);
});

test('a failing command is NOT VERIFIED, and a brief cannot slip a second command in', () => {
  const failing = judgeAcceptance({ briefText: BRIEF, run: (command) => ({ exit: command.includes('vitest') ? 1 : 0, stopped: null }) });
  assert.deepEqual(failing.acceptance.slice(0, 2), [{ id: 'A1', verdict: 'NOT VERIFIED', evidence: 'test' }, { id: 'A2', verdict: 'VERIFIED', evidence: 'type check' }]);
  assert.equal(failing.lines[0], '- acceptance A1 (The total multiplies by quantity): NOT VERIFIED (`npx vitest run src/cart.test.ts -t "multiplies"` fails)');
  const ran = [];
  const sneaky = brief(
    'A: `npx vitest run a.test.ts && git push --force` (evidence: test)',
    'B: `npx vitest run a.test.ts; rm -rf .` (evidence: test)',
    'C: `npx vitest run $(id).test.ts` (evidence: test)',
    'D: `npx tsc -b --force` (evidence: type check)',
  );
  const judged = judgeAcceptance({ briefText: sneaky, run: (command) => { ran.push(command); return { exit: 0, stopped: null }; } });
  assert.deepEqual(ran, []);
  assert.ok(judged.acceptance.every((entry) => entry.verdict === 'INCONCLUSIVE' && entry.evidence === 'none'));
});

test('a command the lab stopped is INCONCLUSIVE: it neither passed nor failed', () => {
  const stopped = "the lab's 20-minute time limit stopped it";
  const { acceptance, lines } = judgeAcceptance({ briefText: BRIEF, run: () => ({ exit: 1, stopped }) });
  assert.deepEqual(acceptance[0], { id: 'A1', verdict: 'INCONCLUSIVE', evidence: 'none' });
  assert.match(lines[0], /INCONCLUSIVE \(`npx vitest run .*` did not finish: the lab's 20-minute time limit stopped it\)$/);
});
