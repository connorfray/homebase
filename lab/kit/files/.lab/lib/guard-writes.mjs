// G7, G8 and G9 for shell commands (PROTOCOL.md section 12): redirects, programs that
// write, move or delete files, downloads, archives and patches, git commands that rewrite
// paths, link creation, the files a script for node or python writes, and running a
// .lab/hooks/ script by hand.
//
// A shell can spell a write in more ways than a matcher can list (section 7 says so), so
// this errs toward denying: every plain argument of a writing program counts as a target.
// Only a program that copies is known to leave its sources alone.

import { classifyPath, denyGateFile, isUnder, placesOf } from './guard-files.mjs';
import { INTERPRETERS, scriptWords, SHELLS } from './guard-launchers.mjs';
import { deny, denyUntil, isOption, own, strictest } from './guard-util.mjs';

// Programs whose arguments are files they create, change, move or delete.
const WRITERS = new Set([
  // POSIX
  'rm', 'rmdir', 'mkdir', 'touch', 'tee', 'sponge', 'truncate', 'chmod', 'chown', 'install', 'dd',
  'patch', 'unlink', 'shred',
  // npm packages that delete
  'rimraf', 'del-cli',
  // PowerShell cmdlets and their aliases, and cmd.exe commands
  'set-content', 'add-content', 'clear-content', 'out-file', 'tee-object', 'remove-item',
  'rename-item', 'new-item', 'set-item', 'set-itemproperty', 'export-csv', 'export-clixml', 'sc',
  'ac', 'clc', 'del', 'erase', 'rd', 'ri', 'ren', 'rni', 'ni', 'md',
]);
// Programs that copy or move the paths they name into the last of them, or into the folder
// that an option names. A move changes its sources too.
const COPIERS = new Set(['cp', 'rsync', 'copy-item', 'cpi', 'copy', 'xcopy', 'robocopy']);
const MOVERS = new Set(['mv', 'move-item', 'mi', 'move']);
// Their options whose value is no path that they write.
const COPY_VALUES = /^(-S|-[a-zA-Z]*e|--(suffix|(ex|in)clude(-from)?|filter|files-from|rsh|rsync-path|bwlimit|timeout|port|chmod|chown|(max|min)-size|out-format|(compare|copy|link)-dest))$/;
const CMDLET_VALUES = /^-((exc|inc|fil|cred|fromsession|tosession|errora|errorv|warninga|warningv|informationa|informationv|progressa|outv|outb|pipelinev)[a-z]*|ea|ev|wa|wv|infa|iv|proga|ov|ob|pv)$/i;
// Download tools: they write the file an output option names, or a file named after the
// URL in the current folder.
const DOWNLOADERS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'start-bitstransfer']);
// Archive tools: they write into the folder an option names, or into the current one.
const EXTRACTORS = new Set(['unzip', 'tar', 'bsdtar', '7z', '7za', '7zr', 'expand-archive']);
// The options of curl and wget that name a file or folder they write: the download, a
// header dump, a cookie jar, a log. `short` letters may end a cluster (`-sSLo`).
const DOWNLOAD_OUTPUTS = {
  curl: { short: 'oDc', long: ['output', 'output-dir', 'dump-header', 'cookie-jar', 'trace', 'trace-ascii', 'stderr', 'libcurl', 'etag-save'] },
  wget: { short: 'OPoa', long: ['output-document', 'directory-prefix', 'output-file', 'append-output', 'save-cookies'] },
};
// The same for the PowerShell cmdlets, whose parameter names may be shortened.
const CMDLET_OUTPUTS = ['outfile', 'destination'];
// The short options of the archive tools and of patch whose value may be attached: `-C.lab`.
const ATTACHED_VALUE = { tar: 'C', bsdtar: 'C', unzip: 'd', '7z': 'o', '7za': 'o', '7zr': 'o', patch: 'd' };
const URL_ARG = /^[a-z][a-z0-9+.-]*:\/\//i;
// Editors that write only with an in-place flag.
const IN_PLACE = { sed: /^(-[a-zA-Z]*i|--in-place)/, yq: /^(-[a-zA-Z]*i|--inplace)/, perl: /^-[a-zA-Z]*i/, awk: /^-i$/, gawk: /^-i$/, ruby: /^-[a-zA-Z]*i/ };
const LINKERS = new Set(['ln', 'mklink']);
const RUNTIMES = new Set([...INTERPRETERS, ...Object.keys(SHELLS)]);
const GIT_PATH_WRITERS = new Set(['checkout', 'restore', 'mv', 'rm']);

const SPECIAL = /[*?$%[`]/;
// The variables that hold the folder for temporary files.
const TEMP_FOLDER = /^(?:\$\{?(?:env:)?(?:TMPDIR|TEMP|TMP|RUNNER_TEMP)\}?|%(?:TEMP|TMP)%)(?=[\\/]|$)/i;
const PROTECTED_NAME =
  /(^|[\s'"`=(,:>/\\])\.(lab|claude|github)(?=[/\\'"\s,)]|$)|\.mcp\.json|(^|[\s'"`=(,>/\\])(CLAUDE(\.local)?|AGENTS)\.md/i;
const USER_CLAUDE = /(~|HOME\}?|USERPROFILE\}?)[/\\]+\.claude/i;
const LOCAL_SETTINGS = /settings\.local\.json/i;
const LAB_WORK = /\.lab[/\\]+work(?![\w-])/i;
const LAB_TMP_ONLY = /\.lab[/\\]+tmp(?![\w-])/i;
// A whole path into an agent's own checkout (guard-files.mjs), spelled out to its end. Its
// parts may hold wildcards, but not variables, and no part that starts with a dot may hold
// a wildcard: `.?` and `.[.]` can stand for "..", which climbs out.
const PART = String.raw`(?:\.?\w[\w.@+=-]*|[\w*?@+=-][\w.*?@+=-]*)`;
const IN_CHECKOUT = new RegExp(String.raw`\.claude[/\\]+worktrees[/\\]+[\w.-]+[/\\]+(${PART}(?:[/\\]+${PART})*[/\\]*)(?=['"]|$)`, 'gi');

// Classifies text the guard cannot resolve to a path (a variable, a glob, inline code) by
// the protected names it mentions.
function classifyMention(text, shown, active, context) {
  if (active.has('G9') && (USER_CLAUDE.test(text) || LOCAL_SETTINGS.test(text))) {
    return deny('G9', `${shown} names local or user Claude settings, which a session may not change`);
  }
  // A path into an agent's own checkout is read from inside it, as classifyPath does,
  // unless the text climbs: nothing here has resolved a "..".
  if (!text.includes('..')) text = text.replace(IN_CHECKOUT, '$1');
  if (!PROTECTED_NAME.test(text)) return null;
  if (LAB_WORK.test(text)) {
    return active.has('G8') ? deny('G8', `${shown} names lab state: only the lab scripts write it`) : null;
  }
  if (LAB_TMP_ONLY.test(text) && !PROTECTED_NAME.test(text.replace(LAB_TMP_ONLY, ''))) return null;
  if (active.has('G7') && !context.approvals?.gateChange) {
    return denyGateFile(`${shown} names a kit, workflow or Claude settings file`, context);
  }
  return null;
}

// The folders a command may read its paths from, each as the steps that lead there: the
// session's own, and the one the `cd` commands earlier in the same line moved to. The
// guard does not model which of those are still in effect (a subshell ends its own), so
// a path is checked both ways.
const shellFolders = (context) => (context.dirs?.length > 0 ? [[], context.dirs] : [[]]);

// For a command that is denied only over a whole checkout, the folder it most likely runs
// in: `cd vendor && tar xf k.tar` is everyday work, and checking the start too would stop it.
const likelyFolder = (context) => [context.dirs ?? []];

// Git reads its paths from the folder its -C options name, or from its --work-tree. A
// name the guard cannot read counts as no move, as it does for `cd`.
function gitFolders(spec, context, starts = shellFolders(context)) {
  const readable = (dir) => dir !== undefined && !SPECIAL.test(dir);
  const folders = starts.map((dirs) => [...dirs, ...(spec?.dirs ?? []).filter(readable)]);
  return readable(spec?.workTree) ? [...folders, ...folders.map((dirs) => [...dirs, spec.workTree])] : folders;
}

const resolutions = (target, folders, context) => folders.map((dirs) => context.resolvePath(target, dirs));

// What a shell's braces stand for: `a{b,c}` is `ab` and `ac`. Null when there are too many.
function expandBraces(text, limit = 64) {
  const done = [];
  const queue = [text];
  while (queue.length > 0) {
    const next = queue.pop();
    const m = /^([\s\S]*?)\{([^{}]*,[^{}]*)\}([\s\S]*)$/.exec(next);
    if (m) queue.push(...m[2].split(',').map((choice) => `${m[1]}${choice}${m[3]}`));
    else done.push(next);
    if (queue.length + done.length > limit) return null;
  }
  return done;
}

// A part of a path such as `.?`, `.*` or `.[.]`, which some shells expand to ".." too.
const CAN_CLIMB = /^\.(?:[*?]|\[[^\]]*\])+$/;

// The path a target with a wildcard or a variable starts from: everything up to the part
// that cannot be read, which "x" stands in for. Null when it starts with a variable.
function knownStart(target) {
  const climbed = target.split(/([/\\]+)/).map((part) => (CAN_CLIMB.test(part) ? '..' : part)).join('');
  const at = climbed.search(SPECIAL);
  if (at < 0) return climbed;
  if (at === 0 && /[$%`]/.test(climbed[0])) return null;
  return `${climbed.slice(0, at).replace(/[^/\\]*$/, '')}x`;
}

// The denial for a write to `target`, read from any of `folders`, or null.
function classifyTarget(target, folders, active, context) {
  if (target === undefined || target === '') return null;
  const choices = expandBraces(target);
  if (choices === null) return deny('guard', `cannot resolve the path ${target.slice(0, 80)}`);
  return strictest(choices.map((choice) => classifyOne(choice, folders, active, context)));
}

function classifyOne(shown, folders, active, context) {
  const target = shown.replace(TEMP_FOLDER, '/tmp');
  if (target === '') return null;
  if (!SPECIAL.test(target)) return classifyPlain(target, shown, folders, active, context);
  // From inside .claude/worktrees/<name>, `../../settings.*` names nothing protected.
  const start = knownStart(target);
  const known = start === null ? null : classifyPlain(start, target, folders, active, context);
  return strictest([classifyUnplaced(target, start, folders, active, context), classifyMention(target, target, active, context), known]);
}

// `gate change` holds for the session's own checkout. A protected name that comes after a
// part the guard cannot read, as in `$DIR/.github/x.yml`, may lie in another one, or outside
// of any: the reply would change nothing, so it is not offered.
function classifyUnplaced(target, start, folders, active, context) {
  if (classifyMention(target, target, active, { ...context, approvals: undefined })?.rule !== 'G7') return null;
  if (start !== null) {
    if (PROTECTED_NAME.test(start)) return null;
    try {
      if (resolutions(start, folders, context).some(({ repo }) => repo !== null)) return null;
    } catch {
      // classifyPlain() has denied it
    }
  }
  return deny('G7', `the guard cannot see where ${target} is, and it may be a kit, workflow or Claude settings file: write the path without variables or wildcards`);
}

function classifyPlain(target, shown, folders, active, context) {
  let resolved;
  try {
    resolved = resolutions(target, folders, context);
  } catch {
    return deny('guard', `cannot resolve the path ${shown}`);
  }
  return strictest(resolved.map((one) => classifyPath(one, shown, active, context)));
}

// Some commands name no files the guard could judge: `patch` and `git apply`, and one that
// unpacks an archive or another commit over a whole checkout. Running one needs Connor's
// word, and that word does not reach into another checkout.
//   what       what the guard cannot see
//   name       the command, as the denial names it
//   topOnly    true to judge only a target that is the top folder of a checkout
function classifyUnseen({ what, name, targets, topOnly = false }, folders, context) {
  let places;
  try {
    places = targets.filter((target) => !SPECIAL.test(target)).flatMap((target) => resolutions(target, folders, context)).flatMap(placesOf);
  } catch {
    return deny('guard', `cannot resolve the folder \`${name}\` runs in`);
  }
  if (topOnly) places = places.filter((place) => place.path === '');
  if (topOnly && places.length === 0) return null;
  if (places.some((place) => place.folder !== null)) return deny('G7', `${what}, so \`${name}\` may not run in another checkout of this repository`);
  if (context.approvals?.gateChange) return null;
  if (context.changeOpen === false) return deny('G7', `${what}, so \`${name}\` may not run here: ${topOnly ? 'name the folders or files it should write' : 'make the edits with Edit or Write'}`);
  return denyUntil('G7', `${what}: \`${name}\` needs \`gate change\``, 'gate change');
}

const PATCH = 'the guard cannot see which files a patch changes';

// The folder an archive tool unpacks into, or null when the command only lists or packs.
function unpacksInto(program, args) {
  const valueOf = (pattern) => {
    for (const [i, arg] of args.entries()) {
      const m = pattern.exec(arg);
      if (m) return m[1] || args[i + 1];
    }
    return undefined;
  };
  if (program === 'tar' || program === 'bsdtar') {
    const extracts = /^[A-Za-z]*x/.test(args[0] ?? '') || args.some((arg) => /^-[A-Za-z]*x/.test(arg) || isOption(arg, '--extract') || arg === '--get');
    return extracts ? (valueOf(/^(?:-[A-Za-z]*C|--directory=?)(.*)$/) ?? '.') : null;
  }
  if (program === 'unzip') return args.some((arg) => /^-[A-Za-z]*[lptvzZ]/.test(arg)) ? null : (valueOf(/^-[A-Za-z]*d(.*)$/) ?? '.');
  if (program === 'expand-archive') return valueOf(/^-d[a-z]*(?::(.*))?$/i) ?? args.filter((arg) => !arg.startsWith('-'))[1] ?? null; // its default is a new folder
  return /^[xe]$/.test(args.find((arg) => !arg.startsWith('-')) ?? '') ? (valueOf(/^-o(.+)$/) ?? '.') : null;
}

// The paths of a `git checkout` or `git restore` that brings files in from another commit.
// Without one, or from HEAD, these only undo what is not committed.
function fromAnotherCommit(sub, rest) {
  const dashes = rest.indexOf('--');
  const before = plainArgs(dashes >= 0 ? rest.slice(0, dashes) : rest);
  const after = dashes >= 0 ? plainArgs(rest.slice(dashes + 1)) : null;
  if (sub === 'checkout' && ['HEAD', '@'].includes(before[0])) return [];
  // Git's own spellings of the whole tree.
  const whole = (path) => (/^:(\/|\(top\))\.?$|^(\.\/)?\*+$/.test(path) ? '.' : path);
  if (sub === 'checkout') return (after === null ? before.slice(1) : before.length > 0 ? after : []).map(whole);
  if (sub === 'restore' && rest.some((arg) => /^-[A-Za-z]*s/.test(arg) || isOption(arg, '--source'))) return [...before, ...(after ?? [])].map(whole);
  return [];
}

const CHANGES_DIR = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);

// The folder a `cd`-like command moves to, or null.
export function changedDir(program, args) {
  if (!CHANGES_DIR.has(program)) return null;
  const dir = plainArgs(args)[0];
  return dir === undefined || SPECIAL.test(dir) ? null : dir;
}

// PowerShell reads `a, b` as one list, whatever spaces stand in it.
function joinLists(args) {
  const joined = [];
  for (const arg of args) {
    if (joined.at(-1)?.endsWith(',') || (arg.startsWith(',') && joined.length > 0)) joined.push(joined.pop() + arg);
    else joined.push(arg);
  }
  return joined;
}

// Where a program that copies writes. In a folder, that is the place its sources get there:
// `cp ../other/CLAUDE.md .` writes ./CLAUDE.md. A program that moves changes its sources too.
function copyTargets(program, args, dialect) {
  const windows = dialect === 'cmd' || program === 'xcopy' || program === 'robocopy';
  let sources = [];
  let into;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const folder =
      dialect === 'powershell' ? /^-des[a-z]*(?::(.*))?$/i.exec(arg) : program === 'rsync' ? null : /^(?:--target[a-z-]*(?:=(.*))?|-[a-zA-Z]*?t(.*))$/s.exec(arg);
    if (folder) into = folder[1] || folder[2] || args[(i += 1)];
    else if ((dialect === 'powershell' ? CMDLET_VALUES : COPY_VALUES).test(arg)) i += 1;
    else if (!windows || !/^\/{1,2}[a-z][\w:+-]*$/i.test(arg)) sources.push(...plainArgs([arg]));
  }
  into ??= sources.length < 2 ? '.' : program === 'robocopy' ? sources.splice(1, 1)[0] : sources.pop();
  if (dialect === 'powershell') sources = sources.flatMap((source) => source.split(','));
  const moves = MOVERS.has(program) || args.some((arg) => /^(\/{1,2}move?|--remove-source-files)$/i.test(arg));
  // With an ending, the target is a file, which takes one source under its own name.
  const isFile = sources.length === 1 && /[^\\/.][^\\/]*\.\w+$/.test(into);
  const names = sources
    .filter((source) => program !== 'rsync' || !source.endsWith('/')) // rsync copies what is in `src/`
    .map((source) => source.replace(/[\\/]+$/, '').split(/[\\/]/).pop())
    .filter((name) => !/^\.{0,2}$/.test(name));
  return [into, ...(isFile ? [] : names.map((name) => `${into.replace(/[\\/]+$/, '')}/${name}`)), ...(moves ? sources : [])];
}

// The files among the words of `sed`: its script is none.
function sedFiles(args) {
  const files = [];
  let given = false; // the script, by an option
  for (let i = 0; i < args.length; i += 1) {
    if (/^(-[a-zA-Z]*[ef]|--expression|--file)$/.test(args[i])) {
      given = true;
      i += 1;
    } else if (/^--(expression|file)=/.test(args[i])) given = true;
    else if (args[i] !== '' && !args[i].startsWith('-')) files.push(args[i]);
  }
  return given ? files : files.slice(1);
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

// Where an archive tool or patch may write: every plain argument, the value of each option
// and the current folder. The guard cannot see inside an archive, so a folder stands for
// everything unpacked into it.
function folderTargets(program, args) {
  const targets = [...plainArgs(args), '.'];
  const letters = own(ATTACHED_VALUE, program);
  const attached = letters ? new RegExp(`^-[A-Za-z]*[${letters}](.+)$`) : null;
  for (const arg of args) {
    const value = /^--[A-Za-z-]+=(.+)$/.exec(arg) ?? (arg.startsWith('--') ? null : attached?.exec(arg));
    if (value) targets.push(value[1]);
  }
  return targets;
}

// Where a download tool may write: the value of each output option and, when the file is
// named after the URL, that name in the current folder.
function downloadTargets(program, args) {
  const targets = [];
  const spec = own(DOWNLOAD_OUTPUTS, program);
  const short = spec ? new RegExp(`^-[A-Za-z#]*?[${spec.short}](.*)$`) : null;
  args.forEach((arg, i) => {
    const long = /^--([A-Za-z-]+)(?:=(.*))?$/.exec(arg);
    const cmdlet = /^-([A-Za-z]+)(?::(.*))?$/.exec(arg);
    const cluster = arg.startsWith('--') ? null : short?.exec(arg);
    if (long) {
      if (spec?.long.includes(long[1].toLowerCase())) targets.push(long[2] ?? args[i + 1]);
    } else if (cmdlet && CMDLET_OUTPUTS.some((name) => name.startsWith(cmdlet[1].toLowerCase()))) {
      targets.push(cmdlet[2] ?? args[i + 1]);
    } else if (cluster) {
      targets.push(cluster[1] === '' ? args[i + 1] : cluster[1]);
    }
  });
  if (program === 'start-bitstransfer') targets.push(...plainArgs(args)); // <from> <to>, by their place
  const remoteName =
    program === 'wget'
      ? !args.some((arg) => /^(-[A-Za-z]*O|--output-document)/.test(arg))
      : program === 'curl' && args.some((arg) => /^(-[A-Za-z]*O|--remote-name)/.test(arg));
  if (remoteName) {
    for (const url of args.filter((arg) => URL_ARG.test(arg))) {
      const name = url.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop();
      if (name) targets.push(name);
    }
  }
  return targets.filter((target) => target !== undefined && !URL_ARG.test(target));
}

const HOOKS_BY_HAND = 'lab hooks are run by Claude Code, never by hand';
const LINK = 'creating a link is not allowed: it can give a protected file another name';

// True when a word names a script in .lab/hooks/.
function isHook(word, folders, context) {
  if (SPECIAL.test(word)) return /\.lab[/\\]+hooks[/\\]/i.test(word);
  try {
    return resolutions(word, folders, context).flatMap(placesOf).some((place) => isUnder(place.path, '.lab/hooks'));
  } catch {
    return false; // not a path
  }
}

// The files that the redirects of one simple command write.
export function checkOutputs(files, active, context) {
  if (!active.has('G7') && !active.has('G8') && !active.has('G9')) return null;
  return strictest(files.map((file) => classifyTarget(file, shellFolders(context), active, context)));
}

// command: {program, args, tokens, gitSpec} for one simple command, where tokens are the
// words after any env prefix, and `gitSpec` holds the folders a git command names
// ({dirs, workTree}).
export function checkWrites(command, active, context) {
  if (!active.has('G7') && !active.has('G8') && !active.has('G9')) return null;
  const { program, tokens, gitSpec } = command;
  const powershell = context.dialect === 'powershell';
  const args = powershell ? joinLists(command.args) : command.args;

  // Links: a link can make a protected file reachable under an innocent name.
  const itemType = args.findIndex((arg) => /^-(itemtype|type)$/i.test(arg));
  const newItemLink =
    (program === 'new-item' || program === 'ni') &&
    args.some((arg, i) => (i === itemType + 1 && itemType >= 0 ? /^(symboliclink|junction|hardlink)$/i.test(arg) : /^-(itemtype|type):(symboliclink|junction|hardlink)$/i.test(arg)));
  const copyLink = program === 'cp' && !powershell && args.some((arg) => /^-[a-zA-Z]*[sl]/.test(arg) || isOption(arg, '--symbolic-link') || isOption(arg, '--link'));
  if (active.has('G7') && (LINKERS.has(program) || args.includes('mklink') || newItemLink || copyLink)) {
    return deny('G7', LINK);
  }

  const folders = shellFolders(context);
  const targets = [];
  const denials = [];
  if (WRITERS.has(program)) targets.push(...plainArgs(args).flatMap((arg) => (powershell ? arg.split(',') : [arg])));
  if (COPIERS.has(program) || MOVERS.has(program)) targets.push(...copyTargets(program, args, context.dialect));
  if (args.some((arg) => own(IN_PLACE, program)?.test(arg))) targets.push(...(program === 'sed' ? sedFiles(args) : plainArgs(args)));
  if (DOWNLOADERS.has(program)) targets.push(...downloadTargets(program, args));
  if (EXTRACTORS.has(program)) {
    targets.push(...folderTargets(program, args));
    const into = unpacksInto(program, args);
    if (into && active.has('G7')) denials.push(classifyUnseen({ what: 'the guard cannot see which files an archive holds', name: `${program} into the top folder`, targets: [into], topOnly: true }, likelyFolder(context), context));
  }
  if (program === 'patch' && active.has('G7')) denials.push(classifyUnseen({ what: PATCH, name: 'patch', targets: folderTargets(program, args) }, folders, context));
  if (program === 'git') {
    const gitDirs = gitFolders(gitSpec, context);
    const sub = args.find((arg) => GIT_PATH_WRITERS.has(arg) || arg === 'apply');
    if (sub === 'apply' && active.has('G7')) denials.push(classifyUnseen({ what: PATCH, name: 'git apply', targets: ['.'] }, gitDirs, context));
    if (sub !== undefined && sub !== 'apply') {
      const rest = args.slice(args.indexOf(sub) + 1);
      const dashes = rest.indexOf('--');
      const paths = plainArgs(dashes >= 0 ? rest.slice(dashes + 1) : rest);
      denials.push(...paths.map((target) => classifyTarget(target, gitDirs, active, context)));
      if (active.has('G7')) denials.push(classifyUnseen({ what: 'this puts back every file from another commit, the protected ones too', name: `git ${sub} on the top folder`, targets: fromAnotherCommit(sub, rest), topOnly: true }, gitFolders(gitSpec, context, likelyFolder(context)), context));
    }
  }
  denials.push(...targets.map((target) => classifyTarget(target, folders, active, context)));
  const denial = strictest(denials);
  if (denial) return denial;

  // A hook run by hand could record a reply or a review that never happened. The words after
  // a script's name are only that script's.
  if (active.has('G8')) {
    const runs = RUNTIMES.has(program) ? plainArgs(scriptWords(program, args)) : [];
    if ([tokens[0], ...runs].some((word) => isHook(word, folders, context))) return deny('G8', HOOKS_BY_HAND);
  }
  return null;
}

// Code in a language the guard does not read: naming a protected path is enough.
export function checkCode(text, active, context) {
  if (active.has('G8') && /\.lab[/\\]+hooks[/\\]/i.test(text)) {
    return deny('G8', HOOKS_BY_HAND);
  }
  return classifyMention(text, 'this inline code', active, context);
}

// What a script for node or python does to files, as readScript() in guard-scripts.mjs
// tells it.
export function checkScriptFiles({ writes, unread, texts, links, loads }, active, context) {
  const folders = shellFolders(context);
  if (active.has('G8') && loads.some((name) => /hooks/i.test(name) && isHook(name, folders, context))) return deny('G8', HOOKS_BY_HAND);
  if (active.has('G7') && links) return deny('G7', LINK);
  const denied = (file) =>
    LOCAL_SETTINGS.test(file) ? classifyMention(file, `${file}, which this script writes,`, active, context) : classifyTarget(file, folders, active, context);
  const denial = strictest([...new Set(writes)].map(denied));
  if (denial || !unread) return denial;
  // It writes a file whose name cannot be told: each path that it names may be that one. A
  // folder's bare name is not counted, as it stands in many a list of folders to skip.
  const named = new Set(texts.filter((text) => /^[^\s]*[./\\][^\s]*$/.test(text) && !/^(\.[/\\])?\.(git|lab|claude|github)[/\\]?$/.test(text)));
  const possible = strictest([...named].map(denied));
  return possible && { ...possible, reason: `${possible.reason} (this script writes a file whose name the guard cannot tell, so every path in it counts)` };
}

// A PowerShell command line that calls .NET directly, such as
// [IO.File]::WriteAllText('.lab/rules.json', ...), is checked as a whole.
export function checkDotNet(commandText, active, context) {
  if (!active.has('G7') && !active.has('G8') && !active.has('G9')) return null;
  return /\]::/.test(commandText) ? checkCode(commandText, active, context) : null;
}
