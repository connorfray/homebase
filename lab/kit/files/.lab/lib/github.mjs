// GitHub access for the lab's scripts, through `gh api` REST calls only: they work on the
// laptop and in cloud sessions, where the proxy rejects GraphQL (PROTOCOL.md section 4).
// The token comes from the environment (GH_TOKEN in CI, the gh login on the laptop).

import { execFileSync } from 'node:child_process';

import { assertValid } from './schema.mjs';

// Where the kit is released from.
export const KIT_REPO = 'connorfray/homebase';

function gh(args, { input } = {}) {
  return execFileSync('gh', ['api', ...args], {
    encoding: 'utf8',
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

const getJson = (path) => JSON.parse(gh([path]));
// Every page of a list endpoint, as one array.
const getAll = (path) => JSON.parse(gh(['--paginate', '--slurp', path])).flat();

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
    // The workflow runs for a commit: [{name, status, conclusion}]. Read through the
    // Actions API, which a fine-grained token can call (the Checks API it cannot).
    mainRuns(sha) {
      const page = getJson(`repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`);
      return (page.workflow_runs ?? []).map((run) => ({ name: run.name ?? '', status: run.status, conclusion: run.conclusion }));
    },
    // The kit release at a commit of homebase, and whether that commit is merged on main.
    kitRelease(kitCommit) {
      if (!/^[0-9a-f]{40}$/.test(kitCommit)) throw new Error('the kit commit is not a full commit id');
      const compare = getJson(`repos/${KIT_REPO}/compare/main...${kitCommit}`);
      const merged = compare.status === 'behind' || compare.status === 'identical';
      const text = gh(['-H', 'Accept: application/vnd.github.raw', `repos/${KIT_REPO}/contents/lab/kit/release.json?ref=${kitCommit}`]);
      const release = JSON.parse(text);
      if (releaseSchema) assertValid(releaseSchema, release, 'release.json');
      return { merged, release };
    },
  };
}
