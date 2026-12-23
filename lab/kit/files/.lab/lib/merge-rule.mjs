// Whether a lab change merges by itself (PROTOCOL.md section 0, "Automation").
//
// Connor's part is what he types in the session. A stop he answered there was his look at the
// change, so it does not come back as a second one on GitHub. What is left is a change he was
// never asked about, or one he stopped: the script then asks once, and he types the reply.

import { doorGlobs } from './brief.mjs';
import { changedFiles, showFile, tryGit } from './git.mjs';
import { firstPathMatch } from './glob.mjs';
import { isGatePath } from './guard-files.mjs';
import { isDestructive, isMigration } from './migrations.mjs';

const shown = (paths) => `${paths[0]}${paths.length > 1 ? ` and ${paths.length - 1} more` : ''}`;

const DOOR = 'one-way-door';
// How the state keeps a door that the brief named when he typed `go`.
export const doorDecision = (path) => ({ question: 'Go through this one-way door?', choice: path, class: DOOR, by: 'connor' });

// The one-way doors among the paths of a change, as a map from the kind of door to a path: the
// project's pattern that the path matches, or a migration that drops, renames or empties
// something, each of which is a door of its own.
function doorsOf({ root, project, paths, commit }) {
  const doors = new Map();
  for (const path of paths) {
    const kind = firstPathMatch(doorGlobs(project), path) ?? (isMigration(path) && isDestructive(showFile(root, commit, path) ?? '') ? path : undefined);
    if (kind !== undefined && !doors.has(kind)) doors.set(kind, path);
  }
  return doors;
}

// The commit this branch was at when he typed a reply, or null when it has none that old.
const commitAt = (root, at) => tryGit(['rev-list', '-1', '--first-parent', `--min-age=${Math.floor(Date.parse(at) / 1000)}`, 'HEAD'], { cwd: root })?.trim() || null;

// The doors he was not asked about. His `go` was for those the brief named, and his `merge` for
// those the change went through when he typed it.
function unaskedDoors({ root, state, project, paths }) {
  const doors = doorsOf({ root, project, paths, commit: 'HEAD' });
  for (const decision of state.decisions) {
    if (decision.class === DOOR) doors.delete(firstPathMatch(doorGlobs(project), decision.choice));
  }
  const merge = state.approvals.findLast((approval) => approval.kind === 'merge');
  const then = merge && commitAt(root, merge.at);
  if (then) {
    const before = changedFiles(root, state.base, then).map((file) => file.path);
    for (const kind of doorsOf({ root, project, paths: before, commit: then }).keys()) doors.delete(kind);
  }
  return [...doors.values()];
}

// Returns {auto: true}, or {auto: false, why, reply}: why the change needs his word first, and
// which one. `merge` does not stand in for `gate change`, which the gate on GitHub looks for.
//   approvals  his replies in this change, oldest first
//   paths      every path the change touches
//   doors      the one-way doors among them that he was not asked about
export function mergeRule({ approvals, project, lane, paths, doors }) {
  const typed = (kind) => approvals.some((approval) => approval.kind === kind);
  const gated = paths.filter(isGatePath);
  if (gated.length > 0 && !typed('gate change')) {
    return { auto: false, reply: 'gate change', why: `it changes lab, CI or Claude settings files, and he was not asked (${shown(gated)})` };
  }
  // The brief asks him before the build when it predicts a one-way door. This is one that it
  // did not see coming, or that came after his answer.
  if (lane === 'critical' && doors.length > 0) {
    return { auto: false, reply: 'merge', why: `it goes through a one-way door that he was not asked about (${shown(doors)})` };
  }
  // A project on trial: no reviewer has read the change, or the gate only reports.
  if ((project.reviews === 'off' || project.gateMode === 'observe') && !['docs', 'quick'].includes(lane) && !typed('merge')) {
    return { auto: false, reply: 'merge', why: `the lab is on trial here (${project.reviews === 'off' ? 'reviews are off' : 'the gate only observes'}), and this is a ${lane} change` };
  }
  // `stop` holds until he types a reply that goes on. A lane only tightens, so it is none.
  if (approvals.findLast((approval) => approval.kind !== 'lane')?.kind === 'stop') return { auto: false, reply: 'merge', why: 'he typed `stop`' };
  return { auto: true };
}

// The rule for the change on the current branch, as it is committed.
export function ruleFor({ root, state, project }) {
  const paths = changedFiles(root, state.base, 'HEAD').map((file) => file.path);
  return mergeRule({ approvals: state.approvals, project, lane: state.lane.effective, paths, doors: unaskedDoors({ root, state, project, paths }) });
}
