# Claude Code docs check: cloud sessions, identity, CI review, subagents, cost, hooks

A fact check against the official docs, done 2026-12-18 to confirm details the protocol depends on. Each answer gives a short quote and the page. Where the docs are silent it says "not documented". Some pages were read through a fetch tool that summarizes, so re-read a page before building on a fine detail.

## 1. What a cloud session loads

- From the repo: CLAUDE.md, `.claude/rules/`, `.claude/skills/`, `.claude/agents/`, `.claude/commands/`, and `.mcp.json`. "Subagents defined in your repo's `.claude/agents/` directory load automatically." For `.mcp.json`: "A session with one repository loads it."
- Hooks: repo hooks run. "Claude Code runs hooks from your organization's server-managed settings and, outside a project thread, from the repository." No per-event list for cloud was found. SessionStart runs both locally and in the cloud.
- Permissions: the repo's `deny` and `ask` rules apply; its `allow` rules do not, because "These need workspace trust, which the session starts without." Cloud sessions offer Auto, Accept edits and Plan modes: "Cloud sessions don't offer Manual or Bypass permissions."
- Not loaded: `~/.claude/settings.json`, `~/.claude/CLAUDE.md`, and user-level skills, agents, commands and MCP servers. User-level SessionStart hooks do not run. The documented workaround is a setup script that writes `~/.claude/CLAUDE.md`.
- Plugins: "Plugins you install on your computer at user or local scope aren't available in cloud sessions." To use one in the cloud, "add it to your claude.ai account at claude.ai/customize/plugins, then start a new session." "The session doesn't add the marketplaces a repository lists under `extraKnownMarketplaces`."
- Pages: code.claude.com/docs/en/cloud-environments, /claude-code-on-the-web, /settings, /plugins/install

## 2. GitHub identity and branches in cloud sessions

- Git in the cloud container uses "a scoped credential, which the proxy verifies and swaps for your actual GitHub token." Review-thread replies are posted "using your GitHub account." The docs do not state the author identity of pushes and pull requests directly.
- Branches: the proxy "doesn't limit which branches a push can update. To do that, use branch protection rules or rulesets on GitHub." No `claude/` branch restriction is documented.
- Pages: code.claude.com/docs/en/claude-code-on-the-web, /cloud-environments, /web-quickstart

## 3. mcp_tool hooks and claude.ai connectors

- Connectors in the cloud: "the session's proxy authenticates to the connector with the authorization you granted in claude.ai."
- Whether an `mcp_tool` hook can call a claude.ai connector: not documented.
- Limits: "The hook doesn't start an OAuth flow, so authenticate the server from `/mcp` first." At SessionStart, "Claude Code skips their `mcp_tool` hooks without calling the tool." `onFailure: "block"` on `mcp_tool` hooks needs v2.1.328 or later.
- Pages: code.claude.com/docs/en/hooks, /mcp

## 4. Claude in GitHub Actions (anthropics/claude-code-action v1)

- Authentication: `anthropic_api_key`, or `claude_code_oauth_token` ("OAuth token for authenticating with a Claude subscription, generated with `claude setup-token`"), available on Pro, Max, Ultra, Team and Enterprise plans. Bedrock, Vertex, Foundry and workload identity federation are also supported.
- Identity: with no `github_token` input, the action authenticates as the Claude GitHub App.
- Pull request review: supported on `pull_request` events (`opened`, `synchronize`, `ready_for_review`, `reopened`); with `--comment`, "Claude posts its review on the pull request... Without it, Claude posts nothing."
- Caveats: an OAuth token "is tied to the subscription of the person who ran `claude setup-token`"; the triggering user "must have write access"; setup needs admin access to the repo; the GitHub App asks for broad permissions; cost is Actions minutes plus API tokens, or the subscription when the OAuth token is used.
- Page: code.claude.com/docs/en/github-actions

## 5. Subagent definitions (`.claude/agents/*.md`)

- Required: `name`, `description`. Unknown fields are silently ignored.
- Supported: `tools`, `disallowedTools`, `model` (`sonnet`, `opus`, `haiku`, `fable`, a full model ID, or `inherit`), `effort` (`low`, `medium`, `high`, `xhigh`, `max`), `permissionMode`, `maxTurns`, `autoCompactWindow`, `skills`, `mcpServers`, `hooks`, `memory` (`user`, `project`, `local`), `background`, `omitClaudeMd`, `isolation` (`worktree`), `color`, `initialPrompt`, `experimental`.
- Plugin subagents ignore `hooks`, `mcpServers`, `permissionMode` and `initialPrompt`.
- Page: code.claude.com/docs/en/sub-agents

## 6. Measuring tokens and cost

- `/usage` shows a session block with "Estimated cost" and "Usage by model"; subscribers also see "attribution to skills, subagents, plugins, and individual MCP servers." Availability in cloud sessions is not documented.
- OpenTelemetry: `claude_code.cost.usage` (USD) and `claude_code.token.usage` (tokens by type: input, output, cacheRead, cacheCreation); the cost counter carries `agent.name`. Telemetry export variables in a repo's `env` block are ignored; configure it with environment variables or managed settings.
- Hooks get `transcript_path`, and subagent stops also get `agent_transcript_path`, but the transcript format is internal and not a stable contract.
- Pages: code.claude.com/docs/en/costs, /monitoring-usage, /hooks

## 7. Stop hooks and blocking

- A Stop hook keeps Claude working with `decision: "block"` plus a `reason`, or exit code 2. Its input includes `stop_hook_active`.
- Cap: "after stop hooks have continued the turn eight times in a row, Claude Code overrides the next block and ends the turn." The count resets when Claude calls a tool. `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` raises it.
- `onFailure` (`"continue"` or `"block"`) works on `command`, `http` and `mcp_tool` hooks from v2.1.295, but has no effect on `Stop`, `SubagentStop`, `TaskCompleted`, `TeammateIdle` or background command hooks.
- Events that can block include `PreToolUse`, `UserPromptSubmit`, `Stop`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `TeammateIdle`, `PostToolBatch`, `PreCompact`, `ConfigChange` and others; `PostToolUse`, `SessionStart` and `Notification` cannot block.
- Page: code.claude.com/docs/en/hooks
