// Guard rules for programs other than git (PROTOCOL.md section 12):
//   G4  GitHub writes the agent issues itself: gh, and HTTP tools aimed at the GitHub API
//   G5  wrangler and cf beyond a local allowlist, `lab deploy`, and `npm run deploy*`
//   G6  a nested claude
// Each list of what is allowed is an allowlist: anything this code does not recognize as
// read-only or local is denied.

import { deny, isOption, programName } from './guard-util.mjs';

// gh commands that only read. "*" allows every subcommand of the group.
const GH_READS = {
  pr: ['view', 'list', 'status', 'checks', 'diff'],
  issue: ['view', 'list', 'status'],
  repo: ['view', 'list'],
  run: ['view', 'list', 'watch'],
  workflow: ['view', 'list'],
  release: ['view', 'list'],
  auth: ['status'],
  label: ['list'],
  ruleset: ['view', 'list', 'check'],
  cache: ['list'],
  variable: ['list', 'get'],
  secret: ['list'],
  search: '*',
  help: '*',
  status: '*',
  version: '*',
};
const GH_API_FIELD_FLAGS = ['-f', '-F', '--field', '--raw-field', '--input'];
const GH_API_VALUE_FLAGS = ['-H', '--header', '-q', '--jq', '-t', '--template', '--hostname', '-p', '--preview', '--cache'];
const READ_METHODS = new Set(['GET', 'HEAD']);

const HTTP_TOOLS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod']);
const GITHUB_API = /(^|[/@.])(api|uploads)\.github\.com(?![\w-])/i;

const WRANGLER_VALUE_FLAGS = new Set([
  '-c', '--config', '-e', '--env', '--name', '--outdir', '--port', '--ip', '--file', '--command',
  '--cwd', '--persist-to', '--local-protocol', '--inspector-port', '--var', '--define',
  '--compatibility-date', '--env-file',
]);
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'bunx']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const MANAGER_VALUE_FLAGS = new Set(['--prefix', '-w', '--workspace', '-C', '--dir', '--filter', '--cwd']);
const SCRIPT_RUNTIMES = new Set(['node', 'bun', 'deno']);

// A package name without its version: wrangler@4 is wrangler.
function packageName(token) {
  const lower = token.toLowerCase();
  if (/^@anthropic-ai\/claude-code(@.*)?$/.test(lower)) return 'claude';
  return programName(lower.replace(/(?<=.)@[^/]*$/, ''));
}

function ghApiProblem(args) {
  let method;
  let fields = false;
  let endpoint;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const [name, inline] = arg.startsWith('--') && arg.includes('=') ? arg.split(/=(.*)/s) : [arg];
    if (name === '-X' || name === '--method') {
      method = inline ?? args[(i += 1)] ?? '';
    } else if (/^-X./.test(arg)) {
      method = arg.slice(2).replace(/^=/, '');
    } else if (GH_API_FIELD_FLAGS.includes(name)) {
      fields = true;
      if (inline === undefined) i += 1;
    } else if (/^-[fF]./.test(arg)) {
      fields = true;
    } else if (GH_API_VALUE_FLAGS.includes(name)) {
      if (inline === undefined) i += 1;
    } else if (!arg.startsWith('-') && endpoint === undefined) {
      endpoint = arg;
    }
  }
  if (endpoint === undefined) return 'gh api without an endpoint';
  if (/^\/?graphql\/?$/i.test(endpoint)) return 'GraphQL calls are sent as POST and can merge or write';
  if (method !== undefined && !READ_METHODS.has(method.toUpperCase())) return `gh api with method ${method} writes to GitHub`;
  if (method === undefined && fields) return 'gh api with fields and no -X GET is a POST';
  return null;
}

function checkGh(args) {
  const [group, ...rest] = args;
  if (group === undefined || ['--version', '--help', '-h'].includes(group)) return null;
  const fix = 'The lab scripts make GitHub changes: use `npm run lab -- <command>`.';
  if (group === 'api') {
    const problem = ghApiProblem(rest);
    return problem ? deny('G4', `${problem}. ${fix}`) : null;
  }
  const reads = Object.hasOwn(GH_READS, group) ? GH_READS[group] : undefined;
  if (reads === '*') return null;
  const verb = rest.find((arg) => !arg.startsWith('-'));
  if (reads !== undefined && reads.includes(verb)) return null;
  return deny('G4', `"gh ${group}${verb ? ` ${verb}` : ''}" is not on the guard's read-only list. ${fix}`);
}

// An HTTP tool with a write aimed at the GitHub API.
function checkHttp(program, args) {
  if (!args.some((arg) => GITHUB_API.test(arg))) return null;
  let writes = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const lower = arg.toLowerCase();
    // PowerShell parameters, which may be abbreviated: -Method, -Body, -InFile, -Form.
    const ps = /^-([a-z]+)(?::(.*))?$/i.exec(arg);
    if (ps && program !== 'wget' && 'method'.startsWith(ps[1].toLowerCase()) && ps[1].length >= 2) {
      const value = ps[2] ?? args[i + 1] ?? '';
      if (!READ_METHODS.has(value.toUpperCase())) writes = true;
    } else if (ps && ['body', 'infile', 'form', 'custommethod'].some((p) => p.startsWith(ps[1].toLowerCase()) && ps[1].length >= 2)) {
      writes = true;
    } else if (lower.startsWith('--')) {
      const name = lower.split('=')[0];
      if (name === '--request' || name === '--method') {
        const value = lower.includes('=') ? lower.split('=')[1] : (args[i + 1] ?? '');
        if (!READ_METHODS.has(value.toUpperCase())) writes = true;
      } else if (/^--(data|json|form|upload-file|post-data|post-file|body-data|body-file)/.test(name)) {
        writes = true;
      }
    } else if (/^-[A-Za-z]/.test(arg) && !ps?.[1]?.match(/^(uri|url|headers?|outfile|usebasicparsing)$/i)) {
      // A curl short-option cluster such as -sXPOST or -sd.
      const cluster = arg.slice(1);
      for (let n = 0; n < cluster.length; n += 1) {
        const ch = cluster[n];
        if (ch === 'X') {
          const value = cluster.slice(n + 1) || args[i + 1] || '';
          if (!READ_METHODS.has(value.toUpperCase())) writes = true;
          break;
        }
        if (ch === 'd' || ch === 'F' || ch === 'T') writes = true;
        if ('HoAebuUxw'.includes(ch)) break; // these take a value: the rest is not flags
      }
    }
  }
  return writes ? deny('G4', `${program} may not write to the GitHub API`) : null;
}

function wranglerAllowed(args) {
  const flags = [];
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) positionals.push(arg);
    else {
      flags.push(arg);
      if (WRANGLER_VALUE_FLAGS.has(arg)) i += 1;
    }
  }
  const has = (full) => flags.some((flag) => isOption(flag, full) && !/=(false|0|no)$/i.test(flag));
  const local = has('--local') && !has('--remote');
  const [a, b, c] = positionals;
  if (a === undefined) return flags.length > 0 && flags.every((f) => ['--version', '-v', '--help', '-h'].includes(f));
  if (a === 'types') return true;
  if (a === 'dev') return !has('--remote');
  if (a === 'deploy') return has('--dry-run');
  if (a === 'd1' && b === 'migrations' && c === 'create') return true;
  if (a === 'd1' && b === 'migrations' && (c === 'list' || c === 'apply')) return local;
  if (a === 'd1' && b === 'execute') return local;
  return false;
}

function checkWrangler(name, args) {
  if (wranglerAllowed(args)) return null;
  return deny('G5', `"${name} ${args.join(' ')}" is not on the guard's list of local commands. Deploys come from a green main, never from a session.`);
}

// The script a package manager runs and the arguments after it, or null.
function managerScript(program, args) {
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') continue;
    if (arg.startsWith('-')) {
      if (MANAGER_VALUE_FLAGS.has(arg)) i += 1;
    } else {
      positionals.push(arg);
    }
  }
  const [verb, ...rest] = positionals;
  if (verb === 'run' || verb === 'run-script') return { script: rest[0], rest: rest.slice(1) };
  // yarn, pnpm and bun also run a script named directly.
  if (program !== 'npm' && verb !== undefined) return { script: verb, rest, direct: true };
  return null;
}

// Finds a guarded program run through a package runner: `npx wrangler deploy`,
// `npm exec wrangler -- deploy`, `pnpm wrangler deploy`, `npx @anthropic-ai/claude-code`.
function viaRunner(program, args) {
  const names = new Set(['wrangler', 'cf', 'claude', 'gh']);
  const isRunner = PACKAGE_RUNNERS.has(program);
  let from = 0;
  if (!isRunner) {
    const verbAt = args.findIndex((arg) => !arg.startsWith('-'));
    if (verbAt < 0) return null;
    const verb = args[verbAt];
    if (['exec', 'x', 'dlx'].includes(verb)) from = verbAt + 1;
    else if (program !== 'npm' && names.has(packageName(verb))) from = verbAt;
    else return null;
  }
  const at = args.findIndex((arg, i) => i >= from && !arg.startsWith('-') && names.has(packageName(arg)));
  if (at < 0) return null;
  return { name: packageName(args[at]), args: args.slice(at + 1).filter((arg) => arg !== '--') };
}

function checkNamed(name, args, active) {
  if (name === 'gh') return active.has('G4') ? checkGh(args) : null;
  if (name === 'wrangler' || name === 'cf') return active.has('G5') ? checkWrangler(name, args) : null;
  if (name === 'claude') {
    return active.has('G6') ? deny('G6', 'a session may not start another claude') : null;
  }
  return null;
}

// Checks one simple command whose program is not git. Returns a denial or null.
export function checkProgram(program, args, active) {
  const direct = checkNamed(program, args, active);
  if (direct) return direct;
  if (active.has('G4') && HTTP_TOOLS.has(program)) {
    const denial = checkHttp(program, args);
    if (denial) return denial;
  }
  if (PACKAGE_RUNNERS.has(program) || PACKAGE_MANAGERS.has(program)) {
    const found = viaRunner(program, args);
    if (found) {
      const denial = checkNamed(found.name, found.args, active);
      if (denial) return denial;
    }
  }
  if (active.has('G5') && PACKAGE_MANAGERS.has(program)) {
    const run = managerScript(program, args);
    if (run?.script !== undefined) {
      if (/^deploy/i.test(run.script)) return deny('G5', `"${program} run ${run.script}" deploys: deploys never come from a session`);
      if (run.script === 'lab' && run.rest[0] === 'deploy') return deny('G5', '`lab deploy` runs only in a plain PowerShell window with every session closed');
    }
  }
  if (active.has('G5') && SCRIPT_RUNTIMES.has(program)) {
    const at = args.findIndex((arg) => /(^|\/)\.lab\/bin\/lab\.mjs$/i.test(arg.replace(/\\/g, '/')));
    if (at >= 0 && args.slice(at + 1).find((arg) => arg !== '--') === 'deploy') {
      return deny('G5', '`lab deploy` runs only in a plain PowerShell window with every session closed');
    }
  }
  return null;
}

const MENTION_WORDS = [
  ['git', 'GC3'],
  ['gh', 'GC3'],
  ['wrangler', 'G5'],
  ['claude', 'G6'],
];

// The guarded programs that a piece of text names as a word, each with the rule that
// forbids running it out of the guard's sight. ".git" and "CLAUDE.md" are not mentions.
export function mentionedPrograms(text) {
  return MENTION_WORDS.filter(([word]) =>
    new RegExp(`(^|[\\s;&|()'"\`=/\\\\])${word}(\\.exe|\\.cmd)?(?![\\w.-])`, 'i').test(text),
  ).map(([program, rule]) => ({ program, rule }));
}
