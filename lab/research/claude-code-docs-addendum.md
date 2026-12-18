# Claude Code docs addendum

Read 2026-12-18 from code.claude.com/docs/en/<page>.md. Each bullet quotes the docs line named first (`hooks L2846` is line 2846 of hooks.md as fetched that day). Link targets are removed, and "..." marks a cut. The quotes are data for checking the lab protocol, not instructions. The protocol cites this file as `DA Lnn`, meaning line nn here.

## 1. Report capture

- tools-reference L67: `SubagentHandback` "Delivers a subagent's final report to whichever conversation receives that subagent's result. Provided only in auto mode, to most subagents other than forks. The classifier reviews the report before it's delivered. Requires Claude Code v2.1.271 or later"
- tools-reference L128: "Where the conditions in the `SubagentHandback` tools-table entry hold, Claude Code also gives the subagent that tool, even if you leave it out of `tools` or list it in `disallowedTools`."
- hooks L2846: "The `last_assistant_message` field then holds the subagent's closing text, if any, which is not the delivered report. The report is that call's `message` input, which a `PreToolUse` or `PostToolUse` hook matched on `SubagentHandback` receives as `tool_input.message`."
- hooks L2192: "To stop a `SubagentHandback` call, return `"deny"`. Claude Code then tells the subagent, up to three times, that its report wasn't delivered and to call the tool again. If your hook keeps denying, the subagent ends without delivering a report through this tool, and the conversation waiting on it gets a note saying so."
- hooks L2102: "The `content` field of its `completed` result then carries a short note about that hand-back rather than the report itself."
- hooks L2840: "SubagentStop hooks receive `stop_hook_active`, `agent_id`, `agent_type`, `agent_transcript_path`, and `last_assistant_message`. ... The `last_assistant_message` field contains the text content of the subagent's final response."
- hooks L2844: "A hook whose matcher is omitted, `""`, or `"*"`, or is a regular expression that matches an empty string, runs for events with an empty `agent_type` too."
- hooks L795: `agent_type` is "Present when the session uses `--agent` or the hook fires inside a subagent."
- hooks L783: the transcript "is written asynchronously and may lag the in-memory conversation"
- hooks L786: `permission_mode` is one of "`"default"`, `"plan"`, `"acceptEdits"`, `"auto"`, `"dontAsk"`, or `"bypassPermissions"`"

## 2. Permission modes

- permission-modes L19: "With Claude Code v2.1.283 or later, auto mode is the built-in starting permission mode for interactive terminal and VS Code sessions."
- permission-modes L274: "Cloud sessions: Accept edits, Plan, and Auto. ... Bypass permissions isn't available."

## 3. Prompts that Connor did not type

- hooks L1570 to L1575: "`UserPromptSubmit` hooks don't fire only on prompts you type. Claude Code also runs them on: A session-scoped scheduled task firing, including a `/loop` iteration; A background subagent reporting back to the session that started it; A message another session sends to your main conversation; Before v2.1.328, the output of code that Claude runs in a Code Mode session, for `command`, `http`, and `mcp_tool` hooks, when code can run in the background"
- hooks L1591: "UserPromptSubmit hooks receive the `prompt` field containing the submitted text." No input field names who sent the prompt.
- hooks L1577: "`UserPromptSubmit` hooks have a default timeout of 30 seconds."
- scheduled-tasks L178 to L180: `CronCreate` "Schedule a new task."; `CronList` "List scheduled tasks"; `CronDelete` "Cancel a task by ID."
- tools-reference L59: `ScheduleWakeup` "Reschedules the next iteration of a self-paced `/loop`."
- env-vars L264: `CLAUDE_CODE_DISABLE_CRON` "Set to `1` to disable session-scoped scheduled tasks. The `/loop` skill and `CronCreate` become unavailable"
- scheduled-tasks L58 and L61: "A scheduled fire only runs skills that Claude is allowed to invoke on its own." Skills marked `disable-model-invocation: true` "reach Claude as plain text instead of executing".
- cross-session-messaging L299: "Stop receiving: set `crossSessionInbound` to `refuse`, and Claude Code drops inbound peer messages without delivering them. From project or local settings, `refuse` applies over every other source"
- cross-session-messaging L300: "add permission deny rules naming `SendMessage` and `ListAgents`. Both take the bare tool name with no specifier."
- cross-session-messaging L313: "Denying `SendMessage` also removes messaging to subagents and agent-team teammates, since the same tool serves both."
- tools-reference L29: `AskUserQuestion` "Asks multiple-choice questions to gather requirements or clarify ambiguity."
- hooks L2115: AskUserQuestion `answers`: "Claude doesn't set this field; supply it via `updatedInput` to answer programmatically"

## 4. Subagent dispatch, forks and background runs

- hooks L2083 to L2086: Agent tool input: `prompt` "The task for the agent to perform"; `description`; `subagent_type`; `model` "Optional model alias to override the default".
- hooks L2092: `status` is "`"completed"` for foreground subagents, `"async_launched"` for background subagents"
- sub-agents L961: "With nothing configured, a subagent other than `web-fetch` that Claude spawns from your main conversation starts in the background."
- sub-agents L1268: a fork "sees the same system prompt, tools, model, and message history as its parent conversation"
- sub-agents L1320: "Stop forks only: add `"Agent(fork)"` to `permissions.deny` in your settings."
- sub-agents L1321: "Turn fork mode off: set `CLAUDE_CODE_FORK_SUBAGENT` to `0`"
- sub-agents L1323: "While fork mode is on, Claude also can't wait for a subagent other than `web-fetch` in interactive terminal, VS Code, or desktop sessions on your machine. Fork mode is on by default from Claude Code v2.1.302"
- env-vars L255: `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` "Set to `1` to remove the `run_in_background` parameter from the Bash, PowerShell, and subagent tools ... Claude Code then also stops moving subagents, long MCP tool calls, and timed-out shell commands to the background automatically."
- sub-agents L464: "A background subagent keeps every MCP tool, and `SubagentHandback` if it reports through that tool."
- permissions L68: "A bare tool name like `Bash` removes the tool from Claude's context entirely, so Claude never sees it."
- permissions L139: "Deny and ask rules can match a top-level input parameter on any built-in tool with `Tool(param:value)`."
- permissions L156: "A parameter the model omits is never matched"
- permissions L641 and L643: "`Agent(Explore)` matches the Explore subagent"; "`Agent(my-custom-agent)` matches a custom subagent named `my-custom-agent`"
- tools-reference L81: `Workflow` "Runs a dynamic workflow: a script that orchestrates many subagents in the background and returns one consolidated result"
- env-vars L330: `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` "Set to `1` to enable agent teams. Agent teams are experimental and disabled by default"

## 5. Text that reaches a subagent

- sub-agents L313: `omitClaudeMd` "Set to `true` to start this subagent without the user, project, and local CLAUDE.md files in its initial context"
- sub-agents L1153: "For Explore, Plan, and subagents with `omitClaudeMd`, a subdirectory's `CLAUDE.md` and matching path-scoped rules still load when the subagent works with files there."
- memory L398: a subdirectory's `AGENTS.md` loads "when Claude opens a file there with the Read tool and that subdirectory has none of the three `CLAUDE.md` files of its own"
- memory L399: "subagents that start without project instructions start without these files too"
- sub-agents L1149: "Git status: a snapshot Claude Code reads from your repository when the subagent starts. ... Absent outside a Git repository or whenever the snapshot is turned off"
- settings-reference L3638: "a git status snapshot of your repository. The snapshot holds the current branch, the main branch, `git status` output, and recent commits."
- settings-reference L3640: `includeGitInstructions`: "Set this key to `false` to leave both out"
- settings-reference L3642: "Scope: Any file"
- settings-reference L3644: "Cloud sessions never include the snapshot"

## 6. Hook limits, matchers and off switches

- hooks L943: "By default, a `command`, `http`, or `mcp_tool` hook can run for 600 seconds"
- hooks L951: "On `PreToolUse`, a timed-out `command`, `http`, or `mcp_tool` hook doesn't block the tool call, except for hooks whose failure blocks the action."
- hooks L985: "To block the action instead, set `"onFailure": "block"` on a `command`, `http`, or `mcp_tool` hook. Requires Claude Code v2.1.295 or later."
- hooks L451: `timeout`: "Seconds before canceling."
- hooks L306: a matcher of "Only letters, digits, `_`, `-`, spaces, `,`, and `|`" is an "Exact string, or list of exact strings"
- hooks L307: a matcher that "Contains any other character" is a "JavaScript regular expression, unanchored"
- hooks L418: "A `PreToolUse` or `PermissionRequest` hook with a `Bash` matcher also runs on shell commands Claude starts with the Monitor tool ... Requires Claude Code v2.1.314 or later."
- hooks L3235 to L3239: ConfigChange matchers `user_settings`, `project_settings`, `local_settings`, `policy_settings`, `skills`.
- hooks L3284: "have your `ConfigChange` hook exit with code 2 or return `"decision": "block"`. To discard a settings change, undo it on disk and restart each running session."
- hooks L763: "a `"disableAllHooks": false` in a project's `.claude/settings.json` overrides a `true` in your user settings. To turn hooks off for one run whatever the project's settings say, pass `--settings '{"disableAllHooks": true}'`"
- settings L236: "Settings precedence, highest first: managed settings, command line, project local, shared project, user."
- cli-reference L139: `--safe-mode` "Start with your customizations disabled to troubleshoot a broken configuration."
- debug-your-config L100 and L104: "If your organization manages Claude Code, some managed configuration stays on in safe mode: ... Command, HTTP, prompt, and agent hooks set in managed settings". hooks L765: "`disableAllHooks` set in user, project, or local settings can't disable those managed hooks. Only `disableAllHooks` set at the managed settings level can disable managed hooks."
- settings L319: "`deny` and `ask` rules apply right away." Most `env` values "apply only after each teammate trusts the folder".
- settings-reference L2590: project and local `env` values apply "after you trust the workspace, or at startup in `-p` mode"
- settings-reference L2591: "Variables Claude Code classifies as safe, such as model selection, timeouts and limits, and feature toggles: at startup from every settings file"

## 7. Settings, tools and surfaces

- settings-reference L1263: `permissions.disableBypassPermissionsMode`: "Prevent anyone from entering `bypassPermissions` mode."
- changelog L13876: the Windows managed settings file is "`C:\Program Files\ClaudeCode\managed-settings.json`"
- settings L355: "in a cloud thread in a project, none of a repository's `.claude/settings.json` permission rules, hooks, or `env` apply"
- settings L357: "a session with several repositories starts above the clones and reads only the `enabledPlugins` and `extraKnownMarketplaces` keys from each repository's `.claude/settings.json`"
- tools-reference L331: "On macOS, Linux, and WSL, Claude Code leaves Glob and Grep out of the default tool set"
- tools-reference L337: "A subagent lists `Glob` or `Grep` in its `tools` field and leaves out `Bash`. The listed tools come back for that subagent only"
- tools-reference L50: `NotebookEdit` "Modifies Jupyter notebook cells."
- tools-reference L80: `WebSearch` "Performs web searches."
- skills L426: `disable-model-invocation`: "Set to `true` to prevent Claude from automatically loading this skill. ... Also prevents the skill from being preloaded into subagents and from running when a session-scoped scheduled task fires with the skill as its prompt."
- approvals L83: "Approvals is in public beta for Claude organizations on Team and Enterprise plans"

## 8. Cloud environments

- cloud-environments L60: "Add, edit, and archive environments from the environment selector under the message box on the screen where you start a new session at claude.ai/code."
- cloud-environments L602: "Add or edit the environment and select the **Setup script** row. Enter the script in the box that opens ... Then select **Add environment** or **Save changes**."
- cloud-environments L615 and L616: a setup script must "Exit zero" and should "Finish within five minutes".
- cloud-environments L498: Node.js "22 (default) and 24"
- cloud-environments L529: "GitHub's `gh` CLI is pre-installed. ... The proxy rejects subcommands that use GraphQL, such as `gh pr` and `gh issue`."
- cloud-environments L775 and L776: the default allowlist includes `objects.githubusercontent.com` and `release-assets.githubusercontent.com`.

## 9. Added in the Claude Code fact check

Read 2026-12-18 like the sections above. The last two bullets quote other sources, named in each.

- sub-agents L806 and L808: "To let a project-level subagent's frontmatter hooks run, accept the workspace trust dialog for the folder that contains the agent file." "Until you trust the folder, the subagent still runs, but Claude Code skips its frontmatter hooks ... trusting a parent folder isn't enough, and a `-p` session doesn't count as trusted."
- cloud-environments L457: the repo's `allow` rules and `additionalDirectories` "need workspace trust, which the session starts without"
- hooks L279: "Hooks from settings files, managed policy settings, and plugins also run inside subagents. When a subagent calls a tool, tool events such as `PreToolUse` and `PostToolUse` fire the same configured hooks as in the main conversation, and the input carries the `agent_id` and `agent_type` common input fields that identify the subagent."
- tools-reference L56: `RemoteTrigger` "Creates, updates, runs, and lists cloud scheduled tasks, formerly routines, on claude.ai. Backs the `/schedule` command. Creating, changing, or running a task needs permission on Claude Code v2.1.317 or later."
- routines L63 and L406: "Scheduled tasks run autonomously as full Claude Code cloud sessions. ... Those skills include the ones committed to the cloned repository." "When a run starts a new session on Anthropic's cloud, that session begins in auto mode unless auto mode is unavailable."
- code-mode L21: "Code Mode is experimental and off by default." settings-reference L2623: "You can turn on Code Mode with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` from your shell, user settings, or a `--settings` file, and not from managed, project, or local settings."
- code-mode L210: "If you have a `PreToolUse` hook that allows or blocks shell commands, make it check each part of a command, as Bash rules do. In Code Mode, a `git push` in a folder named `app` can reach your hook as `cd 'app' && git push`."
- permissions L248 and L250: "The recognized command separators are `&&`, `||`, `;`, `|`, `|&`, `&`, and newlines." "Deny and ask rules apply when any subcommand matches them, including a command nested inside a subshell, a command substitution, or a control-flow body such as a `for` loop."
- tools-reference L479 and L506: with Git Bash installed, the PowerShell tool "is on by default for claude.ai and Console accounts"; "On Windows with Git Bash installed, denying Bash also turns the PowerShell tool off for the session. This applies to scoped rules such as `Bash(git push *)` as well as a bare `Bash`"
- tools-reference L511 and L513: to keep it on, "Add a scoped `PowerShell` permission rule to a settings file, such as a `PowerShell(git push *)` deny rule." "Without one of these, a scoped Bash deny rule leaves the Bash tool available, and Claude Code turns PowerShell off without a warning."
- permissions L350: "PowerShell permission rules use the same shape as Bash rules, and a bare `PowerShell` or `PowerShell(*)` matches every command."
- permissions L175 and L213: "A `*` in a Bash rule matches any text, including spaces, so one rule covers a family of commands." "A `*` at the end, with a space before it, also matches the bare command."
- permissions L265: "Claude Code doesn't strip development environment runners such as `direnv exec`, `devbox run`, `mise exec`, `npx`, and `docker exec`."
- claude-code-on-the-web L336: "To change a setting for a cloud session, set an environment variable on the environment. In a session with one repository outside a project's threads, commit the key to that repository's `.claude/settings.json` instead."
- cloud-environments L80 and L98: "select the dialog's **Network access**, **Setup script**, or **Environment variables** row to open that setting. After your last change, save with **Add environment** for a new environment or **Save changes** for an existing one." "Environment variables use `.env` format, one `KEY=value` pair per line."
- settings L186 and L188: "Claude Code watches your settings files and reloads them when they change" "Claude Code runs the `ConfigChange` hook for direct edits to settings files, not for managed settings that arrive from MDM or the claude.ai console."
- cloud-environments L643: "The setup script runs the first time you start a session in an environment. When setup completes within roughly five minutes, Anthropic snapshots the filesystem and reuses that snapshot as the starting point for later sessions. New sessions start with your dependencies, tools, and Docker images already on disk, and skip the setup script step."
- cloud-environments L651 to L654: "The setup script runs again to rebuild the cache, for example when: You change the environment's setup script or allowed network hosts; The cache expires, after roughly two days"
- cloud-environments L662: "Use a setup script to provision the VM itself: toolchains and CLI tools that aren't pre-installed. Use a SessionStart hook for project setup that should run everywhere, cloud and local, like `npm install`."
- env-vars L411: `CLAUDE_CODE_REMOTE` "Set automatically to `true` when Claude Code is running as a cloud session."
- cloud-environments L301: "To allow domains that aren't in the default allowlist, select **Limited** in the environment's **Network access** selector, then list one domain per line in the **Allowed domains** field."
- cloud-environments L416 to L418: "the git client inside the VM uses a scoped credential, which the proxy verifies and swaps for your actual GitHub token." "requests from the built-in GitHub tools, and from `gh` under the `proxy-injected` placeholder, go out with your real credentials substituted." "It doesn't limit which branches a push can update."
- claude-code-on-the-web L60 and L61: access comes from the GitHub App ("Authorize the Claude GitHub App during web onboarding") or from `/web-setup` ("Run `/web-setup` in your terminal to send your local `gh` CLI token to your Claude account")
- cloud-environments L518: "Cloud sessions include built-in GitHub tools that let Claude read issues, list pull requests, fetch diffs, and post comments without any setup. These tools authenticate through the GitHub proxy using whichever method you configured under GitHub authentication options"
- hooks L3962 and L3966: "An Elicitation hook can answer the request for the user, decline or cancel it, or leave it to the dialog. ... The server gets your answer and no dialog appears." To answer for the user: "`"action": "accept"`, with the form field values in `content`"
- mcp L1536: "To add a remote MCP server to your claude.ai account as a connector, run `claude mcp add --web` with a name you choose and the server's `https://` address. This requires a claude.ai login and Claude Code v2.1.330 or later on a Pro, Max, or Ultra plan. On a Team or Enterprise plan, it requires v2.1.332 or later."
- mcp L1566 and L1577: "**Add the connector, then connect it**: Claude Code didn't match the address to a verified listing. On the form that opens, check the name and address, and make sure you trust the server before you add it." "In an open session, run `/reload-plugins`, which also reloads connectors. Or start a new session. Then run `/mcp` to check that the connector is listed."
- mcp L1484 and L1528: "If you've logged into Claude Code with a claude.ai account, MCP servers you've added in claude.ai, known as connectors, are automatically available in Claude Code" "A server you've added in Claude Code takes precedence over a claude.ai connector that points at the same URL. When this happens, `/mcp` lists the connector as hidden"
- managed-settings L77 and L146: the HKCU registry source is for when "You can't write the machine-level `HKLM` key", and "Claude Code uses it only when no admin document is present above it"; "The HKCU registry is user-writable and isn't one."
- headless L45 and L47: `--bare` means "skipping auto-discovery of your hooks"; "In bare mode, Claude Code still reads settings files and their permission rules, but a hook in `~/.claude/settings.json` or an MCP server in the project's `.mcp.json` won't run."
- code-review-local L86 and skills L834: "In a terminal session, where `/code-review` runs the review as a forked subagent"; for a skill with `context: fork`, "Claude Code starts a new subagent of the type set in the `agent` field and gives it the skill content as its prompt."
- authentication L284: `ANTHROPIC_API_KEY` "Use this for direct Anthropic API access with a key from the Claude Console. ... In non-interactive mode (`-p`), the key is always used when present."
- Playwright source, microsoft/playwright main branch, packages/playwright-core/src/server/registry/index.ts: L48 to L50 list the download mirrors `https://cdn.playwright.dev/dbazure/download/playwright`, `https://playwright.download.prss.microsoft.com/dbazure/download/playwright` and `https://cdn.playwright.dev`; by L117 to L122 and L135, Chromium for `ubuntu24.04-x64` comes from `https://cdn.playwright.dev` only.
- platform.claude.com/docs/en/manage-claude/workspaces.md L1200 and L1209: "Cap monthly spending for a workspace. To set these, go to Spend limits in the Claude Console (`platform.claude.com/spending/spend-limits`). Under **Workspace limits**, select the workspace from the dropdown menu. Then click **Set limit** or **Adjust limit** next to **Monthly spend limit**." "A spend limit on the default workspace might not count or stop some usage in that workspace."
