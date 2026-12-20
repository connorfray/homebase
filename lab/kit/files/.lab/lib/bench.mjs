// lab-bench (PROTOCOL.md section 14): the parts of the review bench that need no model.
// Labels are hashed before a run, trials are scored by script, arms are compared on the
// same cases, and a run's size and cost are printed before anything is spent.

import { createHash } from 'node:crypto';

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

export function summaryLines(summary) {
  return Object.entries(summary)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, arm]) => {
      const rate = arm.catchRate === null ? 'no planted trials' : `${arm.catches} of ${arm.plantedTrials} planted trials caught (${Math.round(arm.catchRate * 100)}%)`;
      return `Arm ${name}: ${rate}; ${arm.falsePositives} false positives on decoys; $${arm.costUsd.toFixed(2)}${arm.invalid ? `; ${arm.invalid} invalid trials, not scored` : ''}`;
    });
}
