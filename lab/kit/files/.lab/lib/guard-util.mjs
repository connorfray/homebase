// Small helpers shared by the guard's rule modules.

export const deny = (rule, reason) => ({ decision: 'deny', rule, reason });

// A denial that Connor can lift by typing `reply`: the guard hook then offers it to him.
export const denyUntil = (rule, reason, reply) => ({ ...deny(rule, reason), reply });

// Of several denials (or nulls), the one to report: one that no reply lifts comes first,
// so Connor is never asked for a reply that changes nothing. Null when none is a denial.
export const strictest = (denials) => denials.find((d) => d && !d.reply) ?? denials.find(Boolean) ?? null;

export function programName(token) {
  return token
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|com)$/, '');
}

// True when `arg` is the long option `full` or an abbreviation git would accept for it.
export function isOption(arg, full) {
  const name = arg.split('=')[0];
  return name.length >= 4 && name.startsWith('--') && full.startsWith(name);
}

// Arguments before a bare "--", which ends option reading.
export function beforeDashes(args) {
  const at = args.indexOf('--');
  return at < 0 ? args : args.slice(0, at);
}

// True when a short-option cluster such as -anm holds `flag`. `valueFlags` take a value:
// the rest of their cluster, or else the next argument. `attachedFlags` take one only
// when it is attached. Values are skipped, so `-m "-n"` is a message, not a flag.
export function hasShortFlag(args, flag, valueFlags, attachedFlags = []) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!/^-[A-Za-z0-9]/.test(arg)) continue;
    const cluster = arg.slice(1);
    for (let n = 0; n < cluster.length; n += 1) {
      const ch = cluster[n];
      if (ch === flag) return true;
      if (attachedFlags.includes(ch)) break;
      if (valueFlags.includes(ch)) {
        if (n === cluster.length - 1) i += 1;
        break;
      }
    }
  }
  return false;
}

// The entry of a table for a word from outside: `constructor` and its like, which every
// object has, are no entries.
export const own = (table, key) => (key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined);

// Reads a program's own words off the front of `args`, up to the command behind them.
//   values  its options that take the next word, unless that is an option too
//   lines   its options whose value is a command line
//   words   how many words of its own come before the command
//   given   what a flag may be given as a word too, such as `--yes true`
// Returns the words after them as `rest`, its own words among them that are no options as
// `skipped`, and the command lines among them as `lines`. An option not listed counts as one
// without a value: its value is then taken for the command, behind which the guard still
// looks.
export function afterOwnWords(args, { values = [], lines: lineOptions = [], words = 0, given }) {
  const lines = [];
  const skipped = [];
  let left = words;
  let i = 0;
  for (; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) {
      if (left === 0) break;
      left -= 1;
      skipped.push(arg);
      continue;
    }
    const [name, inline] = arg.startsWith('--') && arg.includes('=') ? arg.split(/=(.*)/s) : [arg];
    const next = args[i + 1] ?? '';
    const attached = lineOptions.find((option) => /^-\w$/.test(option) && arg.startsWith(option) && arg !== option);
    if (attached) lines.push(arg.slice(2));
    else if (lineOptions.includes(name)) lines.push(inline ?? args[(i += 1)] ?? '');
    else if (inline === undefined && ((values.includes(name) && !next.startsWith('-')) || given?.test(next))) i += 1;
  }
  return { rest: args.slice(i), skipped, lines };
}
