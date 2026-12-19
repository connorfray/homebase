# Claude Code and Anthropic platform: native building blocks for a multi-role engineering lab

Research date 2026-12-18. Docs were fetched as raw markdown from code.claude.com (Claude Code v2.1.3xx) on that date. Posts came from anthropic.com; the old /engineering/ paths now redirect to /research/. gstack, cursor/plugins and mattpocock/skills are covered by other agents and appear here only for comparison.

## 1. Overview

- **Almost every lab primitive is native and file-based:** subagents (roles), skills (phase playbooks), hooks and permission rules (gates), workflows (phase order as code), plugins and marketplaces (packaging), four review products, OTel and `/usage` (cost), and `claude plugin eval` (tests of the protocol itself).
- **Anthropic's own design rule is to split deterministic from non-deterministic instructions.** CLAUDE.md, skills and prompts are advice. Only command, http and mcp_tool hooks, deny rules, protected paths, CI required checks and branch protection actually enforce anything (https://code.claude.com/docs/en/best-practices).
- **Not native:**
  - models from other labs as subagents or reviewers;
  - state shared across projects;
  - calibrated evaluator prompts;
  - evidence the agent itself cannot fake.
- **Measured costs:**
  - multi-agent research uses about 15x the tokens of a chat;
  - agent teams use about 7x a standard session;
  - a full planner, generator and evaluator harness cost more than 20x a solo run.
- **Measured quality:** a separate, skeptical evaluator works better than self-critique. It pays off only on tasks beyond what the model does reliably alone.

## 2. Findings by theme

### 2.1 Roles: subagents and teams

**File format.** Each subagent is a Markdown file with YAML frontmatter in `.claude/agents/*.md` (project), `~/.claude/agents/` (user), managed settings, `--agents` JSON or a plugin's `agents/` folder. Only `name` and `description` are required. Unknown fields are silently ignored; `claude --debug` reports "does not recognize or apply".

**Fields that matter for lab roles:**
- `tools` and `disallowedTools`;
- `model` (`sonnet|opus|haiku|fable`, a full ID, or `inherit`), `effort`, `permissionMode`, `maxTurns`;
- `skills` (preloads up to 32 skills), `mcpServers`, `hooks`;
- `memory: user|project|local`, a persistent `MEMORY.md` per role under `.claude/agent-memory/<name>/`;
- `isolation: worktree`, `background`, `omitClaudeMd`.

Plugin-shipped subagents ignore `hooks`, `mcpServers` and `permissionMode`. Model precedence is invocation parameter > `model` field > `CLAUDE_CODE_SUBAGENT_MODEL` > parent. Subagents nest up to 3 levels deep. Source: https://code.claude.com/docs/en/sub-agents.

**Effort per role.** "To pick a subagent's level, set `effort` in its definition." A subagent on a different model does not inherit the session's level. Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5 default to `medium` (https://code.claude.com/docs/en/model-config).

**What roles are for.** Best practices: "Handing the same task to a subagent doesn't make the answer any better. A fresh reviewer does help, because it hasn't seen your reasoning" (https://code.claude.com/docs/en/best-practices). Roles buy context isolation and independence, not extra intelligence.

**Agent teams** (https://code.claude.com/docs/en/agent-teams):
- Experimental; turned on with `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`.
- Interactive only, so not available in `-p` or the SDK.
- Teammates share a task list with file locking.
- `TeammateIdle`, `TaskCreated` and `TaskCompleted` hooks act as gates.
- The docs suggest 3 to 5 teammates.

Costs doc: "approximately 7x more tokens than standard sessions when teammates run in plan mode" (https://code.claude.com/docs/en/costs).

### 2.2 Phases: skills, workflows, /goal

**Skills** live at `.claude/skills/<name>/SKILL.md` and follow the Agent Skills open standard (agentskills.io). Source: https://code.claude.com/docs/en/skills.
- Useful frontmatter: `disable-model-invocation` (the harness stops Claude from invoking the skill itself), `allowed-tools`, `model`, `effort`, `context: fork`, `hooks`, `paths`.
- Keep SKILL.md under 500 lines; after compaction, only the first 5,000 tokens of each invoked skill come back.
- If a project skill named `verify` or `simplify` exists, Claude's commit instructions run it before each commit (v2.1.286+).

**Workflows** are JavaScript scripts (https://code.claude.com/docs/en/workflows).
- Saved in `.claude/workflows/` or a plugin's `workflows/` folder and run as `/name`.
- Building blocks: `agent(prompt, {schema})`, `parallel()`, `pipeline()`, `phase()`.
- Outputs are schema-validated and runs are resumable.
- Replay is deterministic: "Claude Code makes `Date.now()`, `Math.random()`, and a no-argument `new Date()` throw".
- Limits: 16 concurrent agents by default, 1,000 `agent()` calls per run, a "Large workflow" warning past 25 agents or 1.5 million projected tokens, and no user input mid-run.

Workflows are the native way to make phase order code instead of prose.

**/goal** is a session-scoped, prompt-based Stop hook. Its evaluator "doesn't run commands or read files independently" (https://code.claude.com/docs/en/goal). It judges the transcript, not the repository.

### 2.3 Gates: hooks, permissions, protected paths

**Hooks** (https://code.claude.com/docs/en/hooks) have 35+ events and five handler types: `command`, `http`, `mcp_tool`, `prompt` and `agent`.

**Exit codes:**
- 0 means success; any JSON output is applied.
- 2 blocks; stderr becomes the reason.
- Any other code is non-blocking, unless `"onFailure": "block"` is set (v2.1.295+).

**Which events can block:** PreToolUse, UserPromptSubmit, Stop, SubagentStop, TaskCreated, TaskCompleted, TeammateIdle, PostToolBatch, PreCompact and ConfigChange. PostToolUse cannot block; its stderr is shown to Claude instead.

**JSON output:**
- Top level: `decision: "block"` plus `reason`.
- PreToolUse: `hookSpecificOutput.permissionDecision` of `allow|deny|ask|defer`. Deny wins.

**Stop-hook caveats:**
- An 8-consecutive-continuation cap applies (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`). The count resets whenever Claude calls a tool.
- A structured output that matches its schema ends the turn regardless.

Anthropic is explicit: "A `prompt` or `agent` hook asks *another model* to decide, so it isn't deterministic either. For real enforcement, use a `command`, `http`, or `mcp_tool` hook" (best-practices).

**Trust.** `-p` and SDK sessions treat the folder as trusted, so repository hooks run without a dialog. `allowManagedHooksOnly` and `disableAllHooks` exist for admins.

**Permissions:**
- "Deny rules block in every mode, including `bypassPermissions`" (https://code.claude.com/docs/en/permission-modes).
- CLAUDE.md files "aren't enforced configuration. To block an action regardless of what Claude decides, use a PreToolUse hook instead" (https://code.claude.com/docs/en/memory).

**Protected paths** (same page) cover gate configuration itself: `.claude`, `.git`, `.husky`, `.pre-commit-config.yaml`, `.mcp.json` and `lefthook.yml`. How a write to them is handled depends on the mode:

| Mode | Write to a protected path |
| :- | :- |
| `default`, `acceptEdits` | Prompted |
| `auto` | Classifier decides |
| `dontAsk` | Denied |
| `bypassPermissions` | Allowed |

Allow rules "do not pre-approve protected-path writes".

### 2.4 Review

- **`/code-review`** is a bundled skill on any plan. It has levels from low to max, plus `--fix` and `--comment`. On Fable and Opus 5.5+, nits and pre-existing bugs are dropped unless requested.
- **Code Review** is a managed GitHub app for Team and Enterprise plans. It has Quick, Standard and Deep levels and reads REVIEW.md. "By itself, a review doesn't approve or block the pull request" (https://code.claude.com/docs/en/code-review).
- **ultrareview** runs a cloud fleet and reproduces every finding. It costs "typically \$5 to \$25 depending on the size of the change" (https://code.claude.com/docs/en/ultrareview).
- **Claude Approvals** uses `.claude/approvals.yml` and has an observe mode. It must be made a required check. "A condition can't read CI results, so keep CI as its own required check" (https://code.claude.com/docs/en/approvals).
- **Advisor** is experimental and Anthropic-API only. A stronger model advises a cheaper executor (https://code.claude.com/docs/en/advisor).
- **Reviewer behaviour.** Best practices: "A reviewer that's asked to find problems will always find something". Ask for evidence and skip style.

### 2.5 Multi-model

Native model choice stops at Claude models: aliases, full IDs, and Bedrock, Vertex and Foundry routes. None of the roughly 90 pages read describes a non-Claude subagent or reviewer. LLM gateways are documented for routing and spend tracking (https://code.claude.com/docs/en/costs).

Portability aids:
- AGENTS.md is read when no CLAUDE.md exists (v2.1.277+) (https://code.claude.com/docs/en/memory).
- The six-field Agent Skills spec works in other tools.
- `/import codex|gemini|cursor` brings in configuration from other agents (https://code.claude.com/docs/en/commands).

Getting reviews from other labs means glue: an MCP server wrapping another API, a Bash call to another vendor's CLI, or a CI job.

### 2.6 Token economics

**Prompt caching** (https://code.claude.com/docs/en/prompt-caching):
- The cache matches on prefix. Switching model (or, on most models, effort), connecting an MCP server or enabling a plugin invalidates it.
- Subagents, workflows and teammates get a 5-minute TTL unless `subagentPromptCacheTtl: "1h"` is set. Forks share the parent's cache.
- Fan-out agents with the same model, effort, type, tools, schema and cwd share a prefix.
- Advice: choose model and effort at the top of the session.

**Spending caps:** `--max-turns`; `--max-budget-usd` (print mode only, includes subagent spend, can overshoot); per-subagent `maxTurns`; `workflowSizeGuideline`; managed `maxEffortLevel`.

**Attribution** (https://code.claude.com/docs/en/monitoring-usage):
- `/usage` attributes spend to skills, subagents, plugins and MCP servers.
- OTel emits `claude_code.cost.usage` and `claude_code.token.usage` with attributes `query_source`, `agent.name`, `skill.name`, `plugin.name`, `effort` and `model`.
- Custom agent names show as "custom" unless `OTEL_LOG_TOOL_DETAILS=1`.
- `--output-format json` returns `total_cost_usd`, a client-side estimate (https://code.claude.com/docs/en/headless).

**Context overhead.** Tool definitions are a cost centre (numbers in section 5). Claude Code caps tool responses at 25,000 tokens (https://www.anthropic.com/research/writing-tools-for-agents).

### 2.7 Context and memory

**CLAUDE.md** (https://code.claude.com/docs/en/memory):
- Loads at managed, user and project levels, plus `CLAUDE.local.md`.
- Subdirectory files load on demand.
- `@path` imports go up to 4 hops deep and do not reduce cost.
- `.claude/rules/*.md` with `paths` frontmatter scopes rules to files.
- Aim for under 200 lines.
- Auto memory injects only the first 200 lines or 25KB of MEMORY.md.

**Context engineering** (Sep 29, 2025) aims for "the smallest possible set of high-signal tokens". It recommends just-in-time retrieval, compaction and note-taking. Subagents return "a condensed, distilled summary... (often 1,000-2,000 tokens)" (https://www.anthropic.com/research/effective-context-engineering-for-ai-agents).

**Components of agent memory** (Nov 6, 2026, https://www.anthropic.com/research/components-of-agent-memory) is directly relevant to Karpathy's llm-wiki:
- **Say what memory is for, not how to use it.** A fixed "record only failures" rule cut most of the gain for strong models.
- **Small curated memory beats hoarding:** Sonnet 3.7 kept 413 files and won 1 badge; Fable 5 kept 9 files plus global.md and won 4.
- **One writer per page.** Several agents sharing one page lost facts (numbers in section 5).
- **"Dreaming" re-checks notes against transcripts.** Keep the injected layer small: "an incorrect note can be carried into every session".

### 2.8 Verification and evals

**`claude plugin eval`** (v2.1.269+, https://code.claude.com/docs/en/plugin-evals):
- Test cases live in `evals/`; each runs 3 times by default.
- Graders: regex, tool-called, LLM rubric.
- Compares with and without the plugin.
- `--threshold` gives a non-zero exit for CI.

**Demystifying evals** (Jan 9, 2026, https://www.anthropic.com/research/demystifying-evals-for-ai-agents):
- Start with "20-50 simple tasks drawn from real failures"; keep capability and regression evals separate.
- pass@k is not pass^k: (0.75)^3 ≈ 42%.
- Isolate trials; Claude gained by "examining the git history from previous trials".
- Grade each dimension with an isolated judge that may answer "Unknown". Read the transcripts.

**Long-running harness** (Nov 26, 2025, https://www.anthropic.com/research/effective-harnesses-for-long-running-agents): an initializer writes a feature-list JSON (every item `"passes": false`), a progress file, init.sh and a first commit; the coding agent then does one feature per session. JSON is less likely than Markdown to be edited inappropriately. "It is unacceptable to remove or edit tests".

**Harness design** (Mar 24, 2026, https://www.anthropic.com/research/harness-design-long-running-apps):
- Planner, generator and evaluator; sprint contracts agreed before code; the evaluator uses Playwright with hard thresholds.
- "Out of the box, Claude is a poor QA agent." But "tuning a standalone evaluator to be skeptical turns out to be far more tractable than making a generator critical of its own work."
- "every component in a harness encodes an assumption about what the model can't do on its own." Remove components one at a time as models improve.

**C compiler** (Feb 5, 2026, https://www.anthropic.com/research/building-c-compiler): "the task verifier is nearly perfect, otherwise Claude will solve the wrong problem". CI blocks regressions, test output is minimal and deterministic, and lock files live in `current_tasks/`.

**Infrastructure noise** (Feb 5, 2026): treat gaps under 3 points with skepticism until configurations match (https://www.anthropic.com/research/infrastructure-noise).

### 2.9 Packaging, headless, CI, cloud

**Plugins** (https://code.claude.com/docs/en/plugins/manifest-reference):
- Manifest: `.claude-plugin/plugin.json`; only `name` is required.
- Folders: `skills/`, `agents/`, `hooks/hooks.json`, `.mcp.json`, `workflows/`, `bin/`, plus experimental evals.
- Optional fields: `engines` (v2.1.323+), `dependencies`, `userConfig`.
- Marketplaces use `.claude-plugin/marketplace.json`.
- Install with `claude plugin install name@mkt --scope project`; check with `claude plugin validate --strict`.
- A CLAUDE.md at the plugin root is not loaded.

**Headless** (https://code.claude.com/docs/en/headless): `claude -p` with `--json-schema`, `--permission-mode dontAsk`, `--allowedTools` and `--agents`. `--bare` skips hooks, skills, CLAUDE.md and MCP, so a bare run skips the lab's gates.

**GitHub Actions** (https://code.claude.com/docs/en/github-actions): `anthropics/claude-code-action@v1` takes `claude_args`, `plugins` and `settings`.

**Cloud sessions** (https://code.claude.com/docs/en/cloud-environments):
- Carried over from the repository's `.claude/`: CLAUDE.md, hooks from `settings.json`, deny and ask rules (not allow rules), skills, agents and `.mcp.json`.
- Not carried over: `~/.claude`, user plugins and `extraKnownMarketplaces`.
- Plugins must be enabled at claude.ai/customize/plugins.

## 3. Native, glue or real engineering

| Lab need | Status | Mechanism |
| :- | :- | :- |
| Distinct roles with own tools, model, effort, memory | Native | subagent frontmatter |
| Phase playbooks; user-only phases | Native | skills, `disable-model-invocation` |
| Fixed phase order, typed hand-offs | Native | workflows plus `schema` |
| Gates (tests, typecheck, evidence present) | Small glue | command hooks on Stop, SubagentStop, TaskCompleted, PreToolUse |
| Gate config tamper resistance | Native | protected paths, deny rules, managed settings |
| Merge gate | Native plus GitHub | required checks, Approvals, branch protection |
| Feature list and progress state | Small glue | JSON files plus hook validation |
| Per-role cost attribution and caps | Native plus collector | OTel, `/usage`, `--max-budget-usd` |
| Distribution to every project | Native | plugin plus marketplace (cloud needs claude.ai enablement) |
| Protocol regression tests | Native | `claude plugin eval` |
| Other labs' reviewers | Real engineering | MCP server or CI job per vendor |
| Calibrated skeptical evaluator | Real engineering | few-shot rubrics, human calibration |
| State shared across projects | Real engineering | the user's own MCP (homebase) |

## 4. Mechanisms that make steps hard to skip (strongest first)

1. **GitHub branch protection with required checks (CI, Approvals).** These sit outside the agent's reach.
2. **Managed settings** (`allowManagedHooksOnly`, `maxEffortLevel`) and **deny rules**, which apply in all modes.
3. **Command, http or mcp_tool hooks that block** with exit 2 or `onFailure: "block"`. Use them on PreToolUse, Stop, SubagentStop and TaskCompleted.
4. **Protected paths.** Run unattended lab runs in `dontAsk` so writes to `.claude/` are denied.
5. **Workflow scripts.** The script fixes phase order and validates outputs against schemas.
6. **`disable-model-invocation`.**

Caveats that weaken these: the Stop cap; a schema-valid output ends the turn; `--bare` skips hooks; `bypassPermissions` allows protected writes; `-p` trusts repository hooks; prompt and agent hooks and `/goal` are model judgments.

## 5. Measured evidence

| Claim | Value | Source, date, caveat |
| :- | :- | :- |
| Multi-agent vs single agent on research eval | +90.2% | multi-agent-research-system, Jun 13, 2025; internal eval, Opus 4 plus Sonnet 4 |
| Tokens vs chat | agents ~4x, multi-agent ~15x | same; research tasks, not coding |
| Variance explained by token usage | 80% | same; BrowseComp |
| Agent teams token multiple | ~7x | costs doc, Dec 2026; plan-mode teammates |
| Solo vs full harness | 20 min / \$9 vs 6 hr / \$200 | harness-design, Mar 24, 2026; one app, Opus 4.5 |
| V2 harness run | 3 hr 50 min, \$124.70; QA rounds \$3.09 to \$4.06 | same; QA is cheap relative to builds |
| C compiler | 16 agents, ~2,000 sessions, ~\$20,000, 99% GCC torture | building-c-compiler, Feb 5, 2026 |
| Enterprise Claude Code spend | ~\$13 per active day; <\$30 for 90% | costs doc |
| ultrareview cost | \$5 to \$25 per review | ultrareview doc |
| Code execution with MCP | 150,000 to 2,000 tokens (98.7%) | code-execution-with-mcp, Nov 4, 2025 |
| Tool Search | ~77K to ~8.7K tokens; Opus 4.5 MCP eval 79.5% to 88.1% | advanced-tool-use, Nov 24, 2025 |
| Starter eval size | 20 to 50 tasks | demystifying-evals, Jan 9, 2026 |
| Infra noise | 6-point swing; distrust <3-point gaps | infrastructure-noise, Feb 5, 2026 |
| Permission prompts approved | ~93% | how-we-contain-claude, May 25, 2026 |
| Auto-mode classifier | FPR 0.4%, ~17% overeager actions missed | claude-code-auto-mode, Mar 25, 2026 |
| Shared-page vs per-page wiki | 41/57 vs 57/57 facts | components-of-agent-memory, Nov 6, 2026 |
| Wiki plus search vs search | 61% vs 53% | same; 25 questions |
| Default effort cut (Mar 2026) | users perceived lower quality; reverted | april-23-postmortem, Apr 23, 2026 |

## 6. Ideas to adopt, adapt or avoid

**Adopt**
- **Ship the lab as one plugin** (agents, skills, hooks, workflows, evals), installed at project scope and enabled on claude.ai for cloud sessions.
- **Enforce with command hooks, not prose.** Stop and SubagentStop hooks run tests and typecheck and check evidence files; PreToolUse blocks forbidden paths; set `onFailure: "block"` on critical gates.
- **Encode phase order as a workflow** with schema-typed hand-offs (plan, contract, build, verify, review). Prose checklists can be skipped.
- **Make the reviewer a separate, skeptical role** with fresh context and findings that must cite evidence. Skip style.
- **Use file-based state:** feature-list JSON whose `passes` flags only a verifier hook may flip, a progress log, and a git commit at every step.
- **Set model and effort per role in frontmatter**: cheaper for exploration, stronger for planning and review, fixed at session start to protect the cache.
- **Turn on OTel with `OTEL_LOG_TOOL_DETAILS=1`** so per-role cost is visible. Cap runs with `--max-budget-usd` and `maxTurns`.

**Adapt**
- **Size the harness to the task.** Use a light pipeline by default. Add the generator and evaluator loop only for tasks beyond what the model does reliably solo. Re-check that need on each model release.
- **Multi-lab review.** Expose the other labs' models as MCP tools or CI jobs, with the same rubric and evidence format. Treat agreement between labs as a signal, not proof.
- **Project memory as a small index** plus per-topic pages with one writer each, checked against sources (the llm-wiki pattern). Avoid shared pages that many agents edit.

**Avoid**
- **Agent teams as the backbone.** They are experimental, interactive-only and about 7x the tokens.
- **Relying on `/goal`, prompt hooks or agent hooks as hard gates.**
- **Running unattended lab sessions in `bypassPermissions` or `--bare`.**
- **Large always-loaded CLAUDE.md files**, or rigid "how to remember" rules for memory.

## 7. Open questions

- **Bash writes to `.claude/`.** Does the protected-path check also stop a Bash command such as `sed -i` from editing `.claude/` files, or only Write and Edit? Until verified, add a PreToolUse hook as a backstop.
- **Workflows across plans.** How do workflow limits and costs behave in cloud sessions and on lower plans for a full lab run?
- **Where to store cross-project lab history.** Will agent-memory directories in the repository suffice, or does the user's MCP need a store?
- **Cost of non-Claude reviewers.** No primary data was found on their cost or added value inside a Claude Code loop.
- **Agent hooks as verifiers.** Agent hooks can read files. Can they serve as cheap verifiers, given that Anthropic calls them non-deterministic?
