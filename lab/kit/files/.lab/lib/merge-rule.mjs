// Whether a lab change merges by itself (PROTOCOL.md section 0, "Automation").
//
// Connor's part is what he types in the session. A stop he answered there was his look at the
// change, so it does not come back as a second one on GitHub. What is left is a change he was
// never asked about: the script then asks once, before the PR, and he types the reply.

import { DEFAULT_DOOR_GLOBS } from './brief.mjs';
import { firstPathMatch } from './glob.mjs';
import { isGatePath } from './guard-files.mjs';

const shown = (paths) => `${paths[0]}${paths.length > 1 ? ` and ${paths.length - 1} more` : ''}`;

// Returns {auto: true}, or {auto: false, why, reply}: why the change needs his word first, and
// which one. `merge` does not stand in for `gate change`, which the gate on GitHub looks for.
//   approvals  his replies in this change, from the state or the receipt
//   paths      every path the change touches
export function mergeRule({ approvals, project, lane, paths }) {
  const typed = (kind) => approvals.some((approval) => approval.kind === kind);
  const gated = paths.filter(isGatePath);
  if (gated.length > 0 && !typed('gate change')) {
    return { auto: false, reply: 'gate change', why: `it changes lab, CI or Claude settings files, and he was not asked (${shown(gated)})` };
  }
  if (typed('merge')) return { auto: true };
  // The brief asks him before the build when it predicts a one-way door. This is the door
  // that the brief did not see coming.
  const doorGlobs = project.oneWayDoorGlobs?.length > 0 ? project.oneWayDoorGlobs : DEFAULT_DOOR_GLOBS;
  const doors = paths.filter((path) => firstPathMatch(doorGlobs, path));
  if (lane === 'critical' && doors.length > 0 && !typed('go')) {
    return { auto: false, reply: 'merge', why: `it goes through a one-way door the brief did not predict (${shown(doors)})` };
  }
  // A project on trial: no reviewer has read the change, or the gate only reports.
  if ((project.reviews === 'off' || project.gateMode === 'observe') && !['docs', 'quick'].includes(lane)) {
    return { auto: false, reply: 'merge', why: `the lab is on trial here (${project.reviews === 'off' ? 'reviews are off' : 'the gate only observes'}), and this is a ${lane} change` };
  }
  return { auto: true };
}
