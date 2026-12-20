#!/usr/bin/env node
// The ConfigChange hook (PROTOCOL.md sections 7 and 12). Claude Code runs it when a user,
// project or local settings file or a skill changes while a session is open. Exit 2
// keeps the change from being loaded into this session, so settings that would switch
// the lab's hooks off cannot take effect mid-session.
//
// A change made on purpose (a kit update, a `gate change` PR) takes effect in the next
// session, which starts from the files as they are on disk.

import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fireCanary } from '../lib/hook-util.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

try {
  fireCanary(ROOT, 'ConfigChange', JSON.parse(readFileSync(0, 'utf8')));
} catch {
  // the block below does not depend on the input
}
process.stderr.write(
  'lab: a settings file or skill changed during this session. The change is not loaded here. ' +
    'Tell Connor: to use it, close this session and start a new one.\n',
);
process.exit(2);
