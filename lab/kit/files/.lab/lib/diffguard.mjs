// Diff-guard (PROTOCOL.md section 5): finds the ways a change can weaken its own checks.
// "The control is the human disposition, not the detector": an item that needs a decision
// stays open until Connor types `diff-guard ok <rule> <reason>`.

import { firstFileMatch, firstPathMatch } from './glob.mjs';

// level: what the item is. `needs`: in which lanes it needs Connor's decision ("all", or
// "upper" for standard and critical only).
export const RULES = {
  only: { level: 'fail', needs: 'all', what: 'a focused test (.only)' },
  'conflict-marker': { level: 'fail', needs: 'all', what: 'a merge conflict marker' },
  'old-migration': { level: 'fail', needs: 'all', what: 'an edited or deleted old migration' },
  'no-verify': { level: 'fail', needs: 'all', what: '--no-verify' },
  'continue-on-error': { level: 'fail', needs: 'all', what: 'continue-on-error in a workflow' },
  'skip-ci': { level: 'fail', needs: 'all', what: 'a marker that makes GitHub skip CI' },
  skip: { level: 'warn', needs: 'all', what: 'a skipped test (.skip)' },
  fixme: { level: 'warn', needs: 'all', what: 'test.fixme' },
  todo: { level: 'warn', needs: 'all', what: 'test.todo' },
  'deleted-test': { level: 'warn', needs: 'all', what: 'deleted tests' },
  'fewer-expect': { level: 'warn', needs: 'all', what: 'fewer expect( calls' },
  'ts-ignore': { level: 'warn', needs: 'all', what: 'a new @ts-ignore' },
  'ts-expect-error': { level: 'warn', needs: 'all', what: 'a new @ts-expect-error' },
  'ts-nocheck': { level: 'warn', needs: 'all', what: 'a new @ts-nocheck' },
  'eslint-disable': { level: 'warn', needs: 'upper', what: 'a new eslint-disable' },
  'as-any': { level: 'warn', needs: 'upper', what: 'a new `as any`' },
  'config-edit': { level: 'warn', needs: 'upper', what: 'a build or test config edit' },
  'workflow-edit': { level: 'warn', needs: 'upper', what: 'a workflow edit' },
  'instruction-file': { level: 'warn', needs: 'upper', what: 'a nested CLAUDE.md or AGENTS.md edit' },
};

const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|((^|\/)(__tests__|e2e|tests?)\/)/i;
const CODE_FILE = /\.[cm]?[jt]sx?$/i;
const MARKDOWN = /\.mdx?$/i;
const TEST_CALL = /(^|[^\w.])(it|test|describe)(\.(each|concurrent|sequential|skip|only|fixme|todo|fails|runIf|skipIf)\b[^(]*)?\s*\(/;
const count = (lines, pattern) => lines.filter((entry) => pattern.test(entry.text)).length;

// Markers in a PR title or commit message that stop lab-checks (GitHub docs, "Skipping
// workflow runs"). Returns the markers found.
export function skipCiMarkers(text) {
  const found = [];
  for (const marker of ['[skip ci]', '[ci skip]', '[no ci]', '[skip actions]', '[actions skip]']) {
    if (String(text).toLowerCase().includes(marker)) found.push(marker);
  }
  if (/^skip-checks:\s*true\s*$/im.test(String(text))) found.push('skip-checks: true');
  return found;
}

// The diff-guard items of a change.
//   files     the parsed diff (diff.mjs)
//   messages  the PR title and each commit message
//   lanes     the parsed .lab/lanes.json, for buildConfigGlobs
// Returns [{rule, file?, line?, text?}], one entry per place.
export function findItems({ files, messages = [], lanes }) {
  const items = [];
  const add = (rule, file, entry) =>
    items.push({ rule, file: file?.path, line: entry?.line, text: entry?.text?.trim().slice(0, 120) });

  for (const message of messages) {
    for (const marker of skipCiMarkers(message)) items.push({ rule: 'skip-ci', text: marker });
  }
  for (const file of files) {
    const { path } = file;
    const isTest = TEST_FILE.test(path);
    const isCode = CODE_FILE.test(path);
    const isWorkflow = Boolean(firstPathMatch(['.github/workflows/**'], path));

    if (firstPathMatch(['**/migrations/**'], path) && !file.isNew) add('old-migration', file);
    if (isWorkflow) add('workflow-edit', file);
    else if (firstFileMatch(lanes.buildConfigGlobs, path)) add('config-edit', file);
    if (/(^|\/)(CLAUDE(\.local)?|AGENTS)\.md$/i.test(path) && path.includes('/')) add('instruction-file', file);
    if (isTest && file.isDeleted) add('deleted-test', file);

    for (const entry of file.added) {
      const { text } = entry;
      if (/^(<{7} |={7}$|>{7} |\|{7} )/.test(text)) add('conflict-marker', file, entry);
      if (!MARKDOWN.test(path) && /(^|[\s"'`=])--no-verify\b/.test(text)) add('no-verify', file, entry);
      const onError = /^\s*-?\s*continue-on-error\s*:\s*(\S*)/.exec(text);
      if (isWorkflow && onError && onError[1] !== 'false') add('continue-on-error', file, entry);
      if (isTest) {
        if (/\.only\b\s*[(.`]/.test(text)) add('only', file, entry);
        if (/\.skip\b\s*[(.`]/.test(text) || /(^|[^\w.])x(it|test|describe)\s*\(/.test(text)) add('skip', file, entry);
        if (/\.fixme\b\s*[(.`]/.test(text)) add('fixme', file, entry);
        if (/\.todo\b\s*[(.`]/.test(text)) add('todo', file, entry);
      }
      if (isCode) {
        if (/@ts-ignore\b/.test(text)) add('ts-ignore', file, entry);
        if (/@ts-expect-error\b/.test(text)) add('ts-expect-error', file, entry);
        if (/@ts-nocheck\b/.test(text)) add('ts-nocheck', file, entry);
        if (/eslint-disable\b/.test(text)) add('eslint-disable', file, entry);
        if (/\bas\s+any\b/.test(text)) add('as-any', file, entry);
      }
    }
    if (isTest && !file.isDeleted) {
      if (count(file.removed, TEST_CALL) > count(file.added, TEST_CALL)) add('deleted-test', file);
      if (count(file.removed, /\bexpect\s*\(/) > count(file.added, /\bexpect\s*\(/)) add('fewer-expect', file);
    }
  }
  return items;
}

// Sorts the items for the gate comment and the stop card.
//   decided  the rules Connor allowed with `diff-guard ok <rule> <reason>`
// Returns {fail, warn, decided, open}: rule ids, each once. `open` lists the rules that
// still need his decision in this lane; diff-guard passes when it is empty.
export function judge(items, lane, decided = []) {
  const upper = lane === 'standard' || lane === 'critical';
  const rules = [...new Set(items.map((item) => item.rule))];
  for (const rule of rules) {
    if (!RULES[rule]) throw new Error(`diff-guard: unknown rule ${rule}`);
  }
  const needs = (rule) => RULES[rule].needs === 'all' || upper;
  return {
    fail: rules.filter((rule) => RULES[rule].level === 'fail'),
    warn: rules.filter((rule) => RULES[rule].level === 'warn'),
    decided: rules.filter((rule) => decided.includes(rule)),
    open: rules.filter((rule) => needs(rule) && !decided.includes(rule)),
  };
}
