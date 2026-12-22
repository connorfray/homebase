// Acceptance verdicts (PROTOCOL.md section 5, "Acceptance"). Each acceptance check of
// the brief gets VERIFIED, NOT VERIFIED or INCONCLUSIVE, with its evidence level. "Run
// the code. Reading the diff is not verification": a verdict comes from running the
// check's own verify-by command, never from the lead saying so.
//
// `lab check` runs outside the guard hook, so it runs a verify-by command only when it
// is one of the test-runner forms a repro may use. Anything else is INCONCLUSIVE, and a
// check that is not VERIFIED goes on Connor's card.

import { isAllowedRepro } from './findings.mjs';
import { runCommand } from './run.mjs';

export const EVIDENCE = ['live run', 'test', 'type check', 'none'];

// The acceptance checks of a brief, in order: [{id, what, command, evidence}].
// A line reads: - <what>: `<command>` (evidence: <level>)
export function parseAcceptance(briefText) {
  const section = /^## Acceptance checks\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(String(briefText).replace(/\r\n/g, '\n'))?.[1] ?? '';
  const items = [];
  for (const line of section.split('\n')) {
    const item = /^- (.+)$/.exec(line.trim())?.[1];
    if (!item) continue;
    const command = /`([^`]+)`/.exec(item)?.[1]?.trim() ?? '';
    const evidence = EVIDENCE.find((level) => new RegExp(`evidence: ${level}\\b`).test(item)) ?? 'none';
    const what = item.split('`')[0].replace(/\(evidence:[^)]*\)\s*$/, '').replace(/[:\s]+$/, '').trim();
    items.push({ id: `A${items.length + 1}`, what, command, evidence });
  }
  return items;
}

// Judges each acceptance check on the tree as it is: {acceptance, lines}.
//   run  (command) => {exit, stopped}, as runCommand returns them
export function judgeAcceptance({ root, briefText, run = (command) => runCommand(command, { cwd: root }) }) {
  const acceptance = [];
  const lines = [];
  for (const item of parseAcceptance(briefText)) {
    let verdict;
    let evidence = item.evidence;
    let why = '';
    if (item.evidence === 'none' || item.command === '') {
      [verdict, evidence, why] = ['INCONCLUSIVE', 'none', 'it names no evidence'];
    } else if (item.evidence === 'live run') {
      // A live run is seen by a person or a browser, not by this script.
      [verdict, why] = ['INCONCLUSIVE', 'a live run is for Connor to see'];
    } else if (!isAllowedRepro(item.command)) {
      [verdict, evidence, why] = ['INCONCLUSIVE', 'none', 'the lab runs only `npx vitest run`, `npx playwright test` and `npx tsc -b` as verify-by commands'];
    } else {
      const { exit, stopped } = run(item.command);
      if (stopped) [verdict, evidence, why] = ['INCONCLUSIVE', 'none', `\`${item.command}\` did not finish: ${stopped}`];
      else if (exit === 0) verdict = 'VERIFIED';
      else [verdict, why] = ['NOT VERIFIED', `\`${item.command}\` fails`];
    }
    acceptance.push({ id: item.id, verdict, evidence });
    lines.push(`- acceptance ${item.id} (${item.what.slice(0, 60)}): ${verdict}${verdict === 'VERIFIED' ? `, by ${evidence}` : ` (${why})`}`);
  }
  return { acceptance, lines };
}
