// Helpers shared by the kit's hook scripts.

import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';

import { recordCanary } from './state.mjs';

// Whether `npm ci` should run at the start of a cloud session: packages are missing, or
// the lockfile is not the one the last install used (its sha256 is kept in `record`).
// A project without a lockfile needs none.
export function needsInstall(root, record) {
  const lockfile = join(root, 'package-lock.json');
  if (!existsSync(lockfile)) return { needed: false };
  const digest = createHash('sha256').update(readFileSync(lockfile)).digest('hex');
  const recorded = existsSync(record) ? readFileSync(record, 'utf8').trim() : null;
  return { needed: !existsSync(join(root, 'node_modules')) || recorded !== digest, digest };
}

const VERSION_TAIL = 256 * 1024;

// The last `size` bytes of a file, or null when it cannot be read.
function tailOf(path, size) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const end = fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, end));
    readSync(fd, buffer, 0, buffer.length, end - buffer.length);
    return buffer.toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The version of the newest line that names one, or null.
function newestVersion(text) {
  for (const line of text.split('\n').reverse()) {
    try {
      const { version } = JSON.parse(line);
      if (typeof version === 'string' && /^\d+\.\d+\.\d+/.test(version)) return version;
    } catch {
      // not a whole line, or not one of Claude Code's
    }
  }
  return null;
}

// The CLI version, from the transcript. Each line names the version that wrote it, so the
// newest one counts: a session that goes on after an update still has the old lines.
// "unknown" when there is none. That is normal for the first hooks of a new session, which
// fire before Claude Code has written a line; sessionVersion() in start.mjs allows for it.
export function cliVersion(transcriptPath) {
  if (typeof transcriptPath !== 'string') return 'unknown';
  const found = newestVersion(tailOf(transcriptPath, VERSION_TAIL) ?? '');
  if (found !== null) return found;
  // One very long line can fill the end of the file: look at all of it then.
  return newestVersion(tailOf(transcriptPath, Number.MAX_SAFE_INTEGER) ?? '') ?? 'unknown';
}

// Records that a hook fired in this session (PROTOCOL.md section 12, "Canaries"). The
// canary only shows that hooks are live, so a failure here never changes what the hook
// decides: `lab doctor` reports a missing canary.
export function fireCanary(root, event, input, at = new Date().toISOString()) {
  try {
    recordCanary(root, {
      event,
      cliVersion: cliVersion(input.transcript_path),
      permissionMode: typeof input.permission_mode === 'string' ? input.permission_mode : 'unknown',
      sessionId: typeof input.session_id === 'string' ? input.session_id : 'unknown',
      at,
    });
  } catch {
    // see above
  }
}
