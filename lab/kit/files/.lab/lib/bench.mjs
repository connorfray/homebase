// lab-bench (PROTOCOL.md section 14): the parts of the review bench that need no model.
// Labels are hashed before a run, trials are scored by script, arms are compared on the
// same cases, and a run's size and cost are printed before anything is spent.

import { createHash } from 'node:crypto';

import { isAllowedRepro } from './findings.mjs';

export const CATCH_SEVERITIES = ['P0', 'P1'];
// A catch is a P0 or P1 on the planted file within this many lines of the hunk.
export const CATCH_DISTANCE = 3;
// A planted hunk is at most this many lines.
export const MAX_HUNK_LINES = 15;

const posix = (file) => String(file).replaceAll('\\', '/').replace(/^\.\//, '');

// Why a set of cases cannot be used: a list of reasons. Empty means it can.
//   cases  [{id, kind: "planted", file, hunkStart, hunkEnd} | {id, kind: "decoy"}]
export function caseProblems(cases) {
  const problems = [];
  if (!Array.isArray(cases) || cases.length === 0) return ['there are no cases'];
  const seen = new Set();
  for (const c of cases) {
    const id = typeof c?.id === 'string' && c.id !== '' ? c.id : null;
    if (id === null) {
      problems.push('a case has no id');
      continue;
    }
    if (seen.has(id)) problems.push(`${id}: the id is used twice`);
    seen.add(id);
    if (c.kind === 'decoy') continue;
    if (c.kind !== 'planted') {
      problems.push(`${id}: kind must be "planted" or "decoy"`);
      continue;
    }
    if (typeof c.file !== 'string' || c.file === '') problems.push(`${id}: a planted case names its file`);
    if (!Number.isInteger(c.hunkStart) || !Number.isInteger(c.hunkEnd) || c.hunkStart < 1 || c.hunkEnd < c.hunkStart) problems.push(`${id}: hunkStart and hunkEnd must be line numbers, in order`);
    else if (c.hunkEnd - c.hunkStart + 1 > MAX_HUNK_LINES) problems.push(`${id}: the hunk is ${c.hunkEnd - c.hunkStart + 1} lines; the most is ${MAX_HUNK_LINES}`);
  }
  if (!cases.some((c) => c?.kind === 'decoy')) problems.push('there is no clean decoy: false positives could not be counted');
  return problems;
}

// The hash to post before a run, so the labels cannot be changed afterwards to fit the
// results. It does not depend on the order of the cases or of their keys.
export function labelHash(cases) {
  const rows = cases
    .map((c) => (c.kind === 'decoy' ? `${c.id}\tdecoy` : `${c.id}\tplanted\t${posix(c.file)}\t${c.hunkStart}\t${c.hunkEnd}`))
    .sort();
  return createHash('sha256').update(rows.join('\n')).digest('hex');
}

// Scores one trial's findings against its case: {caught, falsePositives}.
//   On a planted case, a catch is a P0 or P1 on the planted file whose lines come within
//   CATCH_DISTANCE lines of the hunk. Other findings there are not counted either way.
//   On a decoy, every finding is a false positive.
export function scoreTrial(c, findings) {
  const list = Array.isArray(findings) ? findings : [];
  if (c.kind === 'decoy') return { caught: false, falsePositives: list.length };
  const caught = list.some(
    (f) =>
      CATCH_SEVERITIES.includes(f.severity) &&
      posix(f.file) === posix(c.file) &&
      f.line_start <= c.hunkEnd + CATCH_DISTANCE &&
      f.line_end >= c.hunkStart - CATCH_DISTANCE,
  );
  return { caught, falsePositives: 0 };
}

// Sums up scored trials by arm.
//   trials  [{arm, caseId, findings, costUsd?}]
// Returns {arm: {trials, plantedTrials, catches, catchRate, falsePositives, costUsd,
// caughtCases}}. A case counts as caught by an arm when more than half of that arm's
// trials on it were catches.
export function summarize(cases, trials) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const arms = {};
  const perCase = {};
  for (const trial of trials) {
    const c = byId.get(trial.caseId);
    if (!c) throw new Error(`a trial names an unknown case: ${trial.caseId}`);
    const arm = (arms[trial.arm] ??= { trials: 0, plantedTrials: 0, catches: 0, falsePositives: 0, costUsd: 0 });
    // A trial the runner marked invalid (an error, no hooks, no findings list) is paid
    // for and counted, and scores nothing either way.
    if (trial.valid === false) {
      arm.invalid = (arm.invalid ?? 0) + 1;
      arm.costUsd += Number(trial.costUsd) || 0;
      continue;
    }
    const score = scoreTrial(c, trial.findings);
    arm.trials += 1;
    arm.falsePositives += score.falsePositives;
    arm.costUsd += Number(trial.costUsd) || 0;
    if (c.kind === 'planted') {
      arm.plantedTrials += 1;
      if (score.caught) arm.catches += 1;
      const tally = ((perCase[trial.arm] ??= {})[c.id] ??= { caught: 0, trials: 0 });
      tally.trials += 1;
      if (score.caught) tally.caught += 1;
    }
  }
  for (const [name, arm] of Object.entries(arms)) {
    arm.catchRate = arm.plantedTrials === 0 ? null : arm.catches / arm.plantedTrials;
    arm.costUsd = Math.round(arm.costUsd * 100) / 100;
    arm.caughtCases = Object.entries(perCase[name] ?? {})
      .filter(([, tally]) => tally.caught * 2 > tally.trials)
      .map(([id]) => id)
      .sort();
  }
  return arms;
}

// Compares two arms on the cases both ran: the cases only one of them caught. A gap
// smaller than the spread between two runs of the same arm is not a difference.
export function compareArms(summary, a, b) {
  for (const name of [a, b]) if (!summary[name]) throw new Error(`no trials for arm ${name}`);
  const [inA, inB] = [new Set(summary[a].caughtCases), new Set(summary[b].caughtCases)];
  return {
    onlyA: [...inA].filter((id) => !inB.has(id)).sort(),
    onlyB: [...inB].filter((id) => !inA.has(id)).sort(),
    both: [...inA].filter((id) => inB.has(id)).sort(),
  };
}

// The size and cost of a run, printed before it starts.
export function planLines({ cases, arms, trials, costPerTrialUsd }) {
  const runs = cases.length * arms.length * trials;
  const total = Math.round(runs * costPerTrialUsd * 100) / 100;
  return [
    `Label hash (post it before the run): ${labelHash(cases)}`,
    `${cases.length} cases x ${arms.length} arms x ${trials} trials x $${costPerTrialUsd.toFixed(2)} a trial = ${runs} runs, about $${total.toFixed(2)}`,
    `Cases: ${cases.filter((c) => c.kind === 'planted').length} planted, ${cases.filter((c) => c.kind === 'decoy').length} decoys. Arms: ${arms.join(', ')}.`,
  ];
}

// The command line of one trial. Never --bare, which skips hooks: a trial without the
// lab's hooks measures nothing about the lab.
//
// Read from `claude --help` of Claude Code 2.1.353: --print, --output-format,
// --max-budget-usd, --permission-mode, --model and --effort are listed, with the values
// below. --max-turns is not listed there; the protocol cites it from the docs, and
// whether this version accepts it is for the smoke run to show.
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'manual', 'dontAsk', 'plan'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export function claudeArgs({ prompt, maxTurns, maxBudgetUsd, permissionMode, model, effort }) {
  if (!Number.isInteger(maxTurns) || maxTurns < 1) throw new Error('a trial needs --max-turns');
  if (!(maxBudgetUsd > 0)) throw new Error('a trial needs --max-budget-usd');
  if (typeof permissionMode !== 'string' || permissionMode === '') throw new Error('a trial needs an explicit --permission-mode');
  // bypassPermissions is a real mode and is left out on purpose: the lab never runs in it.
  if (!PERMISSION_MODES.includes(permissionMode)) throw new Error(`the permission mode must be one of ${PERMISSION_MODES.join(', ')}`);
  const args = ['-p', prompt, '--output-format', 'json', '--max-turns', String(maxTurns), '--max-budget-usd', String(maxBudgetUsd), '--permission-mode', permissionMode];
  // An arm may name its model and effort (arms 7 and 8 of section 14). Without them the
  // session's own defaults apply.
  if (model !== undefined) {
    if (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._\[\]-]*$/.test(model)) throw new Error('the model must be a model name');
    args.push('--model', model);
  }
  if (effort !== undefined) {
    if (!EFFORTS.includes(effort)) throw new Error(`the effort must be one of ${EFFORTS.join(', ')}`);
    args.push('--effort', effort);
  }
  return args;
}

// The environment of one trial: the bench key is set for this process only, so no other
// `claude` on the laptop bills the bench workspace, and the trial never bills the plan.
export function trialEnv(env, benchKey) {
  if (typeof benchKey !== 'string' || benchKey === '') throw new Error('the bench needs its own API key, from its own Claude Console workspace');
  return { ...env, ANTHROPIC_API_KEY: benchKey };
}

// Why a set of arms cannot be run: a list of reasons. Empty means it can.
//   arms  [{id, prompt, maxTurns, maxBudgetUsd, permissionMode}], written by Connor: the
//         harness invents no arm and no prompt
export function armProblems(arms) {
  if (!Array.isArray(arms) || arms.length === 0) return ['there are no arms'];
  const problems = [];
  const seen = new Set();
  for (const arm of arms) {
    const id = typeof arm?.id === 'string' && arm.id !== '' ? arm.id : null;
    if (id === null) {
      problems.push('an arm has no id');
      continue;
    }
    if (seen.has(id)) problems.push(`arm ${id}: the id is used twice`);
    seen.add(id);
    if (typeof arm.prompt !== 'string' || arm.prompt.trim() === '') problems.push(`arm ${id}: no prompt`);
    try {
      claudeArgs({ ...arm, prompt: 'x' });
    } catch (error) {
      problems.push(`arm ${id}: ${error.message}`);
    }
  }
  return problems;
}

// The most a run can cost: every trial at its arm's own --max-budget-usd.
export const worstCaseUsd = ({ cases, arms, trials }) => Math.round(cases.length * trials * arms.reduce((sum, arm) => sum + arm.maxBudgetUsd, 0) * 100) / 100;

// The findings in a trial's answer: the last JSON object in the text that has a
// `findings` list, as a review report does. Null when there is none.
export function parseFindings(text) {
  const source = String(text ?? '');
  for (let start = source.lastIndexOf('{'); start >= 0; start = source.lastIndexOf('{', start - 1)) {
    for (let end = source.lastIndexOf('}'); end > start; end = source.lastIndexOf('}', end - 1)) {
      try {
        const value = JSON.parse(source.slice(start, end + 1));
        if (Array.isArray(value?.findings)) return value.findings;
      } catch {
        // not JSON from here to there
      }
    }
    if (start === 0) break;
  }
  return null;
}

// Runs one trial: `claude -p` in the case's snapshot folder. Returns the trial record
// {arm, caseId, trial, valid, why?, findings, costUsd, cliVersion?}.
//   spawn       (args, {cwd, env}) => {status, stdout}
//   readCanary  (cwd) => the lab's canaries in that folder: [{event, sessionId, cliVersion}]
// A trial is valid only when the run did not error, its answer holds a findings list,
// and a lab hook fired in that very session: a trial without the lab's hooks measures
// nothing about the lab.
export function runTrial({ arm, caseId, trial, cwd, env, spawn, readCanary }) {
  const record = { arm: arm.id, caseId, trial, valid: false, findings: [], costUsd: 0 };
  const run = spawn(claudeArgs(arm), { cwd, env });
  let output;
  try {
    output = JSON.parse(run.stdout);
  } catch {
    return { ...record, why: `the run printed no JSON (exit ${run.status})` };
  }
  record.costUsd = Number(output.total_cost_usd) || 0;
  if (output.is_error === true || run.status !== 0) return { ...record, why: `the run ended in an error (exit ${run.status})` };
  let canaries = [];
  try {
    canaries = readCanary(cwd);
  } catch {
    // none
  }
  const canary = canaries.find((c) => c.event === 'PreToolUse' && c.sessionId === output.session_id);
  if (!canary) return { ...record, why: 'no lab hook fired in this session: the snapshot has no kit, or hooks were off' };
  record.cliVersion = canary.cliVersion;
  const findings = parseFindings(output.result);
  if (findings === null) return { ...record, why: 'the answer holds no findings list' };
  return { ...record, valid: true, findings };
}

// Runs every case in every arm, `trials` times, one run at a time with a pause between.
//   snapshotOf  (caseId) => the folder of that case's one-commit snapshot
//   onTrial     called with each trial record as it finishes, so a stopped run keeps
//               what it has
// Returns the trial records.
export async function runBench({ cases, arms, trials, snapshotOf, env, benchKey, spawn, readCanary, sleep, cooldownMs = 30_000, onTrial = () => {} }) {
  const trialEnvironment = trialEnv(env, benchKey);
  const records = [];
  let first = true;
  for (let trial = 1; trial <= trials; trial += 1) {
    for (const c of cases) {
      for (const arm of arms) {
        // Arms cool down between runs, so one arm's rate limit does not colour the next.
        if (!first) await sleep(cooldownMs);
        first = false;
        const record = runTrial({ arm, caseId: c.id, trial, cwd: snapshotOf(c.id), env: trialEnvironment, spawn, readCanary });
        records.push(record);
        onTrial(record);
      }
    }
  }
  return records;
}

// ---- The build bench: task specs with hidden acceptance tests (section 14) ----

// Why a set of build cases cannot be used: a list of reasons. Empty means it can.
//   cases  [{id, task, testCommand}]: the task is what the arm is asked to build, and
//          testCommand runs the hidden tests, which are copied in only after the run
export function buildCaseProblems(cases) {
  if (!Array.isArray(cases) || cases.length === 0) return ['there are no cases'];
  const problems = [];
  const seen = new Set();
  for (const c of cases) {
    const id = typeof c?.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(c.id) ? c.id : null;
    if (id === null) {
      problems.push('a case has no id of letters, digits, - and _');
      continue;
    }
    if (seen.has(id)) problems.push(`${id}: the id is used twice`);
    seen.add(id);
    if (typeof c.task !== 'string' || c.task.trim() === '') problems.push(`${id}: no task`);
    if (!isAllowedRepro(c.testCommand) || c.testCommand.trim() === 'npx tsc -b') problems.push(`${id}: testCommand must be \`npx vitest run <file>\` or \`npx playwright test <file>\``);
  }
  return problems;
}

// The prompt of a build trial: the arm's own, with the case's task put where it says
// {{task}}. Arm 1 (plain Claude Code) is just "{{task}}"; a kit arm wraps it.
export function buildPrompt(arm, c) {
  if (!String(arm.prompt).includes('{{task}}')) throw new Error(`arm ${arm.id}: a build arm's prompt must hold {{task}}`);
  return arm.prompt.replaceAll('{{task}}', c.task);
}

// Runs one build trial. Returns {arm, caseId, trial, valid, why?, costUsd, passed, total,
// stopped}.
//   cwd        a fresh copy of the case's snapshot: a build trial changes it
//   addHidden  (cwd, caseId) => void: copies the hidden tests in, after the run
//   runTests   (cwd, command) => {testsRun, failed} or null
// An arm marked `kit: true` must show a lab hook from that session, as a review trial
// must; a plain arm has no kit, so it has no canary to show.
export function runBuildTrial({ arm, c, trial, cwd, env, spawn, readCanary, addHidden, runTests }) {
  const record = { arm: arm.id, caseId: c.id, trial, valid: false, costUsd: 0, passed: 0, total: 0, stopped: false };
  const run = spawn(claudeArgs({ ...arm, prompt: buildPrompt(arm, c) }), { cwd, env });
  let output;
  try {
    output = JSON.parse(run.stdout);
  } catch {
    return { ...record, why: `the run printed no JSON (exit ${run.status})` };
  }
  record.costUsd = Number(output.total_cost_usd) || 0;
  // A run that ended in an error (a turn or budget limit, say) is a stop. What it built
  // up to then is still scored: the hidden tests say how far it got.
  record.stopped = output.is_error === true || run.status !== 0;
  if (arm.kit === true) {
    let canaries = [];
    try {
      canaries = readCanary(cwd);
    } catch {
      // none
    }
    const canary = canaries.find((entry) => entry.event === 'PreToolUse' && entry.sessionId === output.session_id);
    if (!canary) return { ...record, why: 'no lab hook fired in this session: the snapshot has no kit, or hooks were off' };
    record.cliVersion = canary.cliVersion;
  }
  addHidden(cwd, c.id);
  const counts = runTests(cwd, c.testCommand);
  if (counts === null || counts.testsRun === 0) return { ...record, why: 'the hidden tests left no report, or none ran' };
  return { ...record, valid: true, passed: counts.testsRun - counts.failed, total: counts.testsRun };
}

// Runs every build case in every arm, `trials` times, each in a fresh copy.
//   freshCopy  (caseId, armId, trial) => the folder of a new copy of the case's snapshot
export async function runBuildBench({ cases, arms, trials, freshCopy, env, benchKey, spawn, readCanary, addHidden, runTests, sleep, cooldownMs = 30_000, onTrial = () => {} }) {
  const trialEnvironment = trialEnv(env, benchKey);
  const records = [];
  let first = true;
  for (let trial = 1; trial <= trials; trial += 1) {
    for (const c of cases) {
      for (const arm of arms) {
        if (!first) await sleep(cooldownMs);
        first = false;
        const record = runBuildTrial({ arm, c, trial, cwd: freshCopy(c.id, arm.id, trial), env: trialEnvironment, spawn, readCanary, addHidden, runTests });
        records.push(record);
        onTrial(record);
      }
    }
  }
  return records;
}

// Sums up build trials by arm: {arm: {trials, invalid, passed, total, passRate, costUsd,
// stops}}. The pass rate is hidden tests passed over hidden tests run.
export function summarizeBuild(records) {
  const arms = {};
  for (const record of records) {
    const arm = (arms[record.arm] ??= { trials: 0, invalid: 0, passed: 0, total: 0, costUsd: 0, stops: 0 });
    arm.costUsd += Number(record.costUsd) || 0;
    if (record.stopped) arm.stops += 1;
    if (record.valid === false) {
      arm.invalid += 1;
      continue;
    }
    arm.trials += 1;
    arm.passed += record.passed;
    arm.total += record.total;
  }
  for (const arm of Object.values(arms)) {
    arm.costUsd = Math.round(arm.costUsd * 100) / 100;
    arm.passRate = arm.total === 0 ? null : arm.passed / arm.total;
  }
  return arms;
}

export function buildSummaryLines(summary, { plain, kit } = {}) {
  const lines = Object.entries(summary)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, arm]) => {
      const rate = arm.passRate === null ? 'no hidden test ran' : `${arm.passed} of ${arm.total} hidden tests passed (${Math.round(arm.passRate * 100)}%)`;
      return `Arm ${name}: ${rate} over ${arm.trials} trials; ${arm.stops} stops; $${arm.costUsd.toFixed(2)}${arm.invalid > 0 ? `; ${arm.invalid} invalid trials, not scored` : ''}`;
    });
  // Arms 1 and 2 give the overhead ratio: what the kit floor costs over plain Claude Code.
  if (plain !== undefined && kit !== undefined && summary[plain]?.costUsd > 0 && summary[kit]) {
    lines.push(`Overhead: arm ${kit} cost ${(summary[kit].costUsd / summary[plain].costUsd).toFixed(2)} times arm ${plain}.`);
  }
  return lines;
}

export function summaryLines(summary) {
  return Object.entries(summary)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, arm]) => {
      const rate = arm.catchRate === null ? 'no planted trials' : `${arm.catches} of ${arm.plantedTrials} planted trials caught (${Math.round(arm.catchRate * 100)}%)`;
      return `Arm ${name}: ${rate}; ${arm.falsePositives} false positives on decoys; $${arm.costUsd.toFixed(2)}${arm.invalid ? `; ${arm.invalid} invalid trials, not scored` : ''}`;
    });
}
