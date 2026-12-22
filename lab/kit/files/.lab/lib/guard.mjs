// The guard's decision, as a pure function (PROTOCOL.md section 12).
// decide(call, context, rules) returns {decision: 'allow'} or
// {decision: 'deny', rule, reason, reply?}, where `reply` is what Connor can type to lift
// the denial. The hook script supplies the context; this module reads no files and runs no
// commands, so kit-test can try every rule on every system.
//
//   call     {tool, input}: the tool name and its input as Claude Code hands them to a hook
//   context  {lane, mainBranch?, approvals?, changeOpen?, repoAt(spec), resolvePath(raw)}:
//            repoAt resolves the repository a git command names ({dirs, gitDir, workTree})
//            and returns {branch} or null; resolvePath is the resolver of paths.mjs;
//            approvals holds Connor's recorded replies for this PR, such as
//            {gateChange: true}; changeOpen is false when no lab change is in progress
//   rules    the parsed .lab/rules.json
//
// A rule that is not in rules.json is not applied. That is how kit-test shows that each
// bite test fails once its rule is removed. A rule id this code does not know throws.

import {
  AGENT_TOOL,
  decideAgent,
  decideHandback,
  decideOutside,
  decideRead,
  isMcpTool,
  READ_TOOLS,
  WEB_TOOLS,
} from './guard-agents.mjs';
import { decideFileTool, FILE_TOOLS } from './guard-files.mjs';
import { checkProgram, mentionedPrograms } from './guard-tools.mjs';
import { changedDir, checkDotNet, checkWrites } from './guard-writes.mjs';
import { beforeDashes, deny, denyUntil, hasShortFlag, isOption, programName } from './guard-util.mjs';
import { overCeiling } from './meter.mjs';
import { parseCommands, tokenize } from './shell.mjs';

const SHELL_DIALECTS = {
  Bash: ['bash'],
  PowerShell: ['powershell'],
  Monitor: ['bash', 'powershell'],
};
const KNOWN_RULES = new Set(['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'G13', 'G14', 'GC1', 'GC2', 'GC3', 'GC4', 'GC5']);
const ALLOW = Object.freeze({ decision: 'allow' });

// Words that may stand before a command without changing which program runs.
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'time']);
const WRAPPERS = new Set(['command', 'builtin', 'exec', 'env', 'nohup', 'sudo', 'winpty', 'nice', 'stdbuf']);
// Programs that run text as code. Git or gh inside that text is out of the guard's sight.
const LAUNCHERS = new Set([
  'bash', 'sh', 'zsh', 'dash', 'ksh', 'cmd', 'powershell', 'pwsh', 'wsl', 'node', 'deno', 'bun',
  'python', 'python3', 'py', 'perl', 'ruby', 'eval', 'iex', 'invoke-expression',
  'start-process', 'saps', 'start', 'invoke-command', 'icm', 'xargs',
]);
const GUARDED = new Set(['git', 'gh', 'wrangler', 'cf', 'claude', 'npx', 'npm']);
const GIT_ENV = /(^|[^A-Za-z0-9_])GIT_(DIR|WORK_TREE|CONFIG(_[A-Z0-9_]+)?)(?![A-Za-z0-9_])/;

const GIT_FLAGS = new Set([
  '-p', '--paginate', '-P', '--no-pager', '--bare', '--no-replace-objects', '--no-lazy-fetch',
  '--no-optional-locks', '--no-advice', '--literal-pathspecs', '--glob-pathspecs',
  '--noglob-pathspecs', '--icase-pathspecs', '-h', '--help', '-v', '--version',
  '--html-path', '--man-path', '--info-path',
]);
const GIT_VALUE_OPTIONS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env',
  '--super-prefix', '--attr-source', '--list-cmds',
]);
const GIT_BUILTINS = new Set([
  'add', 'am', 'annotate', 'apply', 'archive', 'bisect', 'blame', 'branch', 'bundle',
  'cat-file', 'check-attr', 'check-ignore', 'check-ref-format', 'checkout', 'cherry',
  'cherry-pick', 'clean', 'clone', 'commit', 'commit-tree', 'config', 'count-objects',
  'describe', 'diff', 'diff-files', 'diff-index', 'diff-tree', 'fetch', 'for-each-ref',
  'format-patch', 'fsck', 'gc', 'grep', 'hash-object', 'help', 'init', 'log', 'ls-files',
  'ls-remote', 'ls-tree', 'maintenance', 'merge', 'merge-base', 'merge-file', 'merge-tree',
  'mv', 'name-rev', 'notes', 'pull', 'push', 'range-diff', 'read-tree', 'rebase', 'reflog',
  'remote', 'repack', 'replace', 'rerere', 'reset', 'restore', 'rev-list', 'rev-parse',
  'revert', 'rm', 'shortlog', 'show', 'show-branch', 'show-ref', 'sparse-checkout', 'stash',
  'status', 'submodule', 'switch', 'symbolic-ref', 'tag', 'update-index', 'update-ref', 'var',
  'verify-commit', 'verify-tag', 'version', 'whatchanged', 'worktree', 'write-tree',
]);
// Settings that change where a push goes or what git reads, and settings whose value is
// a program git runs: one of those would run out of the guard's sight.
const PROTECTED_KEY = new RegExp(
  [
    '^((alias|remote|push|branch|url|include|includeif|credential)(\\..*)?',
    'core\\.(hookspath|fsmonitor|sshcommand|pager|editor|askpass|gitproxy|alternaterefscommand)',
    'diff\\.external|diff\\..+\\.(command|textconv)|merge\\..+\\.driver|filter\\..+\\.(clean|smudge|process)',
    'pager\\..+|sequence\\.editor|gpg\\.(.+\\.)?program|(difftool|mergetool)\\..+\\.cmd',
    'interactive\\.difffilter|init\\.templatedir|uploadpack\\.packobjectshook)$',
  ].join('|'),
  'i',
);
const PROTECTED_SECTION =
  /^(alias|remote|push|branch|url|include|includeif|credential|core|diff|merge|filter|pager|sequence|gpg|difftool|mergetool|interactive|init|uploadpack)(\..*)?$/i;
// A word that stands for a program the guard cannot name: a variable or a substitution.
const UNNAMED_PROGRAM = /[$`]/;
const ACTION_VERB = /(^|[^\w-])(push|merge|deploy)(?![\w-])/i;

// The ids of the rules that apply to this tool in this lane.
export function activeRules(rules, tool, lane) {
  const active = new Set();
  for (const rule of rules.rules) {
    if (!KNOWN_RULES.has(rule.id)) throw new Error(`guard: unknown rule ${rule.id}`);
    const inLane = rule.lanes === 'all' || rule.lanes.includes(lane);
    // A tools entry that ends in "*" names every tool with that prefix, such as "mcp__*".
    const forTool = rule.tools.some((entry) =>
      entry.endsWith('*') ? tool.startsWith(entry.slice(0, -1)) : entry === tool,
    );
    if (inLane && forTool) active.add(rule.id);
  }
  return active;
}

// Drops keywords, env assignments and wrappers from the front of a command.
// Returns the remaining tokens and the env assignments that stood before them.
function stripPrefix(input) {
  const tokens = [...input];
  const env = {};
  for (;;) {
    const t = tokens[0];
    if (t === undefined) break;
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(t);
    if (KEYWORDS.has(t)) {
      tokens.shift();
    } else if (assignment) {
      env[assignment[1]] = assignment[2];
      tokens.shift();
    } else if (WRAPPERS.has(programName(t))) {
      tokens.shift();
      // A wrapper's own options may take values, so jump to the guarded program if one
      // is named anywhere after it.
      const at = tokens.findIndex((token) => GUARDED.has(programName(token)));
      if (at > 0) {
        for (const skipped of tokens.splice(0, at)) {
          const a = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(skipped);
          if (a) env[a[1]] = a[2];
        }
      } else {
        while (tokens[0]?.startsWith('-')) tokens.shift();
      }
    } else {
      break;
    }
  }
  return { tokens, env };
}

// Reads git's own options up to the subcommand.
function readGit(args, env) {
  const spec = { dirs: [], gitDir: env.GIT_DIR, workTree: env.GIT_WORK_TREE };
  const configKeys = [];
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    const arg = args[i];
    const eq = arg.indexOf('=');
    const name = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    if (GIT_FLAGS.has(name)) {
      i += 1;
      continue;
    }
    if (!GIT_VALUE_OPTIONS.has(name)) return { unreadable: arg };
    const inline = name !== arg;
    const value = inline ? arg.slice(eq + 1) : args[i + 1];
    if (value === undefined) return { unreadable: arg };
    if (name === '-C') spec.dirs.push(value);
    if (name === '--git-dir') spec.gitDir = value;
    if (name === '--work-tree') spec.workTree = value;
    if (name === '-c' || name === '--config-env') configKeys.push(value.split('=')[0]);
    i += inline ? 1 : 2;
  }
  return { spec, configKeys, sub: args[i], subArgs: args.slice(i + 1) };
}

// G1: the push must name a remote and exactly one refspec whose target is a lab/ or
// claude/ branch. Returns the reason it does not, or null.
function pushProblem(subArgs, branchOf) {
  const positionals = [];
  let optionsEnded = false;
  for (let i = 0; i < subArgs.length; i += 1) {
    const arg = subArgs[i];
    if (optionsEnded || !arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
    } else if (arg === '--') {
      optionsEnded = true;
    } else if (arg.startsWith('--')) {
      for (const wide of ['--all', '--mirror', '--tags', '--branches', '--prune']) {
        if (isOption(arg, wide)) return `${wide} pushes more than one ref`;
      }
      for (const odd of ['--repo', '--receive-pack', '--exec']) {
        if (isOption(arg, odd)) return `${odd} is not allowed`;
      }
      if (isOption(arg, '--push-option') && !arg.includes('=')) i += 1;
    } else if (arg.slice(1).includes('o')) {
      if (arg.endsWith('o')) i += 1; // -o <push option>
    }
  }
  if (positionals.length !== 2) return 'a push must name the remote and exactly one refspec';
  const [remote, rawSpec] = positionals;
  if (!/^[A-Za-z0-9][\w.-]*$/.test(remote)) return `"${remote}" is not a named remote`;
  const parts = rawSpec.replace(/^\+/, '').split(':');
  if (parts.length > 2) return `cannot read the refspec ${rawSpec}`;
  let target = parts.length === 2 ? parts[1] : parts[0];
  if (parts.length === 1 && (target === 'HEAD' || target === '@')) target = branchOf() ?? '';
  target = target.replace(/^refs\/heads\//, '');
  if (!/^(lab|claude)\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(target) || target.includes('..')) {
    return `the push target "${target}" is not a lab/ or claude/ branch`;
  }
  return null;
}

// GC1: the protected key a `git config` call writes, or null for a read.
function configWrite(subArgs) {
  const VALUE_FLAGS = ['-f', '--file', '--blob', '--type', '--default', '--comment', '--value', '--url'];
  const READS = ['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--get-color', '--get-colorbool', '-l', '--list'];
  const flags = [];
  const positionals = [];
  for (let i = 0; i < subArgs.length; i += 1) {
    const arg = subArgs[i];
    if (!arg.startsWith('-')) positionals.push(arg);
    else {
      flags.push(arg.split('=')[0]);
      if (VALUE_FLAGS.includes(arg)) i += 1;
    }
  }
  if (flags.includes('-e') || flags.includes('--edit') || positionals[0] === 'edit') return 'the editor';
  const sectionOp =
    flags.includes('--rename-section') ||
    flags.includes('--remove-section') ||
    ['rename-section', 'remove-section'].includes(positionals[0]);
  if (sectionOp) return positionals.find((p) => PROTECTED_SECTION.test(p)) ?? null;
  if (['get', 'list'].includes(positionals[0])) return null;
  if (flags.some((flag) => READS.includes(flag))) return null;
  const verb = ['set', 'unset'].includes(positionals[0]);
  const writes = verb || positionals.length >= 2 || flags.some((f) => /^--(add|unset|unset-all|replace-all)$/.test(f));
  if (!writes) return null;
  const key = positionals[verb ? 1 : 0];
  return key !== undefined && PROTECTED_KEY.test(key) ? key : null;
}

// git: what readGit() returned for the command.
function checkGit(git, env, active, context) {
  if (active.has('GC1') && Object.keys(env).some((name) => name.startsWith('GIT_CONFIG'))) {
    return deny('GC1', 'GIT_CONFIG_* variables can set git options the guard cannot see');
  }
  if (git.unreadable !== undefined) {
    return active.has('GC2') ? deny('GC2', `cannot read the git option ${git.unreadable}`) : null;
  }
  const protectedKey = git.configKeys.find((key) => PROTECTED_KEY.test(key));
  if (active.has('GC1') && protectedKey) {
    return deny('GC1', `git option ${protectedKey} may not be set on the command line`);
  }
  const { sub, subArgs } = git;
  if (sub === undefined) return null;
  if (!GIT_BUILTINS.has(sub)) {
    return active.has('GC2') ? deny('GC2', `"git ${sub}" is not a built-in git command`) : null;
  }
  const options = beforeDashes(subArgs);
  let repo;
  const branchOf = () => {
    if (repo === undefined) {
      try {
        // Folders that `cd` commands earlier in the line moved to come before git's own -C.
        repo = context.repoAt({ ...git.spec, dirs: [...(context.dirs ?? []), ...git.spec.dirs] }) ?? null;
      } catch {
        repo = null;
      }
    }
    return repo?.branch ?? null;
  };
  const knownRepo = () => (branchOf(), repo !== null);

  if (active.has('G2') && options.some((arg) => isOption(arg, '--no-verify'))) {
    return deny('G2', '--no-verify skips checks');
  }
  if (sub === 'push') {
    if (active.has('G2')) {
      const forced =
        options.some((arg) => ['--force', '--force-with-lease', '--force-if-includes'].some((f) => isOption(arg, f))) ||
        hasShortFlag(options, 'f', ['o']);
      if (forced) return deny('G2', 'force pushes are not allowed');
      if (subArgs.some((arg) => arg.startsWith('+'))) return deny('G2', 'a + refspec is a force push');
    }
    if (active.has('G1')) {
      const problem = pushProblem(subArgs, branchOf);
      if (problem) return deny('G1', `${problem}. Push with: git push origin <lab/ or claude/ branch>`);
    }
  }
  if (sub === 'commit' && active.has('G2') && hasShortFlag(options, 'n', ['m', 'F', 'C', 'c', 't'], ['u', 'S'])) {
    return deny('G2', 'commit -n skips checks');
  }
  const commits =
    ['commit', 'cherry-pick', 'revert', 'am'].includes(sub) ||
    (sub === 'merge' && !options.some((arg) => isOption(arg, '--ff-only')));
  if (commits && active.has('G3')) {
    const main = context.mainBranch ?? 'main';
    if (!knownRepo()) return deny('G3', 'cannot tell which branch this commits to');
    if (branchOf() === main) return deny('G3', `no commits on ${main}: work on a lab/ branch`);
  }
  if (sub === 'config' && active.has('GC1')) {
    const key = configWrite(subArgs);
    if (key) return deny('GC1', `git config may not change ${key}`);
  }
  if (sub === 'remote' && active.has('GC1')) {
    const verb = subArgs.find((arg) => !arg.startsWith('-'));
    if (['add', 'rename', 'remove', 'rm', 'set-url', 'set-branches'].includes(verb)) {
      return deny('GC1', `git remote ${verb} changes where pushes go`);
    }
  }
  return null;
}

// rawTokens are the words of one simple command. `scan` is false for the words after a
// command runner, which the caller is already going through one by one.
function checkCommand(rawTokens, active, context, scan = true) {
  const { tokens, env } = stripPrefix(rawTokens);
  // PowerShell runs the value of a variable or an expression only after a call operator.
  const called = context.dialect === 'powershell' && (tokens[0] === '&' || tokens[0] === '.');
  if (called) tokens.shift();
  if (tokens.length === 0) return null;
  if (active.has('GC3') && UNNAMED_PROGRAM.test(tokens[0]) && (called || context.dialect !== 'powershell')) {
    const line = context.line ?? '';
    if (mentionedPrograms(line).length > 0 || ACTION_VERB.test(line)) {
      return deny('GC3', `the guard cannot tell which program "${tokens[0]}" runs: write the program's name out`);
    }
  }
  let program = programName(tokens[0]);
  let args = tokens.slice(1);
  if (/^git-[a-z][a-z-]*$/.test(program)) {
    args = [program.slice(4), ...args]; // dashed form: git-push is `git push`
    program = 'git';
  }
  const git = program === 'git' ? readGit(args, env) : null;
  const writes = () => {
    const denied = checkWrites({ program, args, tokens, launcher: LAUNCHERS.has(program), gitSpec: git?.spec }, active, context);
    const dir = changedDir(program, args);
    if (dir !== null) context.dirs.push(dir);
    return denied;
  };
  if (git) return checkGit(git, env, active, context) ?? writes();
  const denial = checkProgram(program, args, active);
  if (denial) return denial;

  if (active.has('GC1') && rawTokens.some((token) => GIT_ENV.test(token))) {
    return deny('GC1', 'GIT_DIR, GIT_WORK_TREE and GIT_CONFIG_* may only be set in front of one git command');
  }
  if (active.has('GC3') && LAUNCHERS.has(program)) {
    const isPowerShell = program === 'powershell' || program === 'pwsh';
    if (isPowerShell && args.some((arg) => /^[-/]e(c|n[a-z]*)?$/i.test(arg))) {
      return deny('GC3', 'an encoded command cannot be read');
    }
    const hidden = mentionedPrograms(args.join(' ')).find((mention) => active.has(mention.rule));
    if (hidden) {
      return deny(hidden.rule, `${hidden.program} may not be run through ${program}: run it directly`);
    }
  }
  // A command runner such as timeout, setsid or find -exec runs the words after it, so
  // the words from each guarded program or launcher on are checked as a command too.
  if (scan && !GUARDED.has(program)) {
    for (let i = 1; i < tokens.length; i += 1) {
      const name = programName(tokens[i]);
      if (!GUARDED.has(name) && !LAUNCHERS.has(name) && !/^git-[a-z][a-z-]*$/.test(name)) continue;
      const inner = checkCommand(tokens.slice(i), active, context, false);
      if (inner) return { ...inner, reason: `${inner.reason} (read as the command ${program} runs: "${tokens.slice(i, i + 4).join(' ')}")` };
    }
  }
  return writes();
}

function decideShell(call, active, context) {
  if (active.size === 0) return ALLOW;
  const command = call.input?.command;
  if (typeof command !== 'string') return deny('guard', `the ${call.tool} call has no command text`);
  for (const dialect of SHELL_DIALECTS[call.tool]) {
    const { commands, unbalanced } = parseCommands(command, dialect);
    if (unbalanced && active.has('GC4') && mentionedPrograms(command).length > 0) {
      return deny('GC4', 'this command has an unclosed quote or bracket, so the guard cannot read it');
    }
    // `dirs` collects the folders that `cd` commands in this line move to.
    const scoped = { ...context, dirs: [], dialect, line: command };
    for (const simple of commands) {
      const denial = checkCommand(tokenize(simple, dialect), active, scoped);
      if (denial) return denial;
    }
    if (dialect === 'powershell') {
      const denial = checkDotNet(command, active, context);
      if (denial) return denial;
    }
  }
  return ALLOW;
}

export function decide(call, context, rules) {
  const active = activeRules(rules, call.tool, context.lane);
  // G13, the budget brake. Its rule names every guarded tool except Read, Grep and Glob,
  // so reads still work during a pause, and an unknown budget allows (it fails open).
  if (active.has('G13') && overCeiling(context.budget)) {
    return denyUntil('G13', 'Budget pause: summarize the state for Connor.', 'budget +<N>');
  }
  if (SHELL_DIALECTS[call.tool]) return decideShell(call, active, context);
  if (FILE_TOOLS[call.tool]) return decideFileTool(call, active, context) ?? ALLOW;
  if (call.tool === AGENT_TOOL) return decideAgent(call, active, context) ?? ALLOW;
  if (call.tool === 'SubagentHandback') return decideHandback(call, active, context) ?? ALLOW;
  if (WEB_TOOLS.has(call.tool) || isMcpTool(call.tool)) {
    return decideOutside(call, active, context, rules) ?? ALLOW;
  }
  if (READ_TOOLS.has(call.tool)) return decideRead(call, active, context) ?? ALLOW;
  return ALLOW;
}
