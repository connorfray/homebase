// Commands inside commands (PROTOCOL.md section 12). `timeout 60 git push`, `npx cross-env
// A=1 git push` and `npx concurrently "git push"` push as `git push` does, so the guard
// judges the command that runs in the end. This module tells which words that command is.
//
// The options were read from each tool's own help and, for npx and npm exec, from npm
// 10.9.9. Behind a runner that is not listed here, the guard still finds the programs it
// has rules for (checkCommand in guard.mjs), but not the programs that write files.

import { programName } from './guard-util.mjs';
import { PLACEHOLDER } from './shell.mjs';

// Words that may stand before a command without changing which program runs.
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!']);
const SETS_VARIABLE = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=([\s\S]*)$/;
// The pattern of a `case` branch, as in `case $x in a) git push`.
const BRANCH = /^[^(]*\)$/;

// Programs that run the words after their own as a command.
//   values  their options that take the next word
//   lines   their options whose value is a command line
//   words   how many words of their own come before the command
const DOTENV = { values: ['-e', '-v', '-p'] };
const RUNNERS = {
  command: {},
  builtin: {},
  nohup: {},
  setsid: {},
  winpty: {},
  shx: {},
  'cross-env': {},
  'cross-env-shell': {},
  'env-cmd': { values: ['-f', '--file', '-e', '--environments'] },
  dotenv: DOTENV,
  'dotenv-cli': DOTENV,
  dotenvx: { values: ['-f', '--env-file', '-e', '--env'], words: 1 },
  exec: { values: ['-a'] },
  env: { values: ['-u', '--unset', '-C', '--chdir'], lines: ['-S', '--split-string'] },
  time: { values: ['-f', '--format', '-o', '--output'] },
  nice: { values: ['-n', '--adjustment'] },
  ionice: { values: ['-c', '--class', '-n', '--classdata'] },
  stdbuf: { values: ['-i', '--input', '-o', '--output', '-e', '--error'] },
  timeout: { values: ['-k', '--kill-after', '-s', '--signal'], words: 1 },
  flock: { values: ['-w', '--timeout', '-E', '--conflict-exit-code'], lines: ['-c', '--command'], words: 1 },
  sudo: {
    values: [
      '-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '--close-from', '-D', '--chdir',
      '-R', '--chroot', '-r', '--role', '-t', '--type', '-T', '--command-timeout', '-U', '--other-user',
    ],
  },
};
const XARGS = {
  values: ['-a', '--arg-file', '-d', '--delimiter', '-E', '-I', '-L', '--max-lines', '-n', '--max-args', '-P', '--max-procs', '-s', '--max-chars', '--process-slot-var'],
};

// npx and its like take options up to the first other word, which names a package.
const NPM_OPTIONS = {
  values: ['-p', '--package', '-w', '--workspace', '-C', '--prefix', '--cache', '--userconfig', '--registry', '--loglevel', '--script-shell', '--shell', '--node-options'],
  lines: ['-c', '--call'],
};
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'bunx']);
// Programs that are given whole command lines, each as one word.
export const TAKES_LINES = new Set([
  'concurrently', 'conc', 'start-server-and-test', 'server-test', 'start-test', 'nodemon', 'chokidar', 'onchange', 'hyperfine', 'watch',
  'parallel', 'script', 'su', 'trap',
]);
// The verbs with which a package manager runs a command, and the words before it.
const MANAGER_VERBS = { npm: { exec: 0, x: 0, explore: 1 }, pnpm: { exec: 0, dlx: 0 }, yarn: { exec: 0, dlx: 0 }, bun: { x: 0 } };
const MANAGER_OPTIONS = { values: ['--prefix', '-C', '--dir', '--filter', '--cwd'] };

// A package's name as a program, without its version: wrangler@4 is wrangler.
function packageName(token) {
  const lower = token.toLowerCase();
  if (/^@anthropic-ai\/claude-code(@.*)?$/.test(lower)) return 'claude';
  return programName(lower.replace(/(?<=.)@[^/]*$/, ''));
}

// The program that a script in node_modules is: node_modules/wrangler/bin/wrangler.js is
// wrangler. Null for any other script.
export function packagedProgram(file = '') {
  const found = /^.*node_modules[\\/](?:\.bin[\\/])?(@[^\\/]+[\\/][^\\/]+|[^\\/]+)/.exec(file);
  return found && packageName(found[1]);
}

// Reads a runner's own words off the front of `args`. Returns the words after them and the
// command lines among them. An option not listed counts as one without a value: its value
// is then taken for the command, behind which the guard still looks.
function afterOwnWords(args, { values = [], lines: lineOptions = [], words = 0 }) {
  const lines = [];
  let left = words;
  let i = 0;
  for (; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) {
      if (left === 0) break;
      left -= 1;
      continue;
    }
    const [name, inline] = arg.startsWith('--') && arg.includes('=') ? arg.split(/=(.*)/s) : [arg];
    const attached = lineOptions.find((option) => /^-\w$/.test(option) && arg.startsWith(option) && arg !== option);
    if (attached) lines.push(arg.slice(2));
    else if (lineOptions.includes(name)) lines.push(inline ?? args[(i += 1)] ?? '');
    else if (values.includes(name) && inline === undefined) i += 1;
  }
  return { rest: args.slice(i), lines };
}

// The words of `npm exec` and its like: the package to run and its arguments, or null.
function managerRun(program, args) {
  const verbs = MANAGER_VERBS[program];
  if (program !== 'npm') {
    const [verb, ...own] = afterOwnWords(args, MANAGER_OPTIONS).rest;
    return Object.hasOwn(verbs, verb ?? '') ? afterOwnWords(own, { words: verbs[verb] }) : null;
  }
  // npm keeps every option before a bare `--` for itself, wherever it stands: `npm exec
  // wrangler deploy --dry-run` deploys.
  const dashes = args.indexOf('--');
  const lines = [];
  const plain = [];
  let left = dashes < 0 ? args : args.slice(0, dashes);
  while (left.length > 0) {
    const next = afterOwnWords(left, NPM_OPTIONS);
    lines.push(...next.lines);
    plain.push(...next.rest.slice(0, 1));
    left = next.rest.slice(1);
  }
  const [verb, ...words] = plain;
  if (!Object.hasOwn(verbs, verb ?? '')) return null;
  return { rest: [...words, ...(dashes < 0 ? [] : args.slice(dashes + 1))].slice(verbs[verb]), lines };
}

function throughRunner(program, args) {
  if (program === 'command' && /^-p?[vV]$/.test(args[0] ?? '')) return null; // it only looks a program up
  if (Object.hasOwn(RUNNERS, program)) return afterOwnWords(args, RUNNERS[program]);
  const run = PACKAGE_RUNNERS.has(program) ? afterOwnWords(args, NPM_OPTIONS) : Object.hasOwn(MANAGER_VERBS, program) ? managerRun(program, args) : null;
  if (run === null || run.rest.length === 0) return run;
  const [name, ...rest] = run.rest;
  return { ...run, rest: [/\s/.test(name) ? name : packageName(name), ...rest] };
}

// The command that `input`, the words of one simple command, runs in the end:
//   tokens  its words
//   env     the variables set in front of it
//   named   true when the first word can only be a program: behind a runner, or behind
//           PowerShell's call operator (`&` or `.`)
//   lines   command lines given as one word on the way, as in `npx -c "git push"` and
//           `yarn exec "git push"`
export function unwrap(input, dialect) {
  let tokens = [...input];
  const env = {};
  const lines = [];
  let named = false;
  let afterEnv = false;
  while (tokens.length > 0) {
    const [first, ...rest] = tokens;
    const program = programName(first);
    const assignment = SETS_VARIABLE.exec(first);
    const branch = first === 'case' ? tokens.findIndex((word) => BRANCH.test(word)) : BRANCH.test(first) ? 0 : -1;
    const run = throughRunner(program, rest);
    if (assignment) {
      env[assignment[1]] = assignment[2];
      tokens = rest;
    } else if (named && /\s/.test(first) && !/^([a-z]:)?[\\/]/i.test(first)) {
      // One word with a space in it is a command line, unless it is a full path, such as
      // "C:\\Program Files\\Git\\cmd\\git.exe".
      lines.push(tokens.join(' '));
      tokens = [];
    } else if (afterEnv && first === PLACEHOLDER && rest.length > 0 && !/^(push|merge|deploy)$/.test(rest[0])) {
      tokens = rest; // `env $(cat .env) npm test`: more variables
    } else if (branch >= 0) {
      tokens = tokens.slice(branch + 1);
    } else if (KEYWORDS.has(first)) {
      tokens = rest;
    } else if (dialect === 'powershell' && !named && (first === '&' || first === '.')) {
      named = true;
      tokens = rest;
    } else if (run) {
      named = true;
      afterEnv = program === 'env';
      lines.push(...run.lines);
      tokens = run.rest;
    } else {
      break;
    }
  }
  return { tokens, env, named, lines };
}

// The command xargs runs. It gets more words from xargs' input, which the guard cannot see.
export const behindXargs = (args) => afterOwnWords(args, XARGS).rest;

// The commands a `find` runs: those of -exec and its kind, with a file in a folder it
// starts from for `{}`, and `rm` of those folders for -delete.
export function findRuns(args) {
  let from = 0;
  while (/^-([HLP]|O\d*)$/.test(args[from] ?? '')) from += 1;
  const end = args.findIndex((arg, i) => i >= from && /^[-(!]/.test(arg));
  const expression = end < 0 ? [] : args.slice(end);
  const folders = args.slice(from, end < 0 ? args.length : end);
  if (folders.length === 0) folders.push('.');
  const runs = [];
  expression.forEach((arg, i) => {
    if (arg === '-delete') runs.push(['rm', ...folders]);
    if (!/^-(exec|execdir|ok|okdir)$/.test(arg)) return;
    const words = expression.slice(i + 1);
    const stop = words.findIndex((word, n) => word === ';' || (word === '+' && words[n - 1] === '{}'));
    for (const folder of folders) runs.push((stop < 0 ? words : words.slice(0, stop)).map((word) => word.replaceAll('{}', `${folder}/x`)));
  });
  return runs;
}

// Programs whose words are never a command: they search, print, list, change files, fetch,
// test or lint. A `git` or a `claude` among those words is only a word.
export const WORDS_ONLY = new Set([
  // text and files
  'grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'awk', 'gawk', 'jq', 'yq', 'cat', 'bat', 'head', 'tail', 'less', 'more', 'wc', 'sort',
  'uniq', 'cut', 'tr', 'diff', 'cmp', 'comm', 'ls', 'tree', 'file', 'stat', 'du', 'df', 'basename', 'dirname', 'realpath', 'readlink',
  'cp', 'mv', 'rm', 'rmdir', 'mkdir', 'touch', 'tee', 'truncate', 'chmod', 'chown', 'rimraf', 'del-cli', 'curl', 'wget',
  // the shell itself
  'echo', 'printf', 'test', '[', '[[', 'true', 'false', 'cd', 'pushd', 'popd', 'pwd', 'export', 'local', 'declare', 'readonly', 'unset',
  'set', 'return', 'exit', 'which', 'where', 'type', 'command', 'sleep', 'date', 'seq', 'for', 'select',
  // PowerShell cmdlets and their aliases
  'select-string', 'sls', 'get-content', 'gc', 'get-childitem', 'gci', 'dir', 'get-item', 'gi', 'test-path', 'resolve-path', 'join-path',
  'split-path', 'get-command', 'gcm', 'get-help', 'write-output', 'write-host', 'write-error', 'write-warning', 'write', 'out-string',
  'select-object', 'sort-object', 'measure-object', 'set-location', 'sl', 'push-location', 'pop-location', 'set-content', 'add-content',
  'out-file', 'copy-item', 'move-item', 'remove-item', 'rename-item', 'new-item', 'throw',
  // test runners, linters and formatters
  'vitest', 'playwright', 'jest', 'mocha', 'eslint', 'prettier', 'biome', 'tsc',
]);

// True for a word that can name a program: a bare name, or a path into a folder of
// programs. `src/git` is a folder of the project's.
export const canNameProgram = (word) => !/[\\/]/.test(word) || /(^|[\\/])(\.?bin|sbin|cmd)[\\/][^\\/]+$|\.(exe|cmd|bat)$/i.test(word);

// True for the path of a file or folder of the project's own, such as src/git/log.mjs: a
// folder in it may be called after a program.
export const isProjectPath = (word) => /^[\w@.~+:-]*([\\/][\w@.~+-]*)+$/.test(word) && !canNameProgram(word) && !/(^|[\\/])node_modules[\\/]/.test(word);

// Shells, with the dialect they read, and interpreters, which run code in a language.
export const SHELLS = {
  bash: 'bash', sh: 'bash', zsh: 'bash', dash: 'bash', ksh: 'bash', wsl: 'bash', cmd: 'bash', eval: 'bash',
  powershell: 'powershell', pwsh: 'powershell', iex: 'powershell', 'invoke-expression': 'powershell',
};
export const INTERPRETERS = new Set(['node', 'deno', 'bun', 'tsx', 'ts-node', 'vite-node', 'zx', 'python', 'python3', 'py', 'perl', 'ruby']);
const LAUNCHER_VALUES = [
  '-o', '-O', '--rcfile', '--init-file', // bash
  '-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '--input-type', '-C', '--conditions', // node
  '-W', '-X', // python
  '-ExecutionPolicy', '-Version', // PowerShell
];

// The command line that a shell is given among its arguments, or ''. All but bash and its
// like join the words up: `cmd /c rd /s x` (`//c` in Git Bash), `wsl rm x`, `eval rm x`.
export function commandText(program, args) {
  if (!Object.hasOwn(SHELLS, program)) return '';
  if (/^(eval|iex|invoke-expression|wsl)$/.test(program)) return afterOwnWords(args, { values: ['-d', '--distribution', '-u', '--user', '--cd'] }).rest.join(' ');
  const joins = program === 'cmd' || SHELLS[program] === 'powershell';
  const option = program === 'cmd' ? /^\/{1,2}[ck]$/i : joins ? /^-c(om\w*)?$/i : /^-[a-z]*c[a-z]*$/;
  const at = args.findIndex((arg) => option.test(arg));
  if (at < 0) return '';
  const words = args.slice(at + 1);
  return joins ? words.join(' ') : (words.find((word) => !word.startsWith('-')) ?? '');
}

// Index of the word that names the script a shell or an interpreter runs, or -1 when it
// reads one from its input: none is named, or `-` stands in its place, or a shell has `-s`.
export function scriptAt(program, args) {
  const bash = SHELLS[program] === 'bash';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (LAUNCHER_VALUES.includes(arg) || (bash && /^-[a-z]*o$/.test(arg))) i += 1;
    else if (/^(-|\/dev\/stdin)$/.test(arg) || (bash && /^-[a-z]*s[a-z]*$/.test(arg))) return -1;
    else if (!arg.startsWith('-') && !(arg === 'run' && /^(deno|bun)$/.test(program))) return i;
  }
  return -1;
}

// What an interpreter runs: {code} given among its arguments, {file}, or neither when it
// reads its input. `argv` holds the words the script gets, numbered as its own list
// (process.argv, sys.argv) numbers them.
export function scriptOf(program, args) {
  const python = /^py/.test(program);
  const at = scriptAt(program, args);
  const option = python ? /^-[a-zA-Z]*?c([\s\S]*)$/ : /^(?:-[a-zA-Z0-9]*[eEp]|--eval|--print)(?:=([\s\S]*))?$/;
  const inline = args.findIndex((arg, i) => (at < 0 || i < at) && option.test(arg));
  const first = python ? [] : [program];
  if (inline >= 0 || (program === 'deno' && args[at] === 'eval')) {
    const attached = inline < 0 ? '' : option.exec(args[inline])[1];
    const from = attached ? inline : inline < 0 ? args.findIndex((arg, i) => i > at && !arg.startsWith('-')) : at;
    return { code: attached || (args[from] ?? ''), argv: [...first, ...(python ? ['-c'] : []), ...args.slice(from + 1)] };
  }
  if (at >= 0) return { file: args[at], argv: [...first, ...args.slice(at)] };
  const dash = args.findIndex((arg) => arg === '-' || arg === '/dev/stdin');
  return { argv: [...first, '-', ...(dash < 0 ? [] : args.slice(dash + 1))] };
}

// The words with which a shell or an interpreter is told what to run: the script's name and
// the options before it, but neither code nor the script's own words.
export function scriptWords(program, args) {
  const isCode = INTERPRETERS.has(program) ? scriptOf(program, args).code !== undefined : commandText(program, args) !== '';
  return args.slice(0, scriptAt(program, args) + (isCode ? 0 : 1));
}

// What a pipeline puts on the input of its last command, as far as the line shows it: its
// here-documents and here-strings, and what `echo` and its like print.
//   commands  each command in the pipeline, as readCommand() returns it
export function inputTexts({ documents, commands } = { documents: [], commands: [] }) {
  const printed = commands.map(({ words, text }) => {
    if (text !== undefined) return text; // a PowerShell string
    if (!/^(echo|printf|write-output|write)$/.test(programName(words[0] ?? ''))) return '';
    return words.slice(1).filter((word) => !/^-[a-zA-Z]+$/.test(word)).join(' ').replace(/\\n/g, '\n');
  });
  return [...documents, ...printed].filter((text) => text.trim() !== '');
}
