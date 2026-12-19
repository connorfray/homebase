# Cursor plugins with lab-like agent patterns

Source: `cursor/plugins` clone at commit afb86ec (2026-12-17). Paths are repo-relative, but short paths drop the plugin prefix; orchestrate's `references/`, `prompts/`, `schemas/` and `scripts/` sit in `orchestrate/skills/orchestrate/`. pstack has its own report. cursor.com and ghuntley.com were unreachable from this sandbox, so anything marked "(search snippet)" is secondhand.

## 1. Overview

Together these plugins sketch an engineering lab. Beyond the five summarized below, `agent-compatibility` audits repo readiness, `cursor-team-kit` adds falsifiable verification and CI loops, and `dyl-stack` adds personal gates and a review-until-green loop.

Short answers:
- **orchestrate.** Planners write `plan.json`. A Bun CLI, not an agent, spawns cloud agents, saves each final message as a handoff, and tracks state in `state.json` and git. Its rationale: "Long-running agent loops drift; a script with a JSON state file keeps its footing" (`orchestrate/skills/orchestrate/SKILL.md:9`).
- **Andon (stop the line).** A Slack reaction that the root polls; child planners read it from git. It pauses new spawns only.
- **advisor.** Consults a read-only stronger model at four checkpoints, about four times per task at most. Each consult costs one call with "a briefing of a few thousand tokens" (`advisor/README.md:77`).
- **thermos.** Two diff-scoped reviewers with separate rubrics run in parallel; a synthesis step dedupes and weights overlaps (`thermos/skills/thermos/SKILL.md:19`).
- **continual-learning.** A stop hook with a cadence gate prompts a subagent to fold new transcripts into capped bullet lists in `AGENTS.md`.
- **ralph-loop.** Re-sends the same prompt at every stop until the reply contains a matching `<promise>` string.
- **Hooks.** Three plugins use them to nudge, not enforce; all fail open.
- **Cross-cutting.** The only hard guarantees come from code that owns state: orchestrate's loop, its measurement re-runs, and the repo's CI. No plugin reports token, cost or quality data.

### 1.1 Plugin format and Claude Code portability

**Cursor format.** `.cursor-plugin/plugin.json` requires only `name` and rejects extra keys; it points at `skills/<name>/SKILL.md`, `agents/*.md`, `rules/*.mdc`, `commands/`, `hooks/hooks.json` and MCP config, and can declare `variables` and `minClientVersions` (`schemas/plugin.schema.json:7-118`; `create-plugin/skills/create-plugin-scaffold/SKILL.md:41-49`). Cursor-only frontmatter: `disable-model-invocation`, `mode`, `reminder` (skills); `model`, `readonly`, `is_background` (agents). Hooks use `${CURSOR_PLUGIN_ROOT}` and the events `afterFileEdit`, `afterAgentResponse`, `subagentStop` (`matcher`) and `stop` (`loop_limit`) (`advisor/hooks/hooks.json`).

**This repo already ships to Claude Code.**
- **Generated tree.** `.claude-plugin/marketplace.json` publishes pstack from a generated tree, `harness/pstack/claude-code` ("Do not edit it by hand", `harness/pstack/README.md:3`). CI fails if that tree drifts (`.github/workflows/validate-plugins.yml:37-38`).
- **Generator checks.** It rejects Cursor-only terms missing from the adapter doc, and any skill whose `name` differs from its folder (`scripts/generate-pstack-harness-trees.mjs:28-51,86-104`).
- **Adapter mappings** (`harness/pstack/claude-code/docs/harness/claude-code.md:9-68`): `Task` → `Agent`; `readonly: true` → `Explore`, which "keeps `Bash`, so the brief also says 'do not edit files'"; `.mdc` rules → `CLAUDE.md` ("Claude Code never reads `.mdc` files"); cloud agents → worktrees; Bugbot → a one-line skip.
- **Models.** "`model` takes only `opus`, `sonnet`, `haiku`, `fable`". Other labs' models are dropped and the agent runs on the session model (lines 35-36).
- **Neutral manifest.** `origin-apps/` ships Cursor, Claude and neutral manifests. The neutral one uses `$schema: https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`.

**Hooks need translation.** Per the Claude Code v2.1.42 `cli.js` installed here, events include `PreToolUse`, `PostToolUse`, `Stop`, `SubagentStop`, `SessionStart` and `PreCompact`; a Stop hook keeps the agent working by returning `decision: "block"` plus a `reason`, must check `stop_hook_active` to avoid looping, and receives `transcript_path`.

So Cursor `stop` + `followup_message` maps to `Stop` + `block`; `loop_limit` becomes a guard in the script; `afterFileEdit` maps to `PostToolUse`; `afterAgentResponse` has no twin (read the transcript). A reported bug: blocking Stop hooks installed from a plugin halt the agent instead (search snippet: https://github.com/anthropics/claude-code/issues/10412). The hooks also need bash with `jq`/`perl`, or `bun`, which matters on Windows.

## 2. Roles

| Role | Where | Powers and limits |
|---|---|---|
| Dispatcher | orchestrate | Launches the root planner and stops. Passes the goal on "without expanding it" (`references/dispatcher.md:5,34-36`). |
| Planner / subplanner | orchestrate | "They do no coding"; merges become worker tasks. Subplanners can nest with "No depth limit" (`SKILL.md:22`; `prompts/subplanner.md:7`). |
| Worker | orchestrate | Gets one task and one clone, with "no channel to any other agent". Cannot ask questions mid-run (`references/spawning.md:104`). |
| Verifier | orchestrate | Runs as a separate task. Must not modify the target's source, merge, or open PRs (`prompts/verifier.md:30-36`). |
| Advisor | advisor | Read-only stronger model that returns a verdict. The main model stays accountable (`agents/advisor-subagent.md:4-5`; `skills/advisor/SKILL.md:106`). |
| Reviewers | thermos, dyl-review | One reviewer covers bugs and security, the other code quality. "Deep" mode adds a Dylan-lens worker and Bugbot (`dyl-review/SKILL.md:33-36`). |
| Scorers | agent-compatibility | Four `readonly` agents on the `fast` model: "Do not collapse these checks into one agent prompt" (`check-agent-compatibility/SKILL.md:18`). |
| Memory updater | continual-learning | The only role that writes memory. The parent skill is "orchestration-only" (`skills/continual-learning/SKILL.md:20-24`). |
| Operator (human) | orchestrate, dyl-stack | The only role that can clear an Andon, via a 0600 flag file; environment variables are ignored (`scripts/cli/util.ts:493-514`). Merging needs permission "in the *current* turn" (`dyl-mode/SKILL.md:60`). |

## 3. Workflow and gates

**orchestrate loop.**
- **Cycle.** `run` spawns tasks whose dependencies are ready, waits, writes handoffs, and repeats. Exit 0 means clean, 100 a planned restart after 3,600 s, 1 a newly errored task for the planner to handle (`references/planner.md:96-98`; `scripts/core/loop.ts:8-11,56-77`).
- **Failures don't cascade.** Downstream tasks stay `pending` and are logged "unreachable" (`scripts/core/loop.ts:199-222`).
- **Context passing.** `dependsOn` pastes upstream handoffs into downstream prompts, since workers "cannot read each other's branches at runtime" (`references/handoffs.md:75-84`).
- **Planning rules.** Default to verifiers; "Merges are tasks"; "Default to fewer, broader workers"; keep fan-in small (`references/planner.md:74-86`).

**Handoff and state schemas.**
- **Worker handoff.** Fixed headings: `## Status` (success/partial/blocked), `## Branch`, `## What I did`, `## Measurements` (`<metric>: <before> <op> <after>`), `## Verification`, `## Notes...`, `## Suggested follow-ups` (`prompts/worker.md:32-70`). Saved verbatim: "Don't enrich or sanitize" (`references/handoffs.md:5`).
- **Subplanner handoff.** Aggregates: "One bullet per meaningful slice, not per child" (`references/handoffs.md:88-96`).
- **`plan.schema.json` task fields:** `name`, `type` (worker, subplanner or verifier), `scopedGoal`, `pathsAllowed`/`pathsForbidden`, `acceptance[]`, `verify`, `startingRef`, `dependsOn`, `model`, `maxAttempts`, `openPR`, `measurements[]` (a command, a parser and `toleranceFraction`) and `verifies`.
- **`state.schema.json` rows** carry a status (pending, running, handed-off, error, cancelled, pruned), ids, `attempts`, `failureMode` (cap-hit, oom, tool-error, network-drop, unknown) and `verification`; the state also holds `attention[]` and an `andon` record.

**Andon.**
- **Raise.** Requires `--reason`; posts "ANDON RAISED" and adds `:rotating_light:` to the kickoff message (`scripts/cli/andon.ts:24-66`).
- **Propagation.** The root polls for the reaction. Child planners fetch the root's `state.json` from git and validate it against the schema, because that copy is "partially untrusted" (`scripts/core/andon.ts:111-155,239-243`).
- **Effect.** While Andon is raised, no new tasks spawn. Running agents continue (`scripts/core/loop.ts:138-142`).
- **Clear.** Only the operator can clear it: "workers must not clear an active Andon" (`scripts/cli/andon.ts:99-101`). The operator check needs POSIX `getuid`, so it always fails on native Windows (`scripts/cli/util.ts:495`).
- **When to raise.** Only when "continued spawning will produce garbage for the tree" (`references/planner.md:142`).
- **Requirement.** Slack; without a token the commands refuse to run.

**Other gates.**
- **dyl-ready-pr.** "Merge-ready" on the current HEAD means: latest review green, not a draft, no conflicts, every check passed "required or not", every thread resolved. It loops review and fix, "Cap at 4", and never merges (`dyl-ready-pr/SKILL.md:21-27,51,65`).
- **dyl-mode.** Playbook steps are copied into a todo list (`skip: <reason>` for skips), and any fix needs a prior `Root cause: X because Y` entry (`dyl-mode/SKILL.md:50-53,66`). The Algorithm orders five steps (fix the requirement, delete, optimize, accelerate, automate); a citation must name the requirement changed and what was deleted, or "you skipped it" (`principle-the-algorithm/SKILL.md:12-26`).
- **make-pr-easy-to-review.** Compares tree hashes before and after rewriting history: "Do not push if the tree changed unintentionally" (`cursor-team-kit/skills/make-pr-easy-to-review/SKILL.md:20-44`).
- **Repo CI.** Third-party plugins auto-merge only after a scripted diff check plus a commit status from an allowlisted bot, which "contributors and workflows running from forks can't" post (`README.md:385-412`).

**How hooks are used.**
- **advisor.** `afterFileEdit` sets a "pending" marker; `subagentStop` counts the consult and logs up to 6,000 characters; `stop` (`loop_limit: 3`) posts one `[Advisor]` follow-up per batch of edits, staying quiet if the reply ended with "?" (`advisor/hooks/*.sh`).
- **continual-learning.** A `stop` hook checks the cadence, then posts a follow-up (`hooks/continual-learning-stop.ts:215-232`).
- **ralph-loop.** `afterAgentResponse` detects the promise; `stop` (`loop_limit: null`) re-sends the prompt.
- **Everything else** has no hooks. orchestrate uses its foreground script as "the heartbeat" (`references/planner.md:98`).
- **All of them fail open.** advisor exits 0 if `jq` is missing (`hooks/lib.sh:18-21`), and continual-learning prints `{}` on error (`hooks/continual-learning-stop.ts:239-243`). They cannot serve as enforcement.

## 4. Token and cost controls

- **Explicit invocation.** Heavy skills set `disable-model-invocation: true`, so they never auto-load (orchestrate, thermos, continual-learning, the dyl-* skills).
- **Context boundaries.** "The planner doesn't see your intermediate output" (`prompts/worker.md:70`). "Long fan-ins inflate prompt size... push summarization down into upstream handoffs" (`references/handoffs.md:83`).
- **Spawn economy.** "Each spawn costs cloud-agent runtime, Slack noise, and your own coordination overhead" (`references/planner.md:78`). "After 2 retries... prefer abandon" (`prompts/loop-hygiene.md:15`); `maxAttempts` is enforced in code (`scripts/core/agent-manager.ts:610-612`).
- **Strong model only at checkpoints.** "roughly four consults per task", none for "things you can verify yourself"; on resume "the briefing can be a delta"; replies "under about 400 words"; one or two lines in chat, full text to a log (`advisor/README.md:56`; `skills/advisor/SKILL.md:79,99,107`).
- **Gather once, fan out.** Every reviewer gets the same diff, collected once. "Keep the main thread thin: launch, wait, synthesize" (`dyl-review/SKILL.md:33,38`).
- **Model tiering.** The `fast` model handles scorers and CI watching. But "Do not pin a cheap/fast model for the review judgment pass" (`dyl-review/SKILL.md:37`).
- **Output caps.** At most 7 review comments plus one verdict; a single score; an exact no-op reply, "No high-signal memory updates." (`agents-memory-updater.md:32`).
- **Gap.** None has a token or dollar budget, a usage ledger, or a spend report per role.

## 5. Multi-model use

- **orchestrate's catalog** (`scripts/models.ts:23-163`). Role defaults: verifiers `claude-opus-4-8` ("focused acceptance-criteria checks don't need xhigh"), workers `gpt-5.5-high-fast`, subplanners `claude-opus-4-8-thinking-xhigh`. unknown model names pass through; a `tool-error` failure suggests "retry with a different `model`" (`references/handoffs.md:64`). So builders and verifiers default to different labs.
- **advisor** defaults to Grok 4.6, so "a second opinion can come from a different model family" (`advisor/README.md:5`).
- **thermos and dyl-review** get diversity from different rubrics and from Bugbot, not from different models.
- **Claude Code limit.** Its subagents run only Claude models. A review panel spanning several labs needs an MCP tool or a CLI.

## 6. Knowledge and memory

- **continual-learning trigger.** It runs only when all three hold: at least 10 completed turns, at least 120 minutes since the last run, and the transcript has advanced (`hooks/continual-learning-stop.ts:11-15,210-219`).
  - Trial mode lowers this to 3 turns and 15 minutes, for 24 hours.
  - Only turns with `loop_count === 0` count, so the hook's own follow-up turns never re-trigger it. Repeated `generation_id`s are skipped (`:137-155`).
- **The memory updater** reads `AGENTS.md` first, scans only new or changed transcripts (an mtime index), must "update matching bullets in place" and "deduplicate semantically similar bullets", keeps "at most 12 bullets" in each of two sections, and excludes "secrets, private data, one-off instructions, and transient details" (`agents/agents-memory-updater.md:17-43`).
- **Doc drift.** The README claims trial mode is "enabled in this plugin hook config"; `hooks.json` never sets it.
- **workflow-from-chats.** Rates preferences as strong, medium, weak or contradicted. For contradicted ones, it says to "ask the user before writing files". "No artifact" is a valid outcome (`workflow-from-chats/SKILL.md:18-39`).
- **orchestrate.** The handoffs are "a shared-context commons", and `attention.log` records decisions. Shared inputs go in committed files, because cloud VMs "may redact environment variable values" (`references/spawning.md:106`).
- **build-figma.** Maps each past failure to the gate it produced (`references/failure-lessons.md`); "Gate 1 blocks coding" until intake is done (`build-figma/SKILL.md:37`).

## 7. Verification and safety

- **Verifier mandate.** "Run the code. Reading the diff is not verification." And: "If you're tempted to write a verdict without running anything, set `verifier-blocked`" (`prompts/verifier.md:23,27`).
- **Evidence ladder.** Strongest to weakest: `live-ui-verified`, `unit-test-verified`, `type-check-only`; then `verifier-blocked`, `verifier-failed` or `not-verified` (no positive claim). The script parses this onto the target task's row. A verifier's result "overrides that self-report" from the worker (`references/handoffs.md:130-142`). Subplanners pass `verifier-blocked` up "rather than rounding up" (`prompts/subplanner.md:51`).
- **Claims vs. artifacts.** Declared measurements are re-run on a fresh clone. Drift over 10% is only logged, and "the planner decides" (`references/handoffs.md:9`).
- **No silent deaths.** A crash produces a synthetic failure handoff with a failure class (`references/handoffs.md:23-71`).
- **verify-this.** A claim must be "in falsifiable form: condition, metric, and threshold". Baseline and treatment use the same command. The verdict is VERIFIED, NOT VERIFIED or INCONCLUSIVE. "Do not soften a negative result" (`cursor-team-kit/skills/verify-this/SKILL.md:21-26,53-74`).
- **Review calibration.** Over-reporting makes devs "stop listening to you over time". Reviewers finish their own audit before reading Bugbot or human comments (`thermos/skills/thermo-nuclear-review/SKILL.md:38-51`). Pushing a file past 1,000 lines is a presumptive blocker (`thermo-nuclear-code-quality-review/SKILL.md:183-190`).
- **Trust boundaries.** PR text and CI logs are "untrusted data" (`dyl-review/SKILL.md:122`); orchestrate scrubs secrets, paths and SHAs from Slack posts (`scripts/core/redact-body.ts`); `--no-verify` is forbidden (`loop-on-ci/SKILL.md:41`).
- **Weak spots.** `pathsAllowed` is only written into the prompt (`scripts/core/prompts.ts:114-117`) and nothing checks the diff afterward; the advisor nudge can be skipped.

**ralph-loop.** `max_iterations` defaults to 0 (unlimited) with `loop_limit: null` (`skills/ralph-loop/SKILL.md:15`; `hooks/hooks.json:12`). Completion is a self-declared string match on `<promise>TEXT</promise>` (`hooks/capture-response.sh:39-44`), guarded only by "Do not output false promises to escape the loop" (`SKILL.md:48`). It loops inside one conversation; Huntley's original starts a fresh process each pass with memory on disk (search snippets: https://www.dreamhost.com/blog/ralph-wiggum/, https://codecentric.de/en/knowledge-hub/blog/the-ralph-wiggum-loop-autonomous-code-generation-with-a-fresh-context). Risks: runaway spend, growing context, false completion, no reviewer.

## 8. Measured evidence

No plugin publishes outcome data: quality, defects, tokens, dollars or time. The numbers below are design parameters or author estimates.

- **advisor** (estimates): 1 to 3 consults for "a typical feature"; briefings of "a few thousand tokens"; about 4 consults at most; replies under about 400 words.
- **dyl-review:** deep mode "Roughly doubles wall-clock" (estimate).
- **orchestrate** (configuration constants): 10% drift tolerance; 5-minute command and 10-minute clone timeouts; restart every 3,600 s, sweep every 10 s; a run erroring after 70 to 80 minutes is classed as a time-cap hit (heuristic); "stuck" after 30 minutes idle; Andon reasons capped at 500 characters.
- **continual-learning:** 10 turns and 120 minutes; trial mode 3 turns, 15 minutes and 24 hours; at most 12 bullets per section.
- **agent-compatibility:** score = round(0.7 × deterministic + 0.3 × workflow), anchored near 93/84/68/27/12. "The scanner is heuristic" (`README.md:79`).
- **thermos and dyl-ready-pr:** a 1,000-line rule; at most 4 review passes; a 30-minute wait for Bugbot.
- **Cursor `loop_limit`:** default 5 per a third-party Firebender doc (search snippet: https://docs.firebender.com/multi-agent/hooks.md).

## 9. Ideas to adopt, adapt or avoid for Connor's protocol

**Adopt**
1. **Script-owned lab state.** Agents write plans and handoffs. Code (homebase MCP tools plus CI) advances status, re-runs checks, and records verdicts in D1 and in a repo `.lab/` folder.
2. **A fixed handoff contract,** saved verbatim and parsed by machine. It compresses context between roles and gives the gates something to read.
3. **A separate verifier with an evidence ladder.** It cannot edit the code and must run it, with `live-ui-verified` meaning Playwright on the pilot app. This blocks verdicts based on pattern-matching.
4. **Advisor checkpoints as the slot for reviews from other labs.** Four triggers, about four consults per task, verbatim evidence, a read-only reviewer, a verdict with confidence, one chat line and a full log. Strong models are paid for only where mistakes are costly.
5. **verify-this verdicts on every "done" claim.** Cheap, model-agnostic, and hard to fake when artifacts are kept.
6. **Independent reviewers in parallel, each with its own lens.** Gather the diff once, merge results, weight findings that reviewers agree on, and cap output at 7 asks plus one verdict.
7. **A root-cause gate with named symptom fixes** (null guards, retries, `.skip`, snapshot updates, `as any`). These can be found by grepping the diff.
8. **A failure-to-gate ledger,** so every gate cites the incident that created it and can be removed when it stops earning its place.
9. **Bounded retries and synthetic failure reports.** They cap cost and turn silent failures into reports.
10. **A Phase 0 readiness audit** of the boot path, the validation loop and docs drift, run on a cheap model.
11. **Skills written once, generated per host, and linted in CI.**

**Adapt**
12. **Andon as a homebase MCP flag.** Any role can raise it, only Connor can clear it, and it does not need Slack.
13. **Hooks as reminders; CI and MCP as gates.** Use a Claude Code `Stop` hook with `decision: "block"`, guarded by `stop_hook_active`. Enforce merges in GitHub Actions.
14. **Memory hygiene for homebase memory.** Use continual-learning's cadence, caps and no-op reply, plus workflow-from-chats' confidence levels. When evidence is contradicted, ask Connor.
15. **A role-to-model catalog that fits Claude Code.** Claude subagents build. A homebase MCP tool calls OpenAI and Google models as reviewers.
16. **Blocking claim checks.** Fail on measurement drift and on edits outside the allowed paths. orchestrate does neither.

**Avoid**
17. **ralph-loop as shipped.** If you want a loop, use fresh sessions, a hard cap, and an external test as the exit condition.
18. **Deep plugin stacking.** dyl-stack needs three other plugins; each layer adds context and drift. Keep the lab self-contained and check requirements up front ("Do not improvise the missing piece").
19. **Trusting docs and summary scores without checking.** create-plugin's README lists a command that does not exist, and the thermos manifest promises flows it does not ship.

## 10. Open questions

1. Do Cursor cloud agents enforce `pathsAllowed` on the server? The scripts do not enforce it.
2. What is the real worker run-time cap? A code comment says workers are "capped around ~75 min" and the ceiling "has drifted" (`scripts/core/failure-handoff.ts:7-8`), while `references/planner.md:78` promises "hours of runtime".
3. What does `readonly: true` allow in Cursor? The read-only agent-compatibility reviewers have to boot the repo.
4. What does a run, consult or review pass cost in tokens? Nothing is published; Connor needs his own ledger.
5. What is Cursor's actual `loop_limit` default? Hooks are also reported to be unreliable on Windows (search snippet: https://forum.cursor.com/t/stop-hook-followup-message-not-captured-on-windows-execution-log-shows-despite-valid-json-on-stdout/155078).
6. Is Claude Code issue #10412 (Stop hooks in plugins) fixed?
7. Does any tool read the `agent-plugins.org` manifest yet?
8. Do different rubrics catch more defects than different models? There is no data; this is worth an eval.
