# Platform facts check: Claude Code on Windows, GitHub plans and Actions, Cloudflare

A second fact check, done 2026-12-18, for details the plan depends on that the other notes did not settle. Each answer was found by one agent and then re-checked by a skeptic agent. docs.github.com, github.blog and developers.cloudflare.com were blocked from the research machine, so GitHub and Cloudflare answers were read from the official docs source repositories (github/docs at its 2026-12-17 head, cloudflare/cloudflare-docs branch production at commit 6e466d4d, 2026-12-17) and the live github.com/pricing page. Where a point came only from search snippets, it says so.

## Claude Code

**Hooks on native Windows** (code.claude.com/docs/en/hooks, /setup)
- A command hook has a `shell` field: `"bash"` runs it in Git Bash on Windows and in `sh` on macOS and Linux; `"powershell"` runs it in PowerShell. The default is bash, or powershell on Windows when Git Bash is not installed. The `shell` field is ignored when `args` is set.
- Cross-platform pattern: exec form. Set `"command": "node"` and put the script path in `"args"`. The docs: "The node plus script-path pattern works on every platform because node.exe is a real binary." A single string such as `node .claude/hooks/check.mjs` is shell form, so it goes through Git Bash, PowerShell or sh, and the docs' guarantee does not cover it.
- `${CLAUDE_PROJECT_DIR}` is "the directory the session started in". The docs use it in a Windows PowerShell example passed through `args`. Scripts can also read the `CLAUDE_PROJECT_DIR` environment variable.
- Git for Windows is recommended so Claude Code can use the Bash tool; without it Claude Code uses PowerShell as its shell tool. If Git Bash is installed but not found, set `CLAUDE_CODE_GIT_BASH_PATH`. Native Windows does not support sandboxing; WSL 2 does.
- `Stop` has no matcher support; a matcher on it is silently ignored. The exact `Stop` example was not read in full, so its JSON shape is inferred.

**Install and update on Windows** (/setup)
- PowerShell: `irm https://claude.ai/install.ps1 | iex`. No Administrator rights needed. Check with `claude --version`.
- Native installs update in the background; `claude update` applies an update now. WinGet installs (`winget install Anthropic.ClaudeCode`) do not auto-update by default.

**Claude in GitHub Actions** (/github-actions)
- `/install-github-app`, run inside Claude Code, installs the Claude GitHub App, adds the workflow files through a pull request you merge, and saves the credential as a repository secret: `ANTHROPIC_API_KEY` for an API key, or `CLAUDE_CODE_OAUTH_TOKEN` for a subscription token made with `claude setup-token`. It works only with github.com repositories.
- In a workflow, pass the secret to `anthropic_api_key` or to `claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`.

**Permission rules** (/permissions)
- Form: `"permissions": {"deny": ["Bash(git push *)"]}`. Deny and ask rules are checked per subcommand (after splitting on `&&`, `||`, `;`, `|`, `&` and newlines, including subshells and loops), so `cd x && git push` is caught.
- Limits, in the docs' words: a Bash rule "matches the command text Claude writes" and "isn't a security boundary around the program". `Bash(git push *)` does not stop `git -C . push origin main`. Rules are evaluated deny, then ask, then allow. The docs point to sandboxing and to PreToolUse hooks for stronger checks.

**Commands and skills** (/skills, /headless)
- "Custom commands have been merged into skills." A project skill is `.claude/skills/<name>/SKILL.md` (YAML frontmatter, then markdown). `.claude/commands/<name>.md` still works. `$ARGUMENTS` holds all arguments; if no placeholder takes them, Claude Code appends `ARGUMENTS: <value>`.
- Cloud sessions do not read `~/.claude/skills/`; commit the skill to the repo's `.claude/skills/`.

**Measuring tokens and cost** (/costs, /commands, /monitoring-usage, /headless, /cli-reference)
- In a session: `/usage` (aliases `/cost` and `/stats`) shows estimated cost and usage by model; `/context` shows how full the context is. The dollar figure is computed locally at list price; on Pro, Max and Ultra plans it is not the bill.
- In a script: `claude -p "<prompt>" --output-format json` returns `total_cost_usd`, a per-model breakdown and usage metadata (client-side estimates). Check `is_error` before using `result`.
- Other print-mode flags: `--model`, `--max-turns`, `--max-budget-usd` (stops at an estimated spend; subagent spend counts), `--agents` (JSON or a file), `--agent`, `--json-schema`, `--permission-mode`, `--bare`.
- OpenTelemetry: `CLAUDE_CODE_ENABLE_TELEMETRY=1` plus `OTEL_METRICS_EXPORTER` (`console`, `otlp`, `prometheus`). Metrics `claude_code.token.usage` and `claude_code.cost.usage`.

## GitHub

**Actions allowance** (GitHub's plans, Actions billing and runner pricing pages)
- Private repos: the allowance is now money, not minutes (docs change 2026-10-28). Free: "$12 USD of included compute usage per month". Pro: "$18 USD". At $0.006 per Linux minute that is about 2,000 and 3,000 Linux minutes (our arithmetic). Windows runners cost $0.010 a minute and macOS $0.062. Cloud sandbox use draws on the same amount.
- Public repos: standard GitHub-hosted runners are free.

**Which workflow file runs** (Events that trigger workflows; Securely using pull_request_target)
- `pull_request` "runs the workflow file from the merge commit of the pull request". So a pull request's own edits to a workflow file take effect on that pull request.
- `pull_request_target`: "the workflow, and any subsequent actions/checkout call that does not specify a ref, is taken from the base repository's default branch" (in force since December 2025). Since December 2, 2026 a default policy blocks `pull_request_target` in public repos; it "does not apply to private or internal repositories".
- A `pull_request` run from a branch in the same repo gets the repo's secrets; only runs from forks (and Dependabot) are denied them.

**Required checks from a fixed source** (About protected branches; Available rules for rulesets)
- "When you add a required status check, you can select an app that has recently set this check as the expected source of status updates. If the status is set by any other person or integration, merging won't be allowed." So a status posted with a personal token cannot satisfy a check pinned to GitHub Actions.
- Not documented: whether another workflow's job with the same check name (also from the GitHub Actions app) would satisfy it. Treat that as possible.

**GitHub Free versus Pro for private repos** (About protected branches; About rulesets; About code owners; GitHub's plans)
- "Protected branches are available in public repositories with GitHub Free ... also available in public and private repositories with GitHub Pro". The same holds for rulesets and code owners. On Free, a private repo has none of them, so nothing blocks a direct push to main or a merge with failing checks.
- Not available to personal accounts even on Pro: bypass lists on classic branch protection, "Restrict who can push", the rulesets "Required reviewers" rule, and push rulesets (Team plan).
- Price: GitHub's docs give $4 a month for Pro only in an FAQ about the 2020 plan changes; the live pricing page lists Free, Team and Enterprise and does not show Pro. Check the price in your account settings.

**Admins, self-approval, audit** (About protected branches; About rulesets; Approving a pull request with required reviews; Reviewing your security log)
- Classic branch protection does not apply to admins (the owner) unless "Do not allow bypassing the above settings" is on. Rulesets have no automatic admin exemption: only actors on the bypass list can bypass. Admins can still edit or delete the rule itself.
- "Pull request authors cannot approve their own pull requests." The docs do not say in general whether approvals from a GitHub App count. New personal repos do not let workflows create or approve pull requests by default.
- A personal account's security log covers 90 days and records `repository_ruleset.create`, `.update` and `.destroy` with the actor. For classic branch protection on a personal repo, no record of who changed a rule was found.
- `GET /repos/{owner}/{repo}/rulesets` reads a repo's rulesets with a fine-grained token that has Metadata or Rulesets read permission.

## Cloudflare

**Workers and D1 plans** (Workers pricing and limits; D1 pricing and limits; changelog 2026-09-01)
- Workers Paid: "a minimum charge of $5 USD per month for an account", 10 million requests a month included, up to 5 minutes of CPU per invocation (default 30 seconds). Workers Free: 100,000 requests a day and 10 ms of CPU per invocation.
- D1 works on both plans. Free: 5 million rows read and 100,000 rows written per day, 5 GB in total. Since September 1, 2026, queries fail with errors once a daily limit is passed, until midnight UTC; stored data is not affected.

**AI Gateway** (Bring your own keys; Policies; Logging; changelogs 2026-03-17 and 2026-12-04)
- Bring your own keys (beta) stores provider keys for OpenAI, Anthropic, Google AI Studio and others; the request then sends only `cf-aig-authorization`.
- Policies (beta) replaced spend limits on 2026-12-04. A used-up budget returns 429, but "Budgets can be exceeded slightly", "Cached responses skip spend caps", changes can take up to 15 minutes, and "Failures allow traffic. If AI Gateway cannot evaluate policies or read current spend, it allows the request." So the gateway's budget fails open.
- Logs are on by default. Turn them off per gateway (Settings, Logs), per request with `cf-aig-collect-log: false`, or keep metadata but skip bodies with `cf-aig-collect-log-payload: false`.

**Signing and secrets in a Worker** (Web Crypto; Signing requests; Secrets; cf CLI changelogs)
- Workers support HMAC sign and verify through `crypto.subtle`, with the key kept as an encrypted Worker secret.
- `npx wrangler secret put <KEY>` is still documented. The new `cf` CLI reached 1.0 on 2026-12-08 as "the recommended default CLI"; its equivalent is `cf workers secrets update <SECRET_NAME> --worker <WORKER_NAME>`, and the docs say to keep using Wrangler on a project until you migrate it.
