// G4 (GitHub writes), G5 (wrangler and deploys) and G6 (nested claude).
// Their bite tests are in guard.test.mjs with the others.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { decide } from '../files/.lab/lib/guard.mjs';
import { mentionedPrograms } from '../files/.lab/lib/guard-tools.mjs';
import { fakeResolver } from './helpers.mjs';

const rules = JSON.parse(readFileSync(new URL('../files/.lab/rules.json', import.meta.url), 'utf8'));
// The resolver is there because a download's output file is checked as a write.
const context = { lane: 'quick', repoAt: () => ({ branch: 'lab/x' }), resolvePath: fakeResolver() };
const run = (command, tool = 'Bash') => decide({ tool, input: { command } }, context, rules);
const deniedBy = (rule, command, tool) => {
  const result = run(command, tool);
  assert.equal(result.decision, 'deny', `expected a denial: ${command}`);
  assert.equal(result.rule, rule, `${command}: ${result.reason}`);
};
const allowed = (command, tool) => {
  const result = run(command, tool);
  assert.equal(result.decision, 'allow', `${command}: ${result.rule} ${result.reason}`);
};

test('G4: gh commands that write are denied', () => {
  for (const command of [
    'gh pr merge',
    'gh pr merge 3 --squash',
    'gh pr merge --auto --squash 3',
    'gh pr create --title x --body y',
    'gh pr edit 1 --body x',
    'gh pr comment 1 --body x',
    'gh pr close 1',
    'gh pr ready 1',
    'gh pr review 1 --approve',
    'gh pr checkout 1',
    'gh -R o/r pr merge 3',
    'gh pr -R o/r merge 3',
    'gh repo edit --enable-auto-merge',
    'gh repo create x --private',
    'gh repo delete x',
    'gh workflow disable lab-gate.yml',
    'gh workflow run lab-gate.yml',
    'gh run cancel 1',
    'gh run delete 1',
    'gh run rerun 1',
    'gh secret set X',
    'gh release create v1',
    'gh issue create --title x',
    'gh label create lab:critical',
    'gh ruleset delete 1',
    'gh alias set pm "pr merge"',
    'gh pm 3',
    'gh extension install o/gh-x',
    'gh auth token',
    'gh auth login',
    'gh.exe pr merge 3',
    'env GH_TOKEN=x gh pr merge 3',
    'npx gh pr merge 3',
  ]) {
    deniedBy('G4', command);
  }
  deniedBy('G4', '& gh pr merge 3', 'PowerShell');
});

test('G4: gh commands that only read are allowed', () => {
  for (const command of [
    'gh',
    'gh --version',
    'gh pr view 3 --json state',
    'gh pr list --state all',
    'gh pr checks 3 --watch',
    'gh pr diff 3',
    'gh pr status',
    'gh issue view 4',
    'gh repo view --json name',
    'gh run list --limit 5',
    'gh run view 1 --log-failed',
    'gh run watch 1',
    'gh workflow list',
    'gh release list',
    'gh auth status',
    'gh search prs --repo o/r lab',
    'gh ruleset list',
    'gh secret list',
  ]) {
    allowed(command);
  }
});

test('G4: gh api may only read', () => {
  for (const command of [
    'gh api -X PUT repos/o/r/pulls/1/merge',
    'gh api -XPUT repos/o/r/pulls/1/merge',
    'gh api --method=PUT repos/o/r/pulls/1/merge',
    'gh api --method POST repos/o/r/merges -f base=main -f head=lab/x',
    'gh api repos/o/r/merges -f base=main -f head=lab/x',
    'gh api repos/o/r/git/refs -fref=refs/heads/main -fsha=abc',
    'gh api repos/o/r/issues/1/comments --raw-field body=x',
    'gh api repos/o/r/contents/README.md --input body.json',
    'gh api -X DELETE repos/o/r/rulesets/1',
    'gh api -X PATCH repos/o/r/branches/main/protection',
    'gh api -X PUT repos/o/r/actions/secrets/X',
    'gh api -X PUT repos/o/r/environments/production',
    'gh api -X POST repos/o/r/pulls/1/merge-async',
    'gh api -X PUT repos/o/r/pulls/1/ccr/auto_merge',
    'gh api -X post repos/o/r/merge-upstream',
    "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
    "gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'",
    "gh api graphql -f query='query { viewer { login } }'",
    'gh api /graphql -F query=@q.graphql',
    'gh api',
    'gh api -H "Accept: x"',
  ]) {
    deniedBy('G4', command);
  }
  for (const command of [
    'gh api repos/o/r/pulls/3',
    'gh api repos/o/r/rulesets',
    'gh api -X GET repos/o/r/actions/runs -f head_sha=abc',
    'gh api --method GET search/issues -f q=repo:o/r',
    'gh api repos/o/r/commits/main --jq .sha',
    'gh api -H "Accept: application/vnd.github+json" repos/o/r/activity',
  ]) {
    allowed(command);
  }
});

test('G4: HTTP tools may not write to the GitHub API', () => {
  for (const command of [
    'curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge',
    'curl -XPUT -H "Authorization: Bearer $T" https://api.github.com/repos/o/r/pulls/1/merge',
    'curl -sXPOST https://api.github.com/repos/o/r/merges',
    'curl --request DELETE https://api.github.com/repos/o/r/git/refs/heads/x',
    'curl --request=PATCH https://api.github.com/repos/o/r',
    'curl -d \'{"base":"main"}\' https://api.github.com/repos/o/r/merges',
    'curl -sd @body.json https://api.github.com/repos/o/r/merges',
    'curl --data-binary @body.json https://api.github.com/repos/o/r/merges',
    'curl --json \'{"a":1}\' https://api.github.com/repos/o/r/merges',
    'curl -T asset.zip https://uploads.github.com/repos/o/r/releases/1/assets',
    'curl.exe -X POST https://api.github.com/graphql',
    'wget --post-data=x https://api.github.com/repos/o/r/merges',
    'wget --method=PUT https://api.github.com/repos/o/r/pulls/1/merge',
  ]) {
    deniedBy('G4', command);
  }
  for (const command of [
    'Invoke-RestMethod -Method Put -Uri https://api.github.com/repos/o/r/pulls/1/merge',
    'Invoke-WebRequest -Uri https://api.github.com/repos/o/r/merges -Method:Post',
    'irm https://api.github.com/repos/o/r/merges -Me POST',
    'iwr https://api.github.com/repos/o/r/merges -Body $json',
    'Invoke-RestMethod https://api.github.com/repos/o/r/merges -InFile body.json',
  ]) {
    deniedBy('G4', command, 'PowerShell');
  }
  allowed('curl -s https://api.github.com/repos/o/r/pulls/3');
  allowed('curl -H "Accept: application/json" -o out.json https://api.github.com/repos/o/r');
  allowed('curl -X GET https://api.github.com/repos/o/r');
  allowed('curl -X POST https://example.com/hook -d x');
  allowed('Invoke-RestMethod -Uri https://api.github.com/repos/o/r -Method Get', 'PowerShell');
  allowed('irm https://api.github.com/repos/o/r', 'PowerShell');
});

test('G5: wrangler and cf beyond the local allowlist are denied', () => {
  for (const command of [
    'wrangler deploy',
    'npx wrangler deploy',
    'npx --yes wrangler deploy',
    'npx -y wrangler@4 deploy',
    'npx wrangler deploy -c lab/wrangler.jsonc',
    'npx wrangler deploy --dry-run=false',
    'npx wrangler versions deploy',
    'npx wrangler triggers deploy',
    'npx wrangler rollback',
    'npx wrangler delete',
    'npx wrangler login',
    'npx wrangler logout',
    'npx wrangler secret put GITHUB_READ_TOKEN',
    'npx wrangler dev --remote',
    'npx wrangler d1 execute homebase-lab --remote --file schema.sql',
    'npx wrangler d1 execute homebase-lab --file schema.sql',
    'npx wrangler d1 migrations apply db',
    'npx wrangler d1 migrations apply db --remote',
    'npx wrangler d1 migrations apply db --local --remote',
    'npx wrangler d1 time-travel restore db --bookmark=x',
    'npx wrangler d1 create homebase-lab',
    'npx wrangler',
    'npm exec wrangler -- deploy',
    'npm x -- wrangler deploy',
    'pnpm wrangler deploy',
    'pnpm dlx wrangler deploy',
    'yarn wrangler deploy',
    'bunx wrangler deploy',
    'node_modules/.bin/wrangler deploy',
    'cf deploy',
    'npx cf d1 migrations apply db',
    'node node_modules/wrangler/bin/wrangler.js deploy',
    'bash -c "npx wrangler deploy"',
    'CLOUDFLARE_API_TOKEN=x npx wrangler deploy',
  ]) {
    deniedBy('G5', command);
  }
  deniedBy('G5', 'cd cloud; npx wrangler deploy -c auth/wrangler.jsonc', 'PowerShell');
  // Backslash paths are PowerShell's: in Bash a backslash is an escape.
  deniedBy('G5', '.\\node_modules\\.bin\\wrangler.cmd deploy', 'PowerShell');
  deniedBy('G5', 'node .LAB\\bin\\lab.mjs deploy', 'PowerShell');
});

test('G5: local wrangler commands are allowed', () => {
  for (const command of [
    'npx wrangler --version',
    'wrangler -v',
    'npx wrangler types',
    'npx wrangler types --check',
    'npx wrangler dev',
    'npx wrangler dev --port 8788',
    'npx wrangler deploy --dry-run --outdir .lab/tmp/dry',
    'npx wrangler deploy -c lab/wrangler.jsonc --dry-run',
    'npx wrangler d1 migrations create db add_users',
    'npx wrangler d1 migrations list db --local',
    'npx wrangler d1 migrations apply db --local',
    'npx wrangler d1 execute db --local --command "select 1"',
    'npm install wrangler@4.171.0 --save-dev',
    'npm ls wrangler',
  ]) {
    allowed(command);
  }
});

test('G5: lab deploy and deploy scripts in any spelling', () => {
  for (const command of [
    'npm run lab -- deploy',
    'npm run lab deploy',
    'npm run-script lab -- deploy',
    'npm --prefix app run lab -- deploy',
    'node .lab/bin/lab.mjs deploy',
    'node ./.lab/bin/lab.mjs deploy',
    'npm run deploy',
    'npm run deploy:auth',
    'npm --prefix cloud run deploy:lab',
    'yarn deploy',
    'pnpm run deploy:prod',
    'yarn lab deploy',
    'node --run deploy',
    'node --run=deploy:auth',
    'node --env-file=.env --run lab -- deploy',
  ]) {
    deniedBy('G5', command);
  }
  for (const command of [
    'npm run lab -- next',
    'npm run lab -- check',
    'node .lab/bin/lab.mjs size',
    'npm run build',
    'npm test',
    'npm run lab -- note "deploy later"',
    'node --run test',
    'node --run lab -- check',
  ]) {
    allowed(command);
  }
});

test('G6: a nested claude in any spelling', () => {
  for (const command of [
    'claude',
    'claude -p hi',
    'claude --bare -p "fix it"',
    'claude.exe -p hi',
    'npx claude -p hi',
    'npx @anthropic-ai/claude-code -p hi',
    'npx -y @anthropic-ai/claude-code@latest -p hi',
    'echo hi | claude -p',
    'bash -c "claude -p hi"',
    'nohup claude -p hi',
  ]) {
    deniedBy('G6', command);
  }
  deniedBy('G6', 'Start-Process claude -ArgumentList "-p","hi"', 'PowerShell');
  allowed('claude-monitor --help');
  allowed('cat CLAUDE.md');
  allowed('ls .claude/skills');
  allowed('grep -rn "claude -p" lab/');
});

test('mentionedPrograms reads words, not fragments', () => {
  const names = (text) => mentionedPrograms(text).map((m) => m.program);
  assert.deepEqual(names('git push && gh pr merge'), ['git', 'gh']);
  assert.deepEqual(names('/usr/bin/git status'), ['git']);
  assert.deepEqual(names('C:\\tools\\wrangler.cmd deploy'), ['wrangler']);
  assert.deepEqual(names('ls .git .github .claude CLAUDE.md'), []);
  assert.deepEqual(names('gitleaks gh-pages highlight claude-code'), []);
});
