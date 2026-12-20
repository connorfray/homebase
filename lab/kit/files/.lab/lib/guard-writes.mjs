// G7, G8 and G9 for shell commands (PROTOCOL.md section 12): redirects, programs that
// write, move or delete files, git commands that rewrite paths, link creation, inline
// code that names a protected path, and running a .lab/hooks/ script by hand.
//
// A shell can spell a write in more ways than a matcher can list (section 7 says so), so
// this errs toward denying: every plain argument of a writing program counts as a target,
// its source included.

import { classifyPath } from './guard-files.mjs';
import { deny, isOption } from './guard-util.mjs';

// Programs whose arguments are files they create, change, move or delete.
const WRITERS = new Set([
  // POSIX
  'cp', 'mv', 'rm', 'rmdir', 'mkdir', 'touch', 'tee', 'truncate', 'chmod', 'chown', 'install',
  'rsync', 'dd', 'patch', 'unlink', 'shred',
  // PowerShell cmdlets and their aliases, and cmd.exe commands
  'set-content', 'add-content', 'clear-content', 'out-file', 'tee-object', 'copy-item',
  'move-item', 'remove-item', 'rename-item', 'new-item', 'set-item', 'set-itemproperty',
  'export-csv', 'export-clixml', 'sc', 'ac', 'clc', 'copy', 'cpi', 'move', 'mi', 'del', 'erase',
  'rd', 'ri', 'ren', 'rni', 'ni', 'md', 'xcopy', 'robocopy',
]);
// Editors that write only with an in-place flag.
const IN_PLACE = { sed: /^(-[a-zA-Z]*i|--in-place)/, perl: /^-[a-zA-Z]*i/, awk: /^-i$/, gawk: /^-i$/, ruby: /^-[a-zA-Z]*i/ };
const LINKERS = new Set(['ln', 'mklink']);
const RUNTIMES = new Set(['node', 'bun', 'deno', 'bash', 'sh', 'zsh', 'powershell', 'pwsh', 'python', 'python3']);
const GIT_PATH_WRITERS = new Set(['checkout', 'restore', 'mv', 'rm']);

const SPECIAL = /[*?$%[`]/;
const PROTECTED_NAME =
  /(^|[\s'"`=(,:/\\])\.(lab|claude|github)(?=[/\\'"\s,)]|$)|\.mcp\.json|(^|[\s'"`=(,/\\])(CLAUDE(\.local)?|AGENTS)\.md/i;
const USER_CLAUDE = /(~|HOME\}?|USERPROFILE\}?)[/\\]+\.claude/i;
const LOCAL_SETTINGS = /settings\.local\.json/i;
const LAB_WORK = /\.lab[/\\]+work(?![\w-])/i;
const LAB_TMP_ONLY = /\.lab[/\\]+tmp(?![\w-])/i;

// Classifies text the guard cannot resolve to a path (a variable, a glob, inline code) by
// the protected names it mentions.
function classifyMention(text, shown, active, context) {
  if (active.has('G9') && (USER_CLAUDE.test(text) || LOCAL_SETTINGS.test(text))) {
    return deny('G9', `${shown} names local or user Claude settings, which a session may not change`);
  }
  if (!PROTECTED_NAME.test(text)) return null;
  if (LAB_WORK.test(text)) {
    return active.has('G8') ? deny('G8', `${shown} names lab state: only the lab scripts write it`) : null;
  }
  if (LAB_TMP_ONLY.test(text) && !PROTECTED_NAME.test(text.replace(LAB_TMP_ONLY, ''))) return null;
  if (active.has('G7') && !context.approvals?.gateChange) {
    return deny(
      'G7',
      `${shown} names a kit, workflow or Claude settings file. Show Connor the card that offers \`gate change\` and stop`,
    );
  }
  return null;
}

// Resolves a path as written, and again as it would read after the `cd` commands earlier
// in the same command line. The guard does not model which of those are still in effect
// (a subshell ends its own), so a path is checked both ways.
function resolutions(target, context) {
  const found = [context.resolvePath(target)];
  if (context.dirs?.length > 0) found.push(context.resolvePath(target, context.dirs));
  return found;
}

function classifyTarget(target, active, context) {
  if (target === undefined || target === '') return null;
  if (SPECIAL.test(target)) return classifyMention(target, target, active, context);
  let resolved;
  try {
    resolved = resolutions(target, context);
  } catch {
    return deny('guard', `cannot resolve the path ${target}`);
  }
  for (const one of resolved) {
    const denial = classifyPath(one, target, active, context);
    if (denial) return denial;
  }
  return null;
}

const CHANGES_DIR = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);

// The folder a `cd`-like command moves to, or null.
export function changedDir(program, args) {
  if (!CHANGES_DIR.has(program)) return null;
  const dir = plainArgs(args)[0];
  return dir === undefined || SPECIAL.test(dir) ? null : dir;
}

// The plain arguments of a command: not options, and the value of a PowerShell
// `-Name:value` or a dd `of=value` argument.
function plainArgs(args) {
  const out = [];
  for (const arg of args) {
    const colon = /^-[A-Za-z]+:(.+)$/.exec(arg);
    const dd = /^(?:of|if)=(.+)$/.exec(arg);
    if (colon) out.push(colon[1]);
    else if (dd) out.push(dd[1]);
    else if (!arg.startsWith('-')) out.push(arg);
  }
  return out;
}

const looksLikeCode = (arg) => /[\s;(){}'"=]/.test(arg);

// command: {program, args, tokens, launcher} for one simple command, where tokens are
// the words after any env prefix and `launcher` says the program runs text as code.
export function checkWrites(command, active, context) {
  if (!active.has('G7') && !active.has('G8') && !active.has('G9')) return null;
  const { program, args, tokens, launcher } = command;

  // Links: a link can make a protected file reachable under an innocent name.
  const itemType = args.findIndex((arg) => /^-(itemtype|type)$/i.test(arg));
  const newItemLink =
    (program === 'new-item' || program === 'ni') &&
    args.some((arg, i) => (i === itemType + 1 && itemType >= 0 ? /^(symboliclink|junction|hardlink)$/i.test(arg) : /^-(itemtype|type):(symboliclink|junction|hardlink)$/i.test(arg)));
  const copyLink = program === 'cp' && args.some((arg) => /^-[a-zA-Z]*[sl]/.test(arg) || isOption(arg, '--symbolic-link') || isOption(arg, '--link'));
  if (active.has('G7') && (LINKERS.has(program) || args.includes('mklink') || newItemLink || copyLink)) {
    return deny('G7', 'creating a link is not allowed: it can give a protected file another name');
  }

  const targets = [];
  tokens.forEach((token, i) => {
    if (token === '>' || token === '>>') targets.push(tokens[i + 1]);
  });
  if (WRITERS.has(program)) targets.push(...plainArgs(args));
  if (IN_PLACE[program] && args.some((arg) => IN_PLACE[program].test(arg))) targets.push(...plainArgs(args));
  if (program === 'git') {
    const sub = args.find((arg) => GIT_PATH_WRITERS.has(arg) || arg === 'apply');
    if (sub === 'apply' && active.has('G7') && !context.approvals?.gateChange) {
      return deny('G7', 'the guard cannot see which files a patch changes: `git apply` needs `gate change`');
    }
    if (sub !== undefined && sub !== 'apply') {
      const rest = args.slice(args.indexOf(sub) + 1);
      const dashes = rest.indexOf('--');
      targets.push(...plainArgs(dashes >= 0 ? rest.slice(dashes + 1) : rest));
    }
  }
  for (const target of targets) {
    const denial = classifyTarget(target, active, context);
    if (denial) return denial;
  }

  // A hook run by hand could record a reply or a review that never happened.
  if (active.has('G8')) {
    const candidates = RUNTIMES.has(program) ? [tokens[0], ...plainArgs(args)] : [tokens[0]];
    for (const candidate of candidates) {
      if (SPECIAL.test(candidate)) {
        if (/\.lab[/\\]+hooks[/\\]/i.test(candidate)) return deny('G8', 'lab hooks are run by Claude Code, never by hand');
        continue;
      }
      let resolved = [];
      try {
        resolved = resolutions(candidate, context);
      } catch {
        // not a path
      }
      if (resolved.some((one) => one.repo?.toLowerCase().startsWith('.lab/hooks/'))) {
        return deny('G8', 'lab hooks are run by Claude Code, never by hand');
      }
    }
  }

  // Inline code: the guard cannot read it, so naming a protected path is enough.
  if (launcher) {
    for (const text of args.filter(looksLikeCode)) {
      const denial = checkCode(text, active, context);
      if (denial) return denial;
    }
  }
  return null;
}

function checkCode(text, active, context) {
  if (active.has('G8') && /\.lab[/\\]+hooks[/\\]/i.test(text)) {
    return deny('G8', 'lab hooks are run by Claude Code, never by hand');
  }
  return classifyMention(text, 'this inline code', active, context);
}

// A PowerShell command line that calls .NET directly, such as
// [IO.File]::WriteAllText('.lab/rules.json', ...), is checked as a whole.
export function checkDotNet(commandText, active, context) {
  if (!active.has('G7') && !active.has('G8') && !active.has('G9')) return null;
  return /\]::/.test(commandText) ? checkCode(commandText, active, context) : null;
}
