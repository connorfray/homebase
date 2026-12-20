// Helpers shared by the kit's hook scripts.

import { readFileSync } from 'node:fs';

import { recordCanary } from './state.mjs';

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
