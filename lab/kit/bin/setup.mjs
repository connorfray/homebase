// `lab.mjs setup` (PROTOCOL.md section 0, "Scripted setup"): sets a repository's merge
// options, Dependabot and ruleset through `gh api`. It needs a `gh` login with Administration
// rights. Running it again changes nothing that is already right.
//
// The checks it requires come from .lab/project.json on GitHub's main, which only a merged PR
// changes, and it never drops one that is required already. So with `--repo` it may run in a
// session: the most it can do is bring the protection up to what the project says.

import { execFileSync } from 'node:child_process';

import { LAB_CHECKS } from '../files/.lab/lib/github.mjs';

export const RULESET_NAME = 'lab-main';
// The GitHub Actions app. Naming it as the source of a required check means a commit
// status posted with Connor's token cannot stand in for the run.
export const ACTIONS_APP_ID = 15368;

// The merge options of Stage 0 step 6: squash only, auto-merge, branches deleted on merge.
export const MERGE_OPTIONS = {
  allow_squash_merge: true,
  allow_merge_commit: false,
  allow_rebase_merge: false,
  allow_auto_merge: true,
  delete_branch_on_merge: true,
};

// The ruleset of Stage 5a: on the default branch and on `main` by name, no bypass, no
// deletion, no force push, changes only by PR (0 approvals, since an author cannot
// approve their own), and the required checks, without "branch must be up to date".
//   checks  ["lab-checks"], with "lab-gate" once the repo enforces, and the project's own
export function rulesetBody(checks) {
  return {
    name: RULESET_NAME,
    target: 'branch',
    enforcement: 'active',
    bypass_actors: [],
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH', 'refs/heads/main'], exclude: [] } },
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      {
        type: 'pull_request',
        parameters: {
          allowed_merge_methods: ['squash'],
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_approving_review_count: 0,
          required_review_thread_resolution: false,
        },
      },
      {
        type: 'required_status_checks',
        parameters: {
          strict_required_status_checks_policy: false,
          required_status_checks: checks.map((context) => ({ context, integration_id: ACTIONS_APP_ID })),
        },
      },
    ],
  };
}

// The checks a ruleset requires: [{context, integration_id?}].
const requiredBy = (ruleset) => (ruleset?.rules ?? []).flatMap((rule) => (rule.type === 'required_status_checks' ? rule.parameters.required_status_checks : []));

// What an update sends for a ruleset that exists: what it holds, with what `wanted` asks for on
// top. A rule that Connor added or made stricter on GitHub stays, and so does the app a check
// of his own has to come from.
function strengthened(existing, wanted) {
  const left = new Map(existing.rules.map((rule) => [rule.type, rule]));
  const rules = wanted.rules.map((rule) => {
    const own = left.get(rule.type);
    left.delete(rule.type);
    if (own === undefined || rule.parameters === undefined) return rule;
    const parameters = { ...rule.parameters, ...own.parameters };
    if (rule.type === 'pull_request') parameters.allowed_merge_methods = rule.parameters.allowed_merge_methods;
    else {
      parameters.required_status_checks = rule.parameters.required_status_checks.map(
        (check) => (LAB_CHECKS.includes(check.context) ? check : requiredBy(existing).find((held) => held.context === check.context) ?? check),
      );
    }
    return { ...rule, parameters };
  });
  const names = wanted.conditions.ref_name.include;
  const { include = [], exclude = [] } = existing.conditions?.ref_name ?? {};
  return {
    ...wanted,
    conditions: { ref_name: { include: [...new Set([...names, ...include])], exclude: exclude.filter((name) => !names.includes(name)) } },
    rules: [...rules, ...left.values()],
  };
}

// Applies the settings. Returns the lines to print.
//   api     {projectSettings(), patchRepo(body), enableAlerts(), enableSecurityFixes(),
//            listRulesets(), getRuleset(id), createRuleset(body), updateRuleset(id, body)}
//   enforce true to require lab-gate also where main's settings do not say so yet
export function setupRepo({ api, enforce = false }) {
  const lines = [];
  const settings = api.projectSettings();
  api.patchRepo(MERGE_OPTIONS);
  lines.push('Merge options: squash only, auto-merge allowed, head branches deleted after merge.');
  for (const [label, call] of [['Dependabot alerts', () => api.enableAlerts()], ['Dependabot security updates', () => api.enableSecurityFixes()]]) {
    try {
      call();
      lines.push(`${label}: on.`);
    } catch (error) {
      lines.push(`${label}: could not be turned on (${error.message.split('\n')[0]}). Turn it on under Settings, Advanced Security.`);
    }
  }
  const listed = api.listRulesets().find((ruleset) => ruleset.name === RULESET_NAME);
  const existing = listed ? api.getRuleset(listed.id) : null;
  const checks = [...new Set(['lab-checks', ...(enforce || settings?.gateMode === 'enforce' ? ['lab-gate'] : []), ...(settings?.requiredChecks ?? []), ...requiredBy(existing).map((check) => check.context)])];
  const body = rulesetBody(checks);
  if (existing) api.updateRuleset(existing.id, strengthened(existing, body));
  else api.createRuleset(body);
  lines.push(`Ruleset ${RULESET_NAME}: ${existing ? 'updated' : 'created'}, requiring ${checks.join(' and ')}.`);
  lines.push('Test it: `git commit --allow-empty -m "ruleset test"; git push origin main` must be rejected. Then `git reset --hard origin/main`.');
  return lines;
}

// The real calls, for one repository ("owner/name").
export function setupApi(repo) {
  const gh = (args, input) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
  const send = (method, path, body) => gh(['--method', method, path, '--input', '-'], JSON.stringify(body));
  return {
    // .lab/project.json on main, or null before the kit is in. Any other failure is an error:
    // the protection must not come out weaker because GitHub could not be asked.
    projectSettings() {
      try {
        return JSON.parse(gh(['-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/.lab/project.json?ref=main`]));
      } catch (error) {
        if (/HTTP 404/.test(String(error.stderr))) return null;
        throw error;
      }
    },
    patchRepo: (body) => send('PATCH', `repos/${repo}`, body),
    enableAlerts: () => gh(['--method', 'PUT', `repos/${repo}/vulnerability-alerts`]),
    enableSecurityFixes: () => gh(['--method', 'PUT', `repos/${repo}/automated-security-fixes`]),
    listRulesets: () => JSON.parse(gh([`repos/${repo}/rulesets`])),
    getRuleset: (id) => JSON.parse(gh([`repos/${repo}/rulesets/${id}`])),
    createRuleset: (body) => send('POST', `repos/${repo}/rulesets`, body),
    updateRuleset: (id, body) => send('PUT', `repos/${repo}/rulesets/${id}`, body),
  };
}
