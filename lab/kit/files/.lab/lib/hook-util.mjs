// Helpers shared by the kit's hook scripts.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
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

// The CLI version, from the transcript (its lines carry it). "unknown" when it cannot be
// read: the canary is still written, and `lab start` then refuses to count it.
export function cliVersion(transcriptPath) {
  try {
    for (const line of readFileSync(transcriptPath, 'utf8').split('\n', 50)) {
      const version = line && JSON.parse(line).version;
      if (typeof version === 'string') return version;
    }
  } catch {
    // no transcript yet, or not readable
  }
  return 'unknown';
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
