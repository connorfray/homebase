// Commands inside commands (PROTOCOL.md section 12). `timeout 60 git push`, `npx cross-env
// A=1 git push` and `npx concurrently "git push"` push as `git push` does, so the guard
// judges the command that runs in the end. This module tells which words that command is,
// and which scripts of package.json a command runs.
//
// The options were read from each tool's own help and, for npm and npx, from the source of
// npm 10.9.9. Behind a runner that is not listed here, the guard still finds the programs
// it has rules for (checkCommand in guard.mjs), but not the programs that write files.

import { scriptAt } from './guard-launchers.mjs';
import { afterOwnWords, own, programName } from './guard-util.mjs';
import { PLACEHOLDER } from './shell.mjs';

// Words that may stand before a command without changing which program runs.
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', 'coproc', '!']);
const SETS_VARIABLE = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=([\s\S]*)$/;
// The pattern of a `case` branch, as in `case $x in a) git push`. Of `case $x in (a) git
// push` the shell reader leaves a placeholder for the pattern.
const BRANCH = /^[^(]*\)$/;
const firstBranch = (words) => words.findIndex((word, i) => BRANCH.test(word) || (word === PLACEHOLDER && words[i - 1] === 'in'));

// Programs that run the words after their own as a command.
//   values  their options that take the next word
//   lines   their options whose value is a command line
//   words   how many words of their own come before the command
const DOTENV = { values: ['-c', '-e', '-p', '-v'] };
const RUNNERS = {
  command: {},
  builtin: {},
  nohup: {},
  setsid: {},
  winpty: {},
  corepack: {},
  shx: {},
  'cross-env': {},
  'cross-env-shell': {},
  'env-cmd': { values: ['-f', '--file', '-e', '--environments'] },
  dotenv: DOTENV,
  'dotenv-cli': DOTENV,
  dotenvx: { values: ['-f', '--env-file', '-e', '--env'], words: 1 },
  exec: { values: ['-a'] },
  env: { values: ['-u', '--unset', '-C', '--chdir'] },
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

const long = (names) => names.trim().split(/\s+/).map((name) => `--${name}`);

// npm's options that take the next word.
const NPM_VALUES = [
  '-C', '-w', '-L', '-m', '--reg',
  ...long(`_auth access also audit-level auth-type before ca cache cache-max cache-min cafile cert cidr cpu depth diff
    diff-dst-prefix diff-src-prefix diff-unified editor expect-result-count fetch-retries fetch-retry-factor
    fetch-retry-maxtimeout fetch-retry-mintimeout fetch-timeout git globalconfig heading https-proxy include
    init-author-email init-author-name init-author-url init-license init-module init-version install-strategy key libc
    local-address location lockfile-version loglevel logs-dir logs-max maxsockets message node-options noproxy omit only os
    otp package pack-destination prefix preid provenance-file proxy registry replace-registry-host save-prefix sbom-format
    sbom-type scope script-shell searchexclude searchlimit searchopts searchstaleness shell tag tag-version-prefix umask
    user-agent userconfig viewer which workspace`),
];
const NPM_LINES = ['-c', '--call'];
const NPM = { values: NPM_VALUES, lines: NPM_LINES, given: /^(true|false|always)$/ };
// npx reads `-p` as the package to fetch, where it is a flag of npm's. Its options stop at
// the first other word, which names a package.
const NPX = { values: [...NPM_VALUES, '-p'], lines: NPM_LINES };
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'bunx']);

// The other package managers. Their verbs that run a command, with the words before it.
const MANAGER_VERBS = { npm: { exec: 0, x: 0, explore: 1 }, pnpm: { exec: 0, dlx: 0 }, yarn: { exec: 0, dlx: 0 }, bun: { x: 0 } };
const MANAGER_VALUES = [
  '-C', '-F', '-j',
  ...long('prefix dir filter filter-prod cwd package loglevel reporter config env-file jobs from include exclude'),
];
const RUN_VERBS = new Set(['run', 'run-script', 'rum', 'urn']);
// Task runners, which are told by name which scripts or tasks to run, and their options
// that take the next word.
const TASK_RUNNERS = {
  'run-s': [],
  'run-p': ['--max-parallel'],
  'npm-run-all': ['--max-parallel'],
  'npm-run-all2': ['--max-parallel'],
  turbo: ['-F', ...long('filter cwd concurrency cache-dir log-order output-logs ui team token api')],
  nx: ['-p', '-c', ...long('projects configuration exclude parallel base head files runner output-style')],
  lerna: long('scope ignore concurrency since loglevel'),
  make: ['-C', '-f', '-I', '-o', '-W', ...long('directory file makefile include-dir')],
  just: ['-f', '-d', ...long('justfile working-directory')],
  gulp: ['-f', ...long('gulpfile cwd')],
  grunt: long('gruntfile base'),
};

// Programs that are given whole command lines, each as one word.
export const TAKES_LINES = new Set([
  'concurrently', 'conc', 'start-server-and-test', 'server-test', 'start-test', 'nodemon', 'chokidar', 'onchange', 'hyperfine', 'watch',
  'parallel', 'script', 'su', 'trap', 'tmux', 'screen',
]);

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

// The words of a package manager's command without the options, wherever they stand. What
// yarn says about the workspaces to run in is left out too.
function managerWords(program, args) {
  const options = program === 'npm' ? NPM : { values: MANAGER_VALUES };
  const { skipped, lines } = afterOwnWords(args, { ...options, words: Infinity });
  return { plain: inWorkspace(skipped), lines };
}

// `yarn workspace <name>` and `yarn workspaces foreach` say where the words after them run.
function inWorkspace(words) {
  if (words[0] === 'workspace') return words.slice(2);
  if (words[0] === 'workspaces') return words.slice(words[1] === 'foreach' ? 2 : 1);
  return words;
}

// The words of `npm exec` and its like: the package to run and its arguments, or null.
function managerRun(program, args) {
  const verbs = MANAGER_VERBS[program];
  if (program !== 'npm') {
    let words = afterOwnWords(args, { values: MANAGER_VALUES }).rest;
    if (/^workspaces?$/.test(words[0] ?? '')) words = afterOwnWords(inWorkspace(words), { values: MANAGER_VALUES }).rest;
    const [verb, ...rest] = words;
    return own(verbs, verb) === undefined ? null : afterOwnWords(rest, { values: [...MANAGER_VALUES, '-p'], words: verbs[verb] });
  }
  // npm keeps every option before a bare `--` for itself, wherever it stands: `npm exec
  // wrangler deploy --dry-run` deploys, and `npm exec wrangler --version` tells npm's own.
  const dashes = args.indexOf('--');
  if (args.slice(0, dashes < 0 ? undefined : dashes).some((arg) => /^(--version|-v|--help|--usage|-[hH?])$/.test(arg))) return null;
  const { plain, lines } = managerWords(program, dashes < 0 ? args : args.slice(0, dashes));
  const [verb, ...words] = plain;
  if (own(verbs, verb) === undefined) return null;
  return { rest: [...words, ...(dashes < 0 ? [] : args.slice(dashes + 1))].slice(verbs[verb]), lines };
}

// `env -S "A=1 git" push` runs `A=1 git push`: the words of the text stand in for the option.
function splitText(args) {
  const options = args.slice(0, args.length - afterOwnWords(args, RUNNERS.env).rest.length);
  const at = options.findIndex((arg) => /^(-S|--split-string(=|$))/.test(arg));
  if (at < 0) return args;
  const attached = args[at].replace(/^(-S|--split-string=?)/, '');
  const text = attached || (args[at + 1] ?? '');
  return [...args.slice(0, at), ...text.trim().split(/\s+/), ...args.slice(at + (attached ? 1 : 2))];
}

function throughRunner(program, args) {
  if (program === 'command' && /^-p?[vV]$/.test(args[0] ?? '')) return null; // it only looks a program up
  const runner = own(RUNNERS, program);
  if (runner) return afterOwnWords(program === 'env' ? splitText(args) : args, runner);
  const run = PACKAGE_RUNNERS.has(program) ? afterOwnWords(args, NPX) : own(MANAGER_VERBS, program) ? managerRun(program, args) : null;
  if (run === null || run.rest.length === 0) return run;
  const [name, ...rest] = run.rest;
  return { ...run, rest: [/\s/.test(name) ? name : packageName(name), ...rest] };
}

// The scripts of package.json, and tasks called like one, that a command runs: each as its
// name and the words it is given.
export function scriptRuns(program, args) {
  if (program === 'node') return nodeRun(args);
  if (own(MANAGER_VERBS, program)) {
    const { plain } = managerWords(program, args);
    if (RUN_VERBS.has(plain[0])) return [plain.slice(1)];
    return program === 'npm' ? [] : [plain]; // the others also run a script that is named directly
  }
  const values = own(TASK_RUNNERS, program);
  if (!values) return [];
  const runs = [];
  const end = args.indexOf('--');
  for (let i = 0; i < (end < 0 ? args.length : end); i += 1) {
    const targets = /^--targets?=(.+)$/.exec(args[i]);
    if (values.includes(args[i])) i += 1;
    else if (targets) runs.push(...targets[1].split(',').map((name) => [name]));
    // run-s takes a script with its words as one: "lab -- deploy".
    else if (!args[i].startsWith('-')) runs.push(args[i].split(/\s+/).filter((word) => word !== '--'));
  }
  // A task may name its package: `turbo run app#deploy`, `nx run app:deploy`.
  const prefix = { turbo: /^.+?#/, nx: /^.+?:/ }[program];
  return prefix ? runs.map(([name, ...rest]) => [name.replace(prefix, ''), ...rest]) : runs;
}

// `node --run <script>` runs a script of package.json too.
function nodeRun(args) {
  const script = scriptAt('node', args);
  const at = args.findIndex((arg) => /^--run(=|$)/.test(arg));
  if (at < 0 || (script >= 0 && script < at)) return [];
  return [[args[at].split('=')[1], ...args.slice(at + 1)].filter((arg) => arg !== undefined && arg !== '--')];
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
    const branch = first === 'case' ? firstBranch(tokens) : BRANCH.test(first) ? 0 : -1;
    const run = throughRunner(program, rest);
    if (assignment) {
      env[assignment[1]] = assignment[2];
      tokens = rest;
    } else if (named && /\s/.test(first)) {
      // One word with a space in it is a command line, or a path, such as
      // "C:\\Program Files\\Git\\cmd\\git.exe" or "$env:ProgramFiles\\GitHub CLI\\gh.exe".
      lines.push(tokens.join(' '));
      if (/^(?:[a-z]:|~|\.{1,2}|\$[^\\/\s]*)?[\\/]/i.test(first)) break;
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

// What a `find` does with the files it finds: for each -exec and its kind, and each -delete,
// the patterns of -name and -path that a file has passed by then, one entry per way there.
//   ways  [{name?, path?}]
//   run   the words of the command, or null for -delete
function findActions(expression) {
  const actions = [];
  const distinct = (ways) => [...new Map(ways.map((way) => [`${way.name}\n${way.path}`, way])).values()].slice(0, 200);
  // Reads up to the bracket that closes, and returns the ways past it.
  const read = (from, start) => {
    const past = [];
    let ways = start;
    let not = false;
    let at = from;
    while (at < expression.length && expression[at] !== ')') {
      const word = expression[at];
      at += 1;
      const test = /^-i?(name|path|wholename)$/.exec(word);
      if (word === '!' || word === '-not') {
        not = true;
        continue;
      }
      if (word === '(') {
        const inner = read(at, ways);
        at = inner.at + 1;
        if (!not) ways = inner.ways;
      } else if (/^(-o|-or|,)$/.test(word)) {
        past.push(...ways);
        ways = start;
      } else if (test) {
        if (!not) ways = distinct(ways.map((way) => ({ ...way, [test[1] === 'name' ? 'name' : 'path']: expression[at] })));
        at += 1;
      } else if (word === '-delete') {
        actions.push({ ways, run: null });
      } else if (/^-(exec|execdir|ok|okdir)$/.test(word)) {
        const stop = expression.findIndex((end, n) => n >= at && (end === ';' || (end === '+' && expression[n - 1] === '{}')));
        actions.push({ ways, run: expression.slice(at, stop < 0 ? undefined : stop) });
        at = stop < 0 ? expression.length : stop + 1;
      }
      not = false;
    }
    return { ways: distinct([...past, ...ways]), at };
  };
  read(0, [{}]);
  return actions;
}

// The commands a `find` runs: those of -exec and its kind, and `rm` for -delete, with what
// the guard knows of the files in place of `{}`. A file whose name no test gives is called
// "x"; -delete without a test deletes the folder that `find` starts from.
export function findRuns(args) {
  let from = 0;
  while (/^-([HLP]|O\d*)$/.test(args[from] ?? '')) from += 1;
  const end = args.findIndex((arg, i) => i >= from && /^[-(!]/.test(arg));
  const folders = args.slice(from, end < 0 ? args.length : end);
  if (folders.length === 0) folders.push('.');
  return findActions(end < 0 ? [] : args.slice(end)).flatMap(({ ways, run }) =>
    folders.flatMap((folder) =>
      ways.flatMap(({ name, path }) => {
        const files = [path, name && `${folder}/${name}`].filter(Boolean);
        if (files.length === 0) files.push(run ? `${folder}/x` : folder);
        return files.map((file) => (run ? run.map((word) => word.replaceAll('{}', file)) : ['rm', file]));
      }),
    ),
  );
}
