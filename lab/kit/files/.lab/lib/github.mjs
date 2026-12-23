// GitHub access for the lab's scripts, through `gh api` REST calls only: they work on the
// laptop and in cloud sessions, where the proxy rejects GraphQL (PROTOCOL.md section 4).
// The token comes from the environment (GH_TOKEN in CI, the gh login on the laptop).

import { execFileSync } from 'node:child_process';

import { MERGE_TARGETS } from './merge.mjs';
import { digestText } from './receipt.mjs';
import { assertValid } from './schema.mjs';

// Where the kit is released from.
export const KIT_REPO = 'connorfray/homebase';
// The lab's own two checks. A change merges by itself only behind both.
export const LAB_CHECKS = ['lab-checks', 'lab-gate'];
const IN_CLOUD = process.env.CLAUDE_CODE_REMOTE === 'true';

function gh(args, { input } = {}) {
  return execFileSync('gh', ['api', ...args], {
    encoding: 'utf8',
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

// Runs one GitHub step that may be refused: GitHub refuses auto-merge where the repository
// or the PR does not allow it, and a merge while something it needs is missing. The branch
// is pushed by then, so the caller goes on and says what is left.
// Returns null when the step worked, else the reason on one line.
export function refusal(step) {
  try {
    step();
    return null;
  } catch (error) {
    const text = String(error?.stderr ?? '').trim() || String(error?.message ?? error);
    const line = text.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? 'no reason given';
    return line.slice(0, 160);
  }
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const getJson = (path) => JSON.parse(gh([path]));
// Every page of a list endpoint, as one array.
const getAll = (path) => JSON.parse(gh(['--paginate', '--slurp', path])).flat();

// Opens the PR of a branch, or brings the one that is there up to date and takes it out of
// draft. Returns {pr, notReady}: why it is still a draft, or null.
export function openPr({ api, branch, title, body }) {
  const pr = api.findPr(branch);
  if (pr === null) return { pr: api.createPr({ title, body, head: branch, draft: false }), notReady: null };
  api.updateBody(pr.number, body);
  return { pr, notReady: pr.draft ? refusal(() => api.markReady(pr.number)) : null };
}

// A pull request, as the lab's scripts use it.
const prOf = (pr) => ({
  number: pr.number,
  url: pr.html_url,
  draft: pr.draft === true,
  headRef: pr.head?.ref ?? '',
  headSha: pr.head?.sha ?? '',
  body: pr.body ?? '',
  merged: pr.merged === true || Boolean(pr.merged_at),
  state: pr.state ?? 'open',
  endedAt: pr.merged_at ?? pr.closed_at ?? null,
  // Only the answer for a single PR says it.
  conflicts: pr.mergeable_state === 'dirty',
});

// The api object gate-run.mjs uses, for one repository ("owner/name").
export function githubApi(repo, { releaseSchema } = {}) {
  return {
    getPr(number) {
      const pr = getJson(`repos/${repo}/pulls/${number}`);
      return {
        headSha: pr.head.sha,
        title: pr.title ?? '',
        body: pr.body ?? '',
        authorLogin: pr.user?.login ?? '',
        authorType: pr.user?.type ?? '',
      };
    },
    labelsEver(number) {
      return getAll(`repos/${repo}/issues/${number}/timeline?per_page=100`)
        .filter((event) => event.event === 'labeled' && typeof event.label?.name === 'string')
        .map((event) => event.label.name);
    },
    comments(number) {
      return getAll(`repos/${repo}/issues/${number}/comments?per_page=100`).map((comment) => ({
        id: comment.id,
        body: comment.body ?? '',
        authorLogin: comment.user?.login ?? '',
        authorAssociation: comment.author_association ?? '',
      }));
    },
    upsertGateComment(number, existingId, body) {
      const input = JSON.stringify({ body });
      if (existingId === null) gh(['--method', 'POST', `repos/${repo}/issues/${number}/comments`, '--input', '-'], { input });
      else gh(['--method', 'PATCH', `repos/${repo}/issues/comments/${existingId}`, '--input', '-'], { input });
    },
    // The open PR for a branch of this repository, or null.
    findPr(branch) {
      const owner = repo.split('/')[0];
      const [pr] = getJson(`repos/${repo}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`);
      return pr ? prOf(pr) : null;
    },
    // The newest PR from a branch of this repository, open or not, or null. GitHub still
    // lists a merged PR here after it has deleted the branch.
    lastPr(branch) {
      const owner = repo.split('/')[0];
      const head = `${owner}:${encodeURIComponent(branch)}`;
      const [pr] = getJson(`repos/${repo}/pulls?state=all&head=${head}&sort=created&direction=desc&per_page=1`);
      return pr ? prOf(pr) : null;
    },
    getPrByNumber(number) {
      try {
        let pr = getJson(`repos/${repo}/pulls/${number}`);
        // GitHub starts to work out whether a PR conflicts with main when it is asked.
        for (let tries = 0; pr.mergeable_state === 'unknown' && pr.state === 'open' && tries < 3; tries += 1) {
          pause(1000);
          pr = getJson(`repos/${repo}/pulls/${number}`);
        }
        return prOf(pr);
      } catch {
        return null;
      }
    },
    // A PR that is ready is opened ready: its checks start once, and no second step can fail.
    createPr({ title, body, head, draft }) {
      const input = JSON.stringify({ title, body, head, base: 'main', draft });
      const pr = JSON.parse(gh(['--method', 'POST', `repos/${repo}/pulls`, '--input', '-'], { input }));
      return { number: pr.number, url: pr.html_url, draft };
    },
    updateBody(number, body) {
      gh(['--method', 'PATCH', `repos/${repo}/pulls/${number}`, '--input', '-'], { input: JSON.stringify({ body }) });
    },
    // Taking a PR out of draft, or back into it, and turning on auto-merge have no REST route at
    // GitHub, so the gh commands do them with GraphQL. The proxy of a cloud session rejects
    // GraphQL, and has a route of its own for each. Each may throw: callers run them through
    // refusal().
    markReady(number) {
      if (IN_CLOUD) gh(['--method', 'POST', `repos/${repo}/pulls/${number}/ccr/ready_for_review`]);
      else execFileSync('gh', ['pr', 'ready', String(number), '--repo', repo], { stdio: ['ignore', 'pipe', 'pipe'] });
    },
    // Makes a PR a draft again, which GitHub does not merge.
    markDraft(number) {
      if (IN_CLOUD) gh(['--method', 'POST', `repos/${repo}/pulls/${number}/ccr/convert_to_draft`]);
      else execFileSync('gh', ['pr', 'ready', String(number), '--undo', '--repo', repo], { stdio: ['ignore', 'pipe', 'pipe'] });
    },
    // Only where main requires the lab's checks and the project's own. GitHub waits for no other
    // one, and without any `gh pr merge --auto` merges at once.
    enableAutoMerge(number, projectChecks = []) {
      const required = this.requiredChecks();
      const missing = [...LAB_CHECKS, ...projectChecks].filter((name) => !required.includes(name));
      if (missing.length > 0) throw new Error(`main does not require ${missing.join(' and ')}`);
      if (IN_CLOUD) gh(['--method', 'PUT', `repos/${repo}/pulls/${number}/ccr/auto_merge`, '-f', 'merge_method=squash']);
      else execFileSync('gh', ['pr', 'merge', String(number), '--auto', '--squash', '--repo', repo], { stdio: ['ignore', 'pipe', 'pipe'] });
    },
    // The checks main requires before a merge, by name.
    requiredChecks() {
      return getJson(`repos/${repo}/rules/branches/main`)
        .filter((rule) => rule.type === 'required_status_checks')
        .flatMap((rule) => rule.parameters.required_status_checks.map((check) => check.context));
    },
    // Merges a PR at the head that was checked. GitHub refuses when the head has moved, when a
    // required check is missing, and when the PR conflicts with main.
    merge(number, headSha) {
      gh(['--method', 'PUT', `repos/${repo}/pulls/${number}/merge`, '-f', 'merge_method=squash', '-f', `sha=${headSha}`]);
    },
    // The sticky review record: the owner's comment that holds one is updated, or a new
    // comment is posted.
    upsertReviewRecord(number, body) {
      const mine = getAll(`repos/${repo}/issues/${number}/comments?per_page=100`).find(
        (comment) => comment.author_association === 'OWNER' && (comment.body ?? '').includes('<!-- lab-review:v1 '),
      );
      const input = JSON.stringify({ body });
      if (mine) gh(['--method', 'PATCH', `repos/${repo}/issues/comments/${mine.id}`, '--input', '-'], { input });
      else gh(['--method', 'POST', `repos/${repo}/issues/${number}/comments`, '--input', '-'], { input });
    },
    // Removes the label if it is there, then adds it: the `labeled` event re-runs the gate.
    relabel(number, label) {
      try {
        gh(['--method', 'DELETE', `repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`]);
      } catch {
        // it was not there
      }
      gh(['--method', 'POST', `repos/${repo}/issues/${number}/labels`, '--input', '-'], { input: JSON.stringify({ labels: [label] }) });
    },
    // The PR that merged a commit, or null.
    prForCommit(sha) {
      const [pr] = getJson(`repos/${repo}/commits/${sha}/pulls`);
      return pr ? pr.number : null;
    },
    // The workflow runs for a commit: [{id, name, event, status, conclusion, attempt}]. Read
    // through the Actions API, which a fine-grained token can call (the Checks API it cannot).
    mainRuns(sha) {
      const page = getJson(`repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`);
      return (page.workflow_runs ?? []).map((run) => ({ id: run.id, name: run.name ?? '', event: run.event, status: run.status, conclusion: run.conclusion, attempt: run.run_attempt }));
    },
    // Starts a run's failed jobs again, with the jobs that need them, at the same commit.
    rerunFailed(id) {
      gh(['--method', 'POST', `repos/${repo}/actions/runs/${id}/rerun-failed-jobs`]);
    },
    // A branch's workflow runs, newest first: [{name, headSha, status, conclusion}].
    branchRuns(branch) {
      const page = getJson(`repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=100`);
      return (page.workflow_runs ?? []).map((run) => ({ name: run.name ?? '', headSha: run.head_sha, status: run.status, conclusion: run.conclusion }));
    },
    // The kit release at a commit of homebase, and whether that commit is merged on main.
    kitRelease(kitCommit) {
      if (!/^[0-9a-f]{40}$/.test(kitCommit)) throw new Error('the kit commit is not a full commit id');
      const compare = getJson(`repos/${KIT_REPO}/compare/main...${kitCommit}`);
      const merged = compare.status === 'behind' || compare.status === 'identical';
      const text = gh(['-H', 'Accept: application/vnd.github.raw', `repos/${KIT_REPO}/contents/lab/kit/release.json?ref=${kitCommit}`]);
      const release = JSON.parse(text);
      if (releaseSchema) assertValid(releaseSchema, release, 'release.json');
      // The merge sources at that commit, each held to the digest the release records,
      // so the gate can recompute the merged files of a kit PR.
      const mergeSources = {};
      for (const [target, digest] of Object.entries(release.merged)) {
        const name = MERGE_TARGETS[target]?.source;
        if (!name) throw new Error(`the release merges into ${target}, which this gate does not know how to merge`);
        const lab = gh(['-H', 'Accept: application/vnd.github.raw', `repos/${KIT_REPO}/contents/lab/kit/merge/${name}?ref=${kitCommit}`]);
        if (digestText(lab) !== digest) throw new Error(`lab/kit/merge/${name} at that commit does not match the release's digest`);
        mergeSources[target] = lab;
      }
      return { merged, release, mergeSources };
    },
  };
}
