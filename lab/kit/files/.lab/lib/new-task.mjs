// A task typed with `/lab` on a branch that already has a change (PROTOCOL.md section 4,
// "The next task"). A finished change makes room for it. One that still goes on does not:
// the script then says so, each time, until he says which goes first: `/lab-resume` for the
// change in progress. The new task is never taken for that change, and his words are kept.

import { OUTSIDE_TASK } from './outside.mjs';
import { ciStatus, prOfChange } from './resume.mjs';
import { dropPendingTask, titleOf } from './start.mjs';
import { updateState } from './state.mjs';

const card = (reason, lines) => ({ start: false, card: { lines: [`NEEDS CONNOR: ${reason}`, ...lines], stop: true } });
const START_ANYWAY = 'If he wants the new one now, without the other in it, he says so. Then run `npm run lab -- start`.';

// Decides what a new task means for the branch it was typed on.
//   state  the change on this branch
//   task   the captured task {text, waitsFor?, ...}
//   api    {findPr(branch), lastPr(branch), mainRuns(sha)}, asked only once the PR is out
// Returns {start: true, lines} when the new task may start, {start: false} when the change
// on this branch simply goes on, or {start: false, card} when Connor has to know first.
export function placeNewTask({ root, branch, state, task, api }) {
  if (state.phase === 'shipped') return { start: true, lines: [] };
  const isReview = state.task.text === OUTSIDE_TASK;
  if (isReview && state.phase === 'receipt') return { start: true, lines: [] };
  const kept = `His new task is kept: "${titleOf(task.text)}".${task.replaces === undefined ? '' : ` It takes the place of "${task.replaces}", which has not started either.`}`;

  if (state.phase === 'ci') {
    let pr;
    let ci = null;
    try {
      pr = prOfChange(api, branch);
      if (pr !== null && !pr.merged && pr.state !== 'closed') ci = ciStatus(api.mainRuns(pr.headSha));
    } catch (error) {
      return card(`GitHub could not say whether the last change is merged (${String(error.message).split('\n')[0].slice(0, 120)}).`, [
        kept,
        'He checks the connection and `gh auth status`, then types `/lab`.',
      ]);
    }
    if (pr?.merged) {
      updateState(root, branch, (s) => {
        s.phase = 'shipped';
      });
      return { start: true, lines: [`The last change is merged: ${pr.url}`] };
    }
    if (pr !== null && ci === null) return { start: true, lines: [`The last change's PR was closed without merging: ${pr.url}`] };
    // The same words again, while their PR is open: he means the change he already has.
    if (task.text === state.task.text) {
      dropPendingTask(root);
      return { start: false };
    }
    const [stand, todo] = {
      pending: ['its checks are still running', 'Once it is merged, he types `/lab`.'],
      green: ['its checks are green', 'It merges by itself if auto-merge is on, else he merges it on GitHub. Then he types `/lab`.'],
      red: [`these checks failed: ${ci?.failed.join(', ')}`, 'He types `/lab-resume` to have it fixed. Once it is merged, he types `/lab`.'],
    }[ci?.status ?? 'pending'];
    return card('the last change is not merged yet, so the new task has not started.', [
      pr === null ? 'GitHub shows no PR for the last change.' : `Last change: ${pr.url}: ${stand}.`,
      kept,
      `Recommendation: finish the last change first. ${todo}`,
      START_ANYWAY,
    ]);
  }

  // He typed `/lab-resume`: this change goes first.
  if (task.waitsFor === branch) return { start: false };
  if (task.text === state.task.text) {
    dropPendingTask(root);
    return { start: false };
  }
  return card(`${isReview ? 'a review' : 'another change'} is still in progress here, so the new task has not started.`, [
    `In progress: ${isReview ? 'the review of a PR' : `"${titleOf(state.task.text)}"`} on \`${branch}\`, step ${state.phase}.`,
    kept,
    'Recommendation: finish what is in progress first. He types `/lab-resume`, and once it is merged `/lab`.',
    START_ANYWAY,
  ]);
}
