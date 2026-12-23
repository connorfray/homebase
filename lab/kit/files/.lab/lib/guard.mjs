// The guard's decision, as a pure function (PROTOCOL.md section 12).
// decide(call, context, rules) returns {decision: 'allow'} or
// {decision: 'deny', rule, reason, reply?}, where `reply` is what Connor can type to lift
// the denial. The hook script supplies the context; this module reads no files and runs no
// commands, so kit-test can try every rule on every system.
//
//   call     {tool, input}: the tool name and its input as Claude Code hands them to a hook
//   context  {lane, mainBranch?, approvals?, changeOpen?, repoAt(spec), resolvePath(raw)}:
//            repoAt resolves the repository a git command names (the spec of gitPlace())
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
import { commandText, inputTexts, INTERPRETERS, scriptAt, scriptOf, SHELLS, startedLine, STARTERS } from './guard-launchers.mjs';
import { behindXargs, findRuns, packagedProgram, TAKES_LINES, unwrap } from './guard-runners.mjs';
import { readScript } from './guard-scripts.mjs';
import { checkProgram, mentionedPrograms } from './guard-tools.mjs';
import { linesBehind, readVariables, spelledOut } from './guard-variables.mjs';
import { canNameProgram, isProjectPath, startsCommand, WORDS_ONLY } from './guard-words.mjs';
import { changedDir, checkCode, checkDotNet, checkOutputs, checkScriptFiles, checkWrites } from './guard-writes.mjs';
import { beforeDashes, deny, denyUntil, hasShortFlag, isOption, own, programName, strictest } from './guard-util.mjs';
import { overCeiling } from './meter.mjs';
import { HERE_STRING, parseCommands, PLACEHOLDER, readCommand } from './shell.mjs';

const SHELL_DIALECTS = {
  Bash: ['bash'],
  PowerShell: ['powershell'],
  Monitor: ['bash', 'powershell'],
};
const KNOWN_RULES = new Set(['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'G13', 'G14', 'GC1', 'GC2', 'GC3', 'GC4', 'GC5']);
const ALLOW = Object.freeze({ decision: 'allow' });
const MOST_LINES = 50; // the most command lines that one inside the other are read

// Programs that run text as code. Git or gh inside that text is out of the guard's sight.
const LAUNCHERS = new Set([...Object.keys(SHELLS), ...INTERPRETERS, ...STARTERS, 'invoke-command', 'icm', 'xargs']);
const GUARDED = new Set(['git', 'gh', 'wrangler', 'cf', 'claude', 'npx', 'npm']);
const GIT_ENV = /(^|[^A-Za-z0-9_])GIT_(DIR|WORK_TREE|CONFIG(_[A-Z0-9_]+)?)(?![A-Za-z0-9_])/;
const GIT_ENV_ELSEWHERE = 'GIT_DIR, GIT_WORK_TREE and GIT_CONFIG_* may only be set in front of one git command';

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
  // Git only shows its help then, whatever comes after `--help`.
  if (subArgs[0] === '--help' || (subArgs.length === 1 && subArgs[0] === '-h')) return null;
  const options = beforeDashes(subArgs);
  let repo;
  const branchOf = () => {
    if (repo === undefined) {
      try {
        // Folders that `cd` commands earlier in the line moved to come before git's own -C.
        repo = context.repoAt({ ...git.spec, dirs: [...(context.dirs ?? []), ...git.spec.dirs], inGitBash: context.inGitBash }) ?? null;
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

// True when a program's name is a variable or a substitution. A folder may well be one:
// `$HOME/bin/git` is git.
const isUnnamed = (word) => /[$`]/.test(programName(word.replace(/\$\([^)]*\)|\$\{[^}]*\}/g, '$')));

// True when the unnamed program `word` may be one the guard has rules for: the words after
// it say push, merge or deploy, or what it stands for names such a program. A function's
// own arguments (`"$@"`) are read where the function is called.
function mayBeGuarded(word, rest, line) {
  if (ACTION_VERB.test(rest.join(' ')) || mentionedPrograms(word).length > 0) return true;
  const name = /^\$\{?(?:env:)?([\w@*]+)/i.exec(word)?.[1];
  // A substitution, or what a PowerShell pipe hands on.
  if (name === undefined || /^\$(_|psitem)$/i.test(word)) return mentionedPrograms(line).length > 0 || ACTION_VERB.test(line);
  if (!/^\w+$/.test(name)) return false;
  const values = line.matchAll(new RegExp(`(?:^|[\\s;&|(:$])${name}\\s*=([^\\n;&|]*)`, 'gi'));
  return [...values].some(([, value]) => mentionedPrograms(value).length > 0);
}

// Programs that set a variable for the commands after them.
const SETS_ENV = /^(export|declare|typeset|local|readonly|read|set|setx|set-item|si|new-item|ni|set-content|sc)$/;
const setsGitEnv = (program, args, env) => [...Object.keys(env), ...(SETS_ENV.test(program) ? args : [])].some((word) => GIT_ENV.test(word));

// A denial for a command inside another one, with the words that show where.
const within = (denial, how) => (denial && !denial.reason.includes(' (read as ') ? { ...denial, reason: `${denial.reason} (read as ${how})` } : denial);

// rawTokens are the words of one simple command. `scan` is false for the words behind a
// program the guard does not know, which the caller is already going through one by one.
function checkCommand(rawTokens, active, context, scan = true) {
  const { tokens, env, named, lines } = unwrap(rawTokens, context.dialect);
  for (const line of lines) {
    const denial = checkText(line, active, context);
    if (denial) return denial;
  }
  if (tokens.length === 0) return active.has('GC1') && setsGitEnv('', [], env) ? deny('GC1', GIT_ENV_ELSEWHERE) : null;
  // PowerShell runs the value of a variable or an expression only after a call operator, or
  // when the variable was filled in before the line ran, as in `iex "$x push"`.
  if (isUnnamed(tokens[0]) && (named || context.dialect !== 'powershell' || /^\$[{\w]/.test(tokens[0]))) {
    const spelled = (!context.isSpelledOut && spelledOut(tokens, context.variables ?? new Map(), context.dialect)) || [tokens];
    const known = spelled.filter(([program]) => !isUnnamed(program));
    const before = [...Object.entries(env).map(([name, value]) => `${name}=${value}`), ...(context.dialect === 'powershell' ? ['&'] : [])];
    const denial = strictest(known.map((words) => within(checkCommand([...before, ...words], active, { ...context, isSpelledOut: true }), `what ${tokens[0]} stands for: "${words.slice(0, 6).join(' ')}"`)));
    if (denial || known.length === spelled.length) return denial;
    const isGuarded = spelled.some(([program, ...rest]) => isUnnamed(program) && mayBeGuarded(tokens[0], rest, context.line ?? ''));
    if (active.has('GC3') && isGuarded) return deny('GC3', `the guard cannot tell which program "${tokens[0]}" runs: write the program's name out`);
  }
  let program = programName(tokens[0]);
  let args = tokens.slice(1);
  if (isDashedGit(program)) {
    args = [program.slice(4), ...args];
    program = 'git';
  }
  const git = program === 'git' ? readGit(args, env) : null;
  const writes = () => {
    const denied = checkWrites({ program, args, tokens, gitSpec: git?.spec }, active, context);
    const dir = changedDir(program, args);
    if (dir !== null) context.dirs.push(dir);
    return denied;
  };
  if (git) return checkGit(git, env, active, context) ?? writes();
  const denial = checkProgram(program, args, active);
  if (denial) return denial;

  if (active.has('GC1') && setsGitEnv(program, args, env)) return deny('GC1', GIT_ENV_ELSEWHERE);
  if (WORDS_ONLY.has(program)) return writes();
  if (program === 'find' || program === 'xargs') {
    const runs = program === 'find' ? findRuns(args) : [behindXargs(args)];
    const inner = runs.map((run) => within(checkCommand(run, active, context), `the command ${program} runs: "${run.slice(0, 4).join(' ')}"`)).find(Boolean);
    // xargs adds words the guard cannot see, so it may not run a guarded program at all.
    if (program === 'find' || WORDS_ONLY.has(programName(runs[0][0] ?? ''))) return inner ?? writes();
    return checkLauncher(program, args, active, context) ?? inner ?? writes();
  }
  if (LAUNCHERS.has(program)) {
    const hidden = checkLauncher(program, args, active, context);
    if (hidden) return hidden;
  }
  if (args.length > 0 && args[0] !== PLACEHOLDER && context.functions?.has(tokens[0])) {
    // A function of this line that runs its words: `run $c`, or a whole command as one word.
    for (const words of spelledOut(args, context.variables ?? new Map(), context.dialect) ?? [args]) {
      const inner = /\s/.test(words[0] ?? '') ? checkText(words[0], active, context) : checkCommand(words, active, { ...context, functions: undefined });
      if (inner) return within(inner, `what ${program} runs: "${words.join(' ').slice(0, 60)}"`);
    }
  }
  if (scan && !GUARDED.has(program)) {
    // A program the guard does not know may run the words after it, so the words from each
    // guarded program or launcher on are checked as a command too.
    for (let i = 1; i < tokens.length; i += 1) {
      const name = programName(tokens[i]);
      if (!GUARDED.has(name) && !LAUNCHERS.has(name) && !isDashedGit(name)) continue;
      const rest = tokens.slice(i + 1);
      if (!canNameProgram(tokens[i]) || !(name === 'git' ? GIT_BUILTINS.has(readGit(rest, {}).sub) : startsCommand(name, rest))) continue;
      const inner = checkCommand(tokens.slice(i), active, context, false);
      if (inner) return within(inner, `the command ${program} runs: "${tokens.slice(i, i + 4).join(' ')}"`);
    }
  }
  if (TAKES_LINES.has(program)) {
    for (const text of args) {
      // concurrently also takes the name of a script, as "npm:build".
      const line = text.replace(/^--?[\w-]+=/, '').replace(/^(?:npm|yarn|pnpm|bun|node|deno):(?=\S)/, 'npm run ');
      const inner = /\s/.test(line) ? checkText(line, active, context) : null;
      if (inner) return within(inner, `a command that ${program} is given: "${text.slice(0, 60)}"`);
    }
  }
  return writes();
}

// git-push is `git push`; git-cliff is a program of its own.
const isDashedGit = (program) => program.startsWith('git-') && GIT_BUILTINS.has(program.slice(4));

// A program that runs text as code: the text among its words, and what its input holds.
function checkLauncher(program, args, active, context) {
  if (INTERPRETERS.has(program)) return checkInterpreter(program, args, active, context);
  const shell = own(SHELLS, program);
  if (active.has('GC3') && /^(powershell|pwsh)$/.test(program) && args.some((arg) => /^[-/]e(c|n[a-z]*)?$/i.test(arg))) {
    return deny('GC3', 'an encoded command cannot be read');
  }
  const given = STARTERS.has(program) ? startedLine(args, context.line) : commandText(program, args);
  const variables = context.variables ?? new Map();
  for (const line of linesBehind(given, variables, context.dialect)) {
    const denial = checkHidden(shell ? line : args.filter((arg) => !isProjectPath(arg)).join(' '), program, active);
    if (denial) return denial;
    // Windows takes a line apart as cmd does: a backslash is part of a path.
    const inner = line && within(checkLine(line, shell ?? 'cmd', active, context), `the command ${program} runs: "${line.slice(0, 60)}"`);
    if (inner) return inner;
  }
  if (!shell || (scriptAt(program, args) >= 0 && !args.includes(HERE_STRING))) return null;
  const inputs = inputTexts(context.pipe).flatMap((text) => linesBehind(text, variables, context.dialect));
  return strictest(inputs.map((text) => within(checkLine(text, shell, active, context), `the input of ${program}`)));
}

// An interpreter: the code among its words, or on its input, or a package's own program.
function checkInterpreter(program, args, active, context) {
  const { code, file, argv } = scriptOf(program, args);
  const packaged = packagedProgram(file);
  if (packaged) return checkCommand([packaged, ...args.slice(scriptAt(program, args) + 1)], active, context);
  const texts = code !== undefined ? [code] : file === undefined || args.includes(HERE_STRING) ? inputTexts(context.pipe) : [];
  for (const text of texts) {
    const denial = checkScript(program, text, argv, active, context);
    if (denial) return denial;
  }
  return null;
}

function checkScript(program, text, argv, active, context) {
  let script = null;
  try {
    script = readScript(program, text, argv);
  } catch {
    // Brackets nested thousands deep: judged as a language the guard does not read.
  }
  if (script === null) return checkHidden(text, program, active) ?? checkCode(text, active, context);
  if (active.has('GC1') && script.starts.length > 0 && GIT_ENV.test(text)) return deny('GC1', GIT_ENV_ELSEWHERE);
  // What stands on this script's own input is not there for a command that it starts.
  const inside = { ...context, pipe: undefined, dirs: [...(context.dirs ?? []), ...script.dirs], dialect: 'bash', inGitBash: false };
  for (const start of script.starts) {
    const denial = checkStart(start, script.texts, program, active, inside);
    if (denial) return denial;
  }
  return checkScriptFiles(script, active, inside);
}

// A command that a script starts is judged as if the session had typed it. When its program,
// or git's own command, cannot be read, the script may not speak of a push, merge or deploy.
function checkStart({ line, words, cwd }, texts, program, active, outside) {
  const context = cwd === undefined ? outside : { ...outside, dirs: [...outside.dirs, cwd] };
  const shown = line ?? words?.join(' ') ?? '';
  const [name, ...args] = words ?? [];
  const verb = /^(git|git\.exe)$/.test(name) ? readGit(args, {}).sub : name === 'gh' ? args.find((arg) => !arg.startsWith('-')) : '';
  if ((line === undefined && name === undefined) || name?.includes('$') || verb?.includes('$')) {
    const all = texts.join('\n');
    return ACTION_VERB.test(all) ? checkHidden(all, program, active) : null;
  }
  const denial = line === undefined ? checkCommand(words, active, { ...context, line: shown }) : checkText(line, active, context);
  return within(denial, `a command this script starts: "${shown.slice(0, 60)}"`);
}

function checkHidden(text, program, active) {
  const hidden = mentionedPrograms(text).find((mention) => active.has(mention.rule));
  return hidden ? deny(hidden.rule, `${hidden.program} may not be run through ${program}: run it directly`) : null;
}

// A command line for the system's own shell, given to a program as text. On Windows that is
// cmd, for which a backslash is part of a path, so its paths are read that way too.
function checkText(text, active, context) {
  const denial = checkLine(text, 'bash', active, context);
  if (denial || !text.includes('\\')) return denial;
  return checkLine(text, 'cmd', new Set([...active].filter((rule) => /^G[789]$/.test(rule))), context);
}

// A variable that holds the words a function is given.
const OWN_WORDS = /^\$\{?(?:[@*]|\d)(?::\d+)?\}?$/;

// The functions that a line of bash defines and that run their own words, such as
// `run() { echo "$*"; "$@"; }` or one with `eval "$1"`. The commands of a body come before
// the one with the function's name, or after it when the brace is on the next line.
function runningFunctions(text, read, dialect) {
  const found = new Set();
  const heads = dialect === 'bash' ? [...text.matchAll(/\bfunction\s+([\w.:-]+)(\s*\(\s*\))?|(?<![\w.:-])([\w.:-]+)(\s*\(\s*\))/g)] : [];
  const parens = new Map(heads.map(([, one, after, two]) => [one ?? two, two !== undefined || after !== undefined ? 1 : 0]));
  if (parens.size === 0) return found;
  const runsWords = ({ words }) => {
    const [first = '', ...args] = unwrap(words, dialect).tokens;
    const program = programName(first);
    return OWN_WORDS.test(first) || (own(SHELLS, program) !== undefined && /\$\{?[@*\d]/.test(commandText(program, args)));
  };
  const definitions = read.flatMap(({ words }, i) => {
    const [name, ...rest] = words[0] === 'function' ? words.slice(1) : words;
    return parens.has(name) && rest[0] === PLACEHOLDER ? [{ name, i, isBefore: rest.filter((word) => word === PLACEHOLDER).length > parens.get(name) }] : [];
  });
  for (const [n, { name, i, isBefore }] of definitions.entries()) {
    const body = isBefore ? read.slice((definitions[n - 1]?.i ?? -1) + 1, i) : read.slice(i + 1, definitions[n + 1]?.i);
    if (body.some(runsWords)) found.add(name);
  }
  return found;
}

// Every command of a command line written in `dialect`.
function checkLine(text, dialect, active, context) {
  // Such as `A='eval "$A"'; eval "$A"`. The hook refuses what the guard cannot decide.
  const depth = (context.depth ?? 0) + 1;
  if (depth > MOST_LINES) throw new Error('the command lines in this command run one another without end');
  const parsed = parseCommands(text, dialect);
  const { commands, pipes, unbalanced } = parsed;
  if (unbalanced && active.has('GC4') && mentionedPrograms(text).length > 0) {
    return deny('GC4', 'this command has an unclosed quote or bracket, so the guard cannot read it');
  }
  const read = commands.map((command) => readCommand(command, dialect));
  // `dirs` collects the folders that `cd` commands in this line move to, and `variables` holds
  // what it gives to its variables. Git Bash reads the line of a Bash call itself. A line
  // inside it can be for another shell, such as cmd, to which /c/Users is no folder.
  const variables = readVariables(read, parsed, dialect, context.variables);
  const functions = new Set([...(context.functions ?? []), ...runningFunctions(text, read, dialect)]);
  const scoped = { ...context, dirs: [...(context.dirs ?? [])], dialect, line: text, variables, functions, isSpelledOut: false, depth, inGitBash: dialect === 'bash' && depth === 1 };
  for (const [i, { words, outputs, sets }] of read.entries()) {
    if (active.has('GC1') && sets.some((name) => GIT_ENV.test(name))) return deny('GC1', GIT_ENV_ELSEWHERE);
    const inPipe = read.filter((_, n) => pipes[n] === pipes[i]);
    const pipe = { documents: [...pipes[i].documents, ...inPipe.flatMap(({ inputs }) => inputs)], commands: inPipe };
    const denial = strictest([checkCommand(words, active, { ...scoped, pipe }), checkOutputs(outputs, active, scoped)]);
    if (denial) return denial;
  }
  if (dialect !== 'powershell') return null;
  if (active.has('GC1') && /\bSetEnvironmentVariable\b/i.test(text) && GIT_ENV.test(text)) return deny('GC1', GIT_ENV_ELSEWHERE);
  return checkDotNet(text, active, context);
}

function decideShell(call, active, context) {
  if (active.size === 0) return ALLOW;
  const command = call.input?.command;
  if (typeof command !== 'string') return deny('guard', `the ${call.tool} call has no command text`);
  for (const dialect of SHELL_DIALECTS[call.tool]) {
    const denial = checkLine(command, dialect, active, context);
    if (denial) return denial;
  }
  return ALLOW;
}

// The lab's own commands that say where things stand, start the next task Connor typed, or
// write the note a pause needs, each as a whole line of its own. In the note, nothing the
// shell would run: PowerShell reads curly quotes as quotes too.
const LOOKS = /^npm run (?:--silent )?lab -- (?:next|start|status|resume(?: \d+)?|doctor(?: --canaries)?)$/;
const NOTE = /^npm run (?:--silent )?lab -- note(?: --handoff)? (?:"(?:[^"“”„`$]|\$(?![({]))+(?<!\\)"|'[^'‘’‚‛]+')(?: --handoff)?$/;

// What a budget pause lets through: those commands, and the report of a reviewer that has
// done its reading. The report costs nothing more, and without it the seat would be paid
// for twice.
function worksInPause(call) {
  if (call.tool === 'SubagentHandback') return true;
  if (call.tool !== 'Bash' && call.tool !== 'PowerShell') return false;
  const command = typeof call.input?.command === 'string' ? call.input.command.trim() : '';
  return LOOKS.test(command) || NOTE.test(command);
}

export function decide(call, context, rules) {
  const active = activeRules(rules, call.tool, context.lane);
  // G13, the budget brake. Its rule names every guarded tool except Read, Grep and Glob,
  // so reads still work during a pause, as does what worksInPause names. An unknown budget
  // allows (it fails open).
  if (active.has('G13') && overCeiling(context.budget) && !worksInPause(call)) {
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
