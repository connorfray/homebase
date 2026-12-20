// Small helpers shared by the guard's rule modules.

export const deny = (rule, reason) => ({ decision: 'deny', rule, reason });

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
