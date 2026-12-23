// The brief (PROTOCOL.md section 4): the one lab file the lead writes. `lab brief` makes
// it from the template with Connor's words filled in; `lab brief --check` reads it back
// and refuses until every part is there. The check is by script, so a brief cannot be
// waved through.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { firstPathMatch } from './glob.mjs';
import { computeLane, maxLane } from './lanes.mjs';
import { branchDir } from './state.mjs';
import { loadTemplate, render } from './templates.mjs';

export const TODO = 'TODO';
const EVIDENCE = ['live run', 'test', 'type check', 'none'];
const FIX_WORDS = /\b(fix|fixes|fixed|bug|bugs|broken|error|errors|crash|crashes|fail|fails|failing|wrong|regression)\b|doesn't work|does not work/i;
const RULE = 'Make the smallest change that passes the acceptance checks; no unrequested refactors.';
// One-way doors by default: auth paths, wrangler files and deploy workflows.
export const DEFAULT_DOOR_GLOBS = ['**/*auth*', '**/wrangler.*', '.github/workflows/*deploy*'];
export const doorGlobs = (project) => (project.oneWayDoorGlobs?.length > 0 ? project.oneWayDoorGlobs : DEFAULT_DOOR_GLOBS);

export const briefPath = (root, branch) => join(branchDir(root, branch), 'brief.md');

// True when Connor's words mark the change as a bug fix.
export const looksLikeFix = (task) => FIX_WORDS.test(task);

// Writes the brief from its template, unless it is already there. Returns its path.
export function ensureBrief(root, branch, state) {
  const path = briefPath(root, branch);
  if (!existsSync(path)) {
    const text = render(loadTemplate('brief'), {
      branch,
      lane: state.lane.effective,
      task: state.task.text,
      goal: TODO,
      acceptance: `- ${TODO}: \`<command that fails today>\` (evidence: test)`,
      testSeam: TODO,
      regressionTest: looksLikeFix(state.task.text) ? TODO : 'not a fix',
      outOfScope: TODO,
      predictedPaths: `- ${TODO}`,
      predictedLines: TODO,
      lessons: 'lessons: unavailable',
    });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return path;
}

// The text under each "## " heading.
function sections(text) {
  const found = {};
  let name = null;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const m = /^## (.+)$/.exec(line);
    if (m) {
      name = m[1].trim();
      found[name] = '';
    } else if (name !== null) {
      found[name] += `${line}\n`;
    }
  }
  return found;
}
const listItems = (text) => text.split('\n').map((line) => /^- (.+)$/.exec(line.trim())?.[1]).filter(Boolean);

// Reads a brief. Returns {problems, predictedPaths, predictedLines, door}.
//   notAFix  true when Connor answered `not a fix`
export function checkBrief(text, { task, lanes, project, notAFix = false }) {
  const problems = [];
  const part = sections(text);
  const body = (name) => (part[name] ?? '').trim();
  const filled = (name, label = name) => {
    const value = body(name);
    if (value === '' || value.includes(TODO)) problems.push(`"${label}" is not filled in`);
    return value;
  };

  // Connor's words must still be his: the block is compared with what the hook copied.
  const words = /<owner-words>\n([\s\S]*?)\n<\/owner-words>/.exec(part["Connor's words"] ?? '');
  if (!words || words[1] !== task) problems.push("Connor's words were changed: restore them exactly as the script wrote them");
  if (!body('Rule').includes(RULE)) problems.push('the smallest-change rule line is missing');

  filled('Goal');
  filled('Test seam');
  filled('Out of scope');
  const acceptance = listItems(filled('Acceptance checks'));
  if (acceptance.length === 0) problems.push('there is no acceptance check');
  for (const item of acceptance) {
    if (!/`[^`]+`/.test(item)) problems.push(`acceptance check without a verify-by command in backticks: ${item.slice(0, 60)}`);
    if (!EVIDENCE.some((level) => new RegExp(`evidence: ${level}\\b`).test(item))) {
      problems.push(`acceptance check without "evidence: ${EVIDENCE.join(' | ')}": ${item.slice(0, 60)}`);
    }
  }
  const regression = filled('Regression test');
  // The section opens with the template's own explanation: the answer is its last line.
  const answer = regression.split('\n').filter((line) => line.trim() !== '').pop() ?? '';
  if (looksLikeFix(task) && !notAFix && /^not a fix\b/i.test(answer.trim())) {
    problems.push('the task reads as a bug fix: name the test that fails on the old code, or Connor answers `not a fix`');
  }

  const predicted = part['Predicted change'] ?? '';
  const predictedPaths = listItems(predicted.split('Counted lines:')[0]).filter((p) => !p.includes(TODO));
  if (predictedPaths.length === 0) problems.push('no predicted paths');
  const lines = /^Counted lines: (\d+)\s*$/m.exec(predicted);
  if (!lines) problems.push('"Counted lines" is not a number');
  const predictedLines = lines ? Number(lines[1]) : 0;

  // The predicted lane: the paths as if each were changed, the lines spread over them.
  let lane = 'docs';
  let reasons = [];
  if (predictedPaths.length > 0) {
    try {
      const share = Math.ceil(predictedLines / predictedPaths.length);
      const result = computeLane({
        files: predictedPaths.map((path) => ({ path, added: share, deleted: 0, binary: false })),
        lanes,
        project,
      });
      ({ lane, reasons } = result);
    } catch (error) {
      problems.push(`a predicted path cannot be read (${error.message})`);
    }
  }
  const doorPaths = lane === 'critical' ? predictedPaths.filter((path) => firstPathMatch(doorGlobs(project), path)) : [];
  if (doorPaths.length > 0) {
    const approach = body('Approach');
    if (approach === '' || approach.includes(TODO)) problems.push('a one-way door needs an "## Approach" section');
    else if (approach.split('\n').length > 10) problems.push('the approach is over 10 lines');
    const rollback = body('Rollback');
    if (rollback === '' || rollback.includes(TODO)) problems.push('a one-way door needs a "## Rollback" section');
  }
  return { problems, predictedPaths, predictedLines, lane, reasons, doorPaths };
}

// Applies a checked brief to the state: the predicted lane (which only rises), the
// ceiling of the lane now in effect, and the next phase.
export function applyBrief(state, brief, project) {
  state.lane.predicted = maxLane(state.lane.predicted, brief.lane);
  state.lane.effective = maxLane(state.lane.effective, brief.lane);
  state.lane.reasons = brief.reasons.slice(0, 10);
  state.budget.ceilingUsd = project.budgets[state.lane.effective].ceilingUsd;
  if (brief.doorPaths.length > 0) {
    state.phase = 'door';
    state.pendingCard = { id: 'one-way-door', replies: ['go', 'stop'] };
  } else {
    state.phase = 'build';
  }
  return state;
}

export function readBriefFile(root, branch) {
  try {
    return readFileSync(briefPath(root, branch), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
