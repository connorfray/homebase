// Programs that run text as code (PROTOCOL.md section 12): shells with the dialect they
// read, interpreters, and PowerShell's Start-Process. This module tells what each is given
// to run: a command line, code, a file, or what stands on its input.

import { afterOwnWords, own, programName } from './guard-util.mjs';
import { PLACEHOLDER } from './shell.mjs';

export const SHELLS = {
  bash: 'bash', sh: 'bash', zsh: 'bash', dash: 'bash', ksh: 'bash', wsl: 'bash', eval: 'bash', cmd: 'cmd',
  powershell: 'powershell', pwsh: 'powershell', iex: 'powershell', 'invoke-expression': 'powershell',
};
export const INTERPRETERS = new Set(['node', 'deno', 'bun', 'tsx', 'ts-node', 'vite-node', 'zx', 'python', 'python3', 'py', 'perl', 'ruby']);
export const STARTERS = new Set(['start-process', 'saps', 'start']);

const LAUNCHER_VALUES = new Set([
  '-o', '-O', '--rcfile', '--init-file', // bash
  '-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '--input-type', '-C', '--conditions', // node
  '-W', '-X', // python
]);
// The same for powershell and pwsh, which read the beginning of a name as the name.
const POWERSHELL_VALUES = /^-(ex\w*|ep|v(er\w*)?|w(i\w*|o\w*|d)?|o(u\w*|f)?|i(n\w*|f)?|config\w*|cus\w*|psc\w*|settings\w*)$/i;
const isPowerShell = (program) => program === 'powershell' || program === 'pwsh';

// powershell takes its first plain word for a command, and pwsh for a file.
function powerShellText(program, args) {
  for (let i = 0; i < args.length; i += 1) {
    if (/^-c(o(m\w*)?)?$/i.test(args[i])) return args.slice(i + 1).join(' ');
    if (/^-f(i\w*)?$/i.test(args[i])) return '';
    if (POWERSHELL_VALUES.test(args[i])) i += 1;
    else if (!args[i].startsWith('-')) return program === 'powershell' ? args.slice(i).join(' ') : '';
  }
  return '';
}

// The command line that a shell is given among its arguments, or ''. All but bash and its
// like join the words up: `cmd /c rd /s x` (`//c` in Git Bash), `wsl rm x`, `eval rm x`.
export function commandText(program, args) {
  if (!own(SHELLS, program)) return '';
  if (isPowerShell(program)) return powerShellText(program, args);
  if (program === 'cmd') {
    const at = args.findIndex((arg) => /^\/{1,2}[ck]$/i.test(arg));
    const words = at < 0 ? [] : args.slice(at + 1);
    return words.length === 1 ? words[0] : words.map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(' ');
  }
  if (/^(eval|iex|invoke-expression|wsl)$/.test(program)) return afterOwnWords(args, { values: ['-d', '--distribution', '-u', '--user', '--cd'] }).rest.join(' ');
  const at = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
  return at < 0 ? '' : (args.slice(at + 1).find((word) => !word.startsWith('-')) ?? '');
}

// The command line that Start-Process, or the `start` of cmd, starts.
//   line  the whole line, where an array of arguments such as @('run', 'x') can be read
export function startedLine(args, line = '') {
  const plain = [];
  let file;
  for (let i = 0; i < args.length; i += 1) {
    const [, name, value] = /^-([a-z]+)(?::(.*))?$/is.exec(args[i]) ?? [];
    const isName = (full) => name !== undefined && full.startsWith(name.toLowerCase());
    if (isName('filepath')) file = value ?? args[(i += 1)];
    else if (isName('argumentlist') || isName('args')) plain.push(value ?? args[(i += 1)] ?? '');
    else if (/^-(cred|env|red|verb|win|work)[a-z]*$/i.test(args[i])) i += 1;
    // An empty word is the title of a window, and `/wait` an option of cmd's.
    else if (!args[i].startsWith('-') && !/^(\/[a-z]+)?$/i.test(args[i])) plain.push(args[i]);
  }
  const list = /@\(([^()]*)\)/.exec(line)?.[1].replace(/['"]/g, '') ?? '';
  return [...(file === undefined ? [] : [file]), ...plain.map((word) => (word === PLACEHOLDER ? list : word).replaceAll(',', ' '))].join(' ');
}

// Index of the word that names the script a shell or an interpreter runs, or -1 when it
// reads one from its input: none is named, or `-` stands in its place, or a shell has `-s`.
export function scriptAt(program, args) {
  const bash = own(SHELLS, program) === 'bash';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const takesNext = isPowerShell(program) ? POWERSHELL_VALUES.test(arg) : LAUNCHER_VALUES.has(arg) || (bash && /^-[a-z]*o$/.test(arg));
    if (takesNext) i += 1;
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
