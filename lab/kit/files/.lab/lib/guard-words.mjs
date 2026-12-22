// Which words of a command can be a command themselves (PROTOCOL.md section 12). A program
// that the guard does not know may run the words after it, so the guard looks among them
// for the programs it has rules for. In `grep claude notes.md` or `apt-get install git` such
// a name is only a word.

import { afterOwnWords } from './guard-util.mjs';

// Programs whose words are never a command: they search, print, list, change files, fetch,
// install, test or lint.
export const WORDS_ONLY = new Set([
  // text and files
  'grep', 'egrep', 'fgrep', 'rg', 'ag', 'findstr', 'sed', 'awk', 'gawk', 'jq', 'yq', 'cat', 'bat', 'head', 'tail', 'less', 'more', 'wc',
  'sort', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'comm', 'ls', 'tree', 'file', 'stat', 'du', 'df', 'basename', 'dirname', 'realpath',
  'readlink', 'cp', 'mv', 'rm', 'rmdir', 'mkdir', 'touch', 'tee', 'sponge', 'truncate', 'chmod', 'chown', 'rimraf', 'del-cli', 'rsync',
  'curl', 'wget', 'tar', 'bsdtar', 'zip', 'unzip', 'gzip', 'gunzip', 'man', 'tldr', 'info', 'gitleaks',
  // processes and packages of the system
  'ps', 'pgrep', 'pkill', 'kill', 'killall', 'lsof', 'tasklist', 'taskkill', 'apt', 'apt-get', 'dnf', 'yum', 'apk', 'pacman', 'brew',
  'winget', 'choco', 'scoop', 'pip', 'pip3',
  // the shell itself
  'echo', 'printf', 'test', '[', '[[', 'true', 'false', 'cd', 'pushd', 'popd', 'pwd', 'export', 'local', 'declare', 'readonly', 'unset',
  'set', 'return', 'exit', 'which', 'where', 'type', 'command', 'sleep', 'date', 'seq', 'for', 'select',
  // PowerShell cmdlets and their aliases
  'select-string', 'sls', 'get-content', 'gc', 'get-childitem', 'gci', 'dir', 'get-item', 'gi', 'test-path', 'resolve-path', 'join-path',
  'split-path', 'get-command', 'gcm', 'get-help', 'write-output', 'write-host', 'write-error', 'write-warning', 'write', 'out-string',
  'select-object', 'sort-object', 'measure-object', 'where-object', '?', 'set-location', 'sl', 'push-location', 'pop-location',
  'set-content', 'add-content', 'out-file', 'copy-item', 'move-item', 'remove-item', 'rename-item', 'new-item', 'throw', 'get-process',
  'gps', 'stop-process', 'spps', 'wait-process', 'get-service', 'get-package', 'install-module', 'get-module',
  // test runners, linters and formatters
  'vitest', 'playwright', 'jest', 'mocha', 'eslint', 'prettier', 'biome', 'tsc',
]);

// True for a word that can name a program: a bare name, or a path into a folder of
// programs. `src/git` is a folder of the project's.
export const canNameProgram = (word) => !/[\\/]/.test(word) || /(^|[\\/])(\.?bin|sbin|cmd)[\\/][^\\/]+$|\.(exe|cmd|bat)$/i.test(word);

// True for the path of a file or folder of the project's own, such as src/git/log.mjs: a
// folder in it may be called after a program.
export const isProjectPath = (word) => /^[\w@.~+:-]*([\\/][\w@.~+-]*)+$/.test(word) && !canNameProgram(word) && !/(^|[\\/])node_modules[\\/]/.test(word);

const words = (text) => new Set(text.trim().split(/\s+/));

// What stands behind each name when it is a command: a command of its own, or an option.
// git's are GIT_BUILTINS in guard.mjs. The lists are those of gh 2.89, of wrangler 4 (its
// commands that reach beyond this machine), and of Claude Code 2.1's help, without options
// that many tools have, such as --name.
const GH_COMMANDS = words(`auth browse codespace gist issue org pr project release repo cache run workflow co agent-task alias api
  attestation config extension gpg-key label preview ruleset search secret ssh-key status variable`);
const WRANGLER_COMMANDS = words(`agent-memory ai ai-search artifacts auth browser build cert containers d1 delete deploy deployments
  dispatch-namespace email flagship hyperdrive kv login logout mtls-certificate pages pipelines preview publish pubsub queues r2 rollback
  secret secrets-store setup triggers tunnel turnstile vectorize versions vpc workflows`);
const CLAUDE_OPTION =
  /^-([pcr]|-(add-dir|agents?|allow-dangerously-skip-permissions|allowed-?tools|append-system-prompt|bare|bg|cloud|continue|dangerously-skip-permissions|disallowed-?tools|fallback-model|fork-session|mcp-config|model|permission-mode|permission-prompt-tool|print|remote-control|resume|session-id|system-prompt|teleport|worktree))(=|$)/i;

// True when `name`, found among the words of a program the guard does not know, starts a
// command there: `some-tool gh pr merge 3`, but not `some-tool --with gh --out x`.
export function startsCommand(name, args) {
  const first = args[0] ?? '';
  const command = afterOwnWords(args, { values: ['-c', '--config', '-e', '--env', '--cwd', '--env-file', '--profile'] }).rest[0] ?? '';
  if (name === 'gh') return GH_COMMANDS.has(first);
  if (name === 'wrangler') return WRANGLER_COMMANDS.has(command);
  if (name === 'cf') return /^[a-z][a-z0-9-]*$/.test(command);
  if (name === 'claude') return CLAUDE_OPTION.test(first) || /\s/.test(first);
  return true;
}
