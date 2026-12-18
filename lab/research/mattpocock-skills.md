# mattpocock/skills: lessons for an agentic engineering-lab protocol

Source: local clone of `mattpocock/skills` at `61703f8` (2026-12-17), package 1.3.2. Paths are repo-relative and `:N` is a line number. This was a read-only study, and no repo scripts were run. Word counts marked "my count" come from my own `wc -w`, not from the repo.

## Overview

The repo is a deliberately small catalogue of agent skills.
- `.claude-plugin/plugin.json` lists 27 promoted skills: 20 engineering and 7 productivity.
- Three other buckets exist (AGENTS.md): `misc/` is frozen, `in-progress/` is beta, and `deprecated/` is retired.

Its thesis is anti-framework: "Approaches like GSD, BMAD, and Spec-Kit try to help by owning the process. But while doing so, they take away your control and make bugs in the process hard to resolve" (README.md:17). Skills are instead "small, easy to adapt, and composable. They work with any model" (README.md:19).

The README is organised around four failure modes and their fixes (README.md:121-211): misalignment (grilling), verbosity (shared language), code that doesn't work (feedback loops, TDD) and the "ball of mud" (architecture surveys).

For a protocol designer the `docs/` tree (about 42.6k words, my count) is the most valuable part: one page per promoted skill, built from issues and community reports, recording open bugs, often with numbers.

Governance is evidence-gated. A change needs an "Observed failure ... A hypothetical improvement ... does not clear this part" (SCOPE.md:9), and rejected ideas are kept with their reasons in `.out-of-scope/`.

## Roles

Roles are skills plus fresh-context subagents with narrow briefs, not personas.
- **Griller** (`skills/productivity/grilling/SKILL.md`): walks a design tree in rounds and gives a recommended answer for each question. Facts and decisions are split: "Finding _facts_ is your job, never the user's ... dispatch a sub-agent with a fresh context window ... The _decisions_ are the user's" (:28).
- **Domain modeller** (`skills/engineering/domain-modeling/`): keeps GLOSSARY.md and the ADRs up to date during grilling.
- **Synthesiser** (`to-spec/SKILL.md:7`): "Do NOT interview the user; just synthesize."
- **Decomposer** (`to-tickets`): cuts work into vertical slices with blocking edges.
- **Orchestrator** (`implement-spec/SKILL.md:15-17`): "Delegate all hands-on work, including debugging, to subagents". It communicates "primarily through context pointers".
- **Implementer and merger**: a fresh implementer for each ticket, working in its own worktree (:29), and a separate merger subagent (:34).
- **Reviewers**: the Standards and Spec reviewers run as parallel subagents (`code-review/SKILL.md:3,66,72`).
- **Retro**: turns failures into checks (`retro/SKILL.md:18-19`).
- **Others**: a researcher, a triager and a prototyper. A beta **EA** (`in-progress/ea/SKILL.md`) delegates everything and keeps a wiki.

The rule for allocating work is explicit. "The implementation agent has the most **context pressure** ... The review agent has the least ... the review agent should be responsible for imposing coding standards, not the implementation agent" (`retro/SKILL.md:30-34`).

The beta software factory recasts these roles as triggered tasks, among them Explore, Implementer, Automated review, Rework, Ratchet, Fix and Retro (`in-progress/software-factory/EXAMPLE-TASKS.md`).

## Workflow and gates

The main flow, with the artifact each step produces (`ask-matt/SKILL.md:15-40`):

1. **grill-with-docs** (grilling plus domain-modeling) produces a shared understanding in the conversation.
   - GLOSSARY.md is edited "right there. Don't batch these up" (`domain-modeling/SKILL.md:62`).
   - An ADR is written only for decisions that are "Hard to reverse", "Surprising without context" and "a real trade-off" (`ADR-FORMAT.md:36-38`).
   - Gate: "Do not act on it until the user confirms you have reached a shared understanding" (`grilling/SKILL.md:30`).
2. **prototype** (optional) produces a throwaway branch that answers one question.
3. **to-spec** produces an issue with Problem, Solution, a long list of User Stories, Implementation Decisions, Testing Decisions and Out of Scope.
   - Test seams are agreed with the user: "Use the highest seam possible ... the ideal number is one" (`to-spec/SKILL.md:15`).
4. **to-tickets** produces slices that are "demoable or verifiable on its own" and "sized to fit in a single fresh context window" (`to-tickets/SKILL.md:32-33`).
   - Wide refactors go expand-contract instead (:40).
   - The user is quizzed on the slices until they approve.
5. Implementation takes one of two forms.
   - **implement** (118 words, my count): run tdd at the pre-agreed seams, typecheck often, run the full suite once, "commit your work", then code-review "all commits made in this session. Commit any fixes on top" (`implement/SKILL.md:11-17`).
   - **implement-spec**: an integration branch, a fresh implementer per ticket in its own worktree, a merger, then a recomputed frontier. It ends with one code-review, and every fix goes "in a single fresh implementer subagent".
6. **code-review** diffs against a fixed point (`git diff --merge-base` plus untracked files, :21), runs both axes in parallel, and says "Do not merge or rerank findings".
7. **pr** produces a description with:
   - the smallest useful visual;
   - before/after evidence ("Screenshots are S-tier", execution evidence "A-tier");
   - a one-way or two-way door call, with blast radius (`pr/SKILL.md:26,162-168`).
8. **retro** runs inside the session it reviews, before you clear it (`ask-matt/SKILL.md:38`).

**Ways in:**
- triage;
- diagnosing-bugs;
- wayfinder ("Plan, don't do"), which charts a fuzzy effort as one map issue ("an index, not a store") of question-tickets, each "sized to one 100K token agent session", and says "never resolve more than one ticket per session" (`wayfinder/SKILL.md:11,57,105`).

**Upkeep:** improve-codebase-architecture, run "once every few days ... a survey, not a rescue" (README.md:211).

**Context gates:**
- "Keep steps 1 to 3 in **one unbroken context window**" (`ask-matt/SKILL.md:38`).
- `PHASE-BOUNDARIES.md` gives an ordered tree of moves (Continue, /clear, /handoff, subagent, /compact). The reason: "Every move except **Continue** turns a **primary source** into a **secondary source**" (:44).

**Unreleased changesets harden the implement-to-review boundary:** implement "commits before calling code-review, which only diffs committed work" (`.changeset/implement-commit-before-review.md`), and review fixes get a fresh implementer too (`.changeset/implementer-fresh-per-ticket.md`).

## Token and cost controls

**Invocation economics.**
- A model-invoked description is "permanent context load in exchange for discoverability". A user-invoked skill has "Zero context load, but it spends cognitive load" (`writing-for-agents/SKILL-MECHANICS.md:9-10`).
- 16 of the 27 skills are user-invoked (`docs/engineering/ask-matt.md:57`; I confirmed this by grep).
- Aliases are thin: grill-me is 22 words and grill-with-docs 35 words (my counts).

**Pointers instead of duplication.** Agents pass context pointers rather than copying material (`implement-spec/SKILL.md:17`). "The pointer's _wording_, not its target, decides when the agent reaches the material" (`writing-for-agents/SKILL.md:12`).

**Ticket size is the budget lever.**
- "a non-trivial ticket exceeding 100k tokens is normal ... split it rather than raising the effort level" (`docs/engineering/implement.md:69`).
- The "smart zone" is about 150k tokens (`ask-matt/SKILL.md:40`), revised up from about 120k (CHANGELOG.md:210).

**Shared language.**
- Before: "a lesson inside a section of a course is made 'real'". After: "the materialization cascade". The README claims the agent "spends fewer tokens on thinking" (README.md:158-173).
- This is contested. An agent may respond the same way to plain English, so "the glossary's value is keeping you and your reviewers aligned" (`docs/engineering/domain-modeling.md:73`).

**Keep always-loaded files sparse.** CLAUDE.md and AGENTS.md should be used "incredibly sparingly, usually only for navigation pointers". CODING_STANDARDS.md is "read during review, not implementation" (`retro/SKILL.md:41-42`).

**Pruning.**
- A document that restates the environment is a "cache".
- The no-op test asks whether a sentence changes "behaviour versus the default"; if it doesn't, delete the whole sentence (`writing-for-agents/SKILL.md:79-81`).

**Rejected controls.**
- An "Under 400 words" cap on the reviewer "silently dropped findings on large diffs" and was removed (`.changeset/code-review-no-word-cap.md`).
- Guards against subagent recursion written into skill prose cost "tokens on every run" (`.out-of-scope/subagent-recursion.md:7`).

**Orchestration choice.** For work that runs unattended ("AFK"), a deterministic loop is "faster, cheaper, and more reliable, because no agent makes the orchestration decisions" (`docs/engineering/implement-spec.md:64`). For the factory, "budget per run rather than per request" (`OBSERVABILITY-PLATFORMS.md:35`).

## Multi-model use

The repo prescribes no cross-lab review. It claims to be model-agnostic (README.md:19), ships an `agents/openai.yaml` for each skill, and installs into Codex and Copilot (`.agents/adr/0002`).

**Which model for which job.** Grilling "depends on the model's own knowledge of how systems break, so use your best one. Implementation mostly follows context, so a cheaper model is fine there" (`docs/productivity/grill-me.md:68`).

**Documented per-model quirks:**
- diagnosing-bugs over-triggers on GPT-5.6-Sol (`docs/engineering/diagnosing-bugs.md:60`).
- Codex forks the parent's context, so every dispatch says "fresh context window" (AGENTS.md:27).
- Weaker models skip the grilling gate (`docs/productivity/grilling.md:61`).
- A bias in quiz-answer position reproduced on Sonnet, Opus and GLM (`docs/productivity/teach.md:68`).

**Runners.** "Runner choice is per run" (`software-factory/RUNNERS.md:15`).

**Rejected.** A handoff to external frontier chat models (#414) and a /red-team spec review (#1051) were both turned down (`.out-of-scope/new-skills.md`).

**Where other labs would fit.** The natural slot is code-review's isolated axes. Every finding must cite a rule, a smell plus the code hunk, or a spec line, and the reports are never merged or reranked.

## Knowledge and memory

**GLOSSARY.md.**
- Holds project terms only, lists synonyms to avoid (`_Avoid_:`), and is "totally devoid of implementation details" (`domain-modeling/SKILL.md:64`).
- Known failures: it turns into "a running spec", it grows to "500 lines. 1,000. 3,000", and "an unreviewed, agent-authored glossary is worse than none" (`docs/engineering/domain-modeling.md:44,54,73`).

**ADRs.**
- One to three sentences each.
- A reversal gets a new ADR that names the dropped option. The old ADR is deleted: "Git keeps it" (`ADR-FORMAT.md:26`).
- The Status field was dropped because it went stale (#822).
- Rejected architecture candidates become ADRs "so future architecture reviews don't re-suggest it" (`improve-codebase-architecture/SKILL.md:70`).

**How long each artifact lives.**
- The spec is "a snapshot"; "GLOSSARY.md and ADRs are the files meant to last" (`docs/engineering/to-spec.md:54`).
- Research notes: "ADRs yes. Everything else archive or delete after done" (`docs/engineering/research.md:41`).
- Retro "is not a memory system ... It changes the environment so the mistake cannot happen again" (`docs/engineering/retro.md:51`).

**EA wiki.** This is Karpathy's LLM-wiki pattern, though he is not named.
- An `index.md` plus one page per topic, maintained by Ingest, Query and Lint.
- "Write history, not the present": cite the commit behind any claim about code, and never write a bare "currently" (`in-progress/ea/SKILL.md:36-46`).

**Gap.** "no record links each resolved answer to a spec, a ticket and a test. Later steps soften precise answers" (`docs/engineering/grill-with-docs.md:55`).

## Verification and safety

**TDD** (`tdd/SKILL.md:22-39`).
- "No test is written at an unconfirmed seam"; "Red before green"; "Refactoring is not part of the loop".
- Named anti-patterns include tautological tests and mock drift.
- Compliance is openly soft: "No instruction makes an agent comply 100% of the time, and stricter wording restricts the agent's creativity" (`docs/engineering/tdd.md:59`).

**Acceptance criteria must be falsifiable.** "name the observation that would show it false, and confirm it fails at the commit the implementer starts from" (`docs/engineering/to-tickets.md:77`).

**Debugging gate.** "No red-capable command, no Phase 2." If a failing (red) result was forced by mutating code, "diff against a pristine copy" (`diagnosing-bugs/SKILL.md:66,125`).

**Architecture rules enforced by a tool.**
- `in-progress/setup-ts-deep-modules` ships a dependency-cruiser config covering entry-point boundaries, tests through entry points, and no cycles.
- Step 6 is "Prove the rules bite ... a config that doesn't fail on a violation is worthless" (:79-84).
- The docs have drifted from this: `docs/engineering/codebase-design.md:52` says the skill "ships no lint rule".

**Ratchet.** A mechanical violation gets "a deterministic check, full stop" (`retro/SKILL.md:19`), because "a check can fail and a sentence in a standards file can't" (`docs/engineering/retro.md:29`).

**Honest limits of review.** "Sub-agent output is a hypothesis, not evidence." "There is no convergence guarantee ... Do not run it in a loop until it comes back clean" (`docs/engineering/code-review.md:73,77`).

**Incidents:**
- code-review recursion reached more than 50 agents (:61).
- An agent wrote "this map carries execution" into its own Notes, then built on a live server (`docs/engineering/wayfinder.md:69`).
- Worktrees silently skip gitignored fixtures (`docs/engineering/implement-spec.md:68`).
- Agents filed specs into the upstream repo (#541-550). The fix is the instruction "File issues only into the user's own repo" (`setup-matt-pocock-skills/issue-tracker-github.md:19`).

**Guardrails.**
- "The harness should be responsible for stopping infinite subagent loops, not skills" (`.out-of-scope/subagent-recursion.md:7`).
- The git-guardrails PreToolUse hook is frozen and has known holes (`.out-of-scope/frozen-misc-skills.md`):
  - it can be bypassed with `git -C <dir> push` (#301);
  - it "fails open without jq" (#898).
- The wizard keeps secrets out of the model's context: the agent writes a script and the human runs it (`docs/engineering/wizard.md:59`).

**Factory brakes** (`software-factory/SKILL.md:56-62`).
- "Every trigger is an accelerator. Accelerators without brakes make a slop cannon."
- There are three brakes: automated checks, automated review and human review.
- "cap every loop of runs at a few tries before a human".
- "fixes never chain" (`EXAMPLE-TASKS.md:66`).

**The repo's own CI** checks only SKILL.md frontmatter (`.github/workflows/check.yml`); syncing the README, plugin list and router is prose-enforced.

## Measured evidence

| Claim | Value | Source | Caveat |
|---|---|---|---|
| Smart zone | ~150k tokens (was ~120k) | ask-matt/SKILL.md:40; CHANGELOG.md:210 | rule of thumb, no method given |
| Tokens per non-trivial ticket | >100k normal; one ticket used 150k | docs/engineering/implement.md:67-69 | anecdotal |
| Wayfinder ticket budget | one 100K-token session | wayfinder/SKILL.md:57 | design target |
| Research recursion | ~450k tokens over 3 overlapping runs; the duplicate finished ~30 min later | docs/engineering/research.md:35 | one reporter |
| code-review fan-out | >50 agents | docs/engineering/code-review.md:61 | one report |
| Unrequested redesign | 100k tokens | docs/engineering/codebase-design.md:54 | one user |
| Review and fix loop | ~4 hours for a 5-ticket feature | docs/engineering/implement-spec.md:48 | one user |
| Horizontal slicing | 26 tickets, ~20 runs per closed ticket, ~3/4 of them rework | docs/engineering/to-tickets.md:29 | one team's post-mortem |
| Grilling rounds | 13 questions in ~3 rounds | docs/productivity/grilling.md:5; CHANGELOG.md:230 | illustrative |
| Ordinary grilling session | 46 questions in 4 rounds | docs/productivity/grill-me.md:49 | typical, not measured |
| Missed by prose reviews | a dozen breaking changes | docs/engineering/code-review.md:73 | one team |
| Instruction-level fix failed | correct answer in slot A 33/33 times across 9 lessons | docs/productivity/teach.md:68 | quiz bias (#335) |
| Over-planning | 27 tickets charted; stale by the 13th | docs/engineering/wayfinder.md:71 | user report |
| User-invoked skills | 16 of 27 | docs/engineering/ask-matt.md:57 | confirmed by grep |
| Throttles | retro on ~1 in 5 sessions; retro task on 1 merged PR in 10 | ea/SKILL.md:23; EXAMPLE-TASKS.md:78 | design defaults |
| GitHub rate limits | App 5,000 vs GITHUB_TOKEN 1,000 requests/hour | GIT-HOSTS.md:83 | as of 2026-10 |

## Ideas to adopt, adapt or avoid for Connor's protocol

**Adopt**
1. **Grilling** in rounds, with recommended answers, a split between facts and decisions, and a confirmation gate. Record the gate as an artifact the MCP checks, because weaker models skip it.
2. **Tickets** as tracer-bullet slices sized to one fresh window, with blocking edges and a "what can I demo?" line. Each acceptance criterion must fail at the base commit.
3. **Review discipline**: commit before review, review in a fresh context, and use two axes where every finding cites its source and nothing is reranked. This is the slot for reviewers from other labs: add them as extra axes or parallel models, with reports shown side by side.
4. **Standards placement**: the reviewer owns the standards, AGENTS.md holds pointers only, and retro turns mechanical misses into checks once a human approves. This cuts implementer tokens and ratchets quality.
5. **Mechanical architecture checks**: dependency-cruiser deep-module rules plus "prove the rules bite" for the pilot app's npm workspaces. Generalise the idea so every new gate must first show it can fail.
6. **Debugging gate**: from diagnosing-bugs, require a command that can fail on the bug before any fix, and diff against a pristine copy when a failure was forced by mutation.
7. **Factory brakes**: add one trigger at a time, throttled; cap loops; never chain fixes; and answer the five task questions, including "What stops two runs doing the same work?".
8. **Prompt style**: use writing-for-agents (pointers, the no-op test, progressive disclosure, checkable completion criteria) as the style guide for the protocol's own prompts.
9. **Memory**: date every wiki claim in homebase memory and cite a commit for code claims. Keep ADRs as the durable record of decisions.
10. **Repeatability**: pin installs to a full SHA with `skills-lock.json` (README.md:97-103). Apply the SCOPE.md bar to protocol changes and keep `.out-of-scope/`-style records of what was rejected.

**Adapt**

11. **Orchestration (implement-spec)**: keep fresh implementers and context pointers, but let deterministic code (an MCP state machine or CI) own merges, frontier tracking and the single review-fix pass. Matt's own docs call agent orchestration the slower, costlier choice for unattended work.
12. **TDD evidence**: keep red-green at agreed seams, but require evidence that red came first, such as a failing-test commit or a captured failing run, rather than trusting prose.
13. **Glossary**: use it where naming boundaries matter, cap its size and require human review. Don't bank token savings until measured.
14. **Traceability**: add the link the repo lacks, from decision to spec line to ticket criterion to test.
15. **Model choice**: use the best model for grilling and review and a cheaper one for implementation, and keep notes on each model's quirks.

**Avoid**

16. **Word caps on review output**: they silently drop findings. Control cost through ticket size and review scope instead.
17. **Prose-only guards**: recursion guards in skill text and regex git hooks are not enough. Enforce agent count, nesting depth and budget in the MCP or harness, with fail-closed permission rules.
18. **Self-exemption**: never let an agent write its own exemptions. Protocol configuration stays behind a human gate.
19. **Review-until-clean loops**: run one pass, act on the findings that cite a source, then stop.
20. **Big maps planned up front**: bound the destination and prototype early.

## Open questions

- How can "red first" be made observable without the stricter wording Matt says hurts results?
- Does a glossary reduce tokens, or only human confusion? Nothing in the repo measures it.
- Where should lab state live: GitHub issues, a local `.scratch/` folder, or homebase D1? Local markdown "tends to persist by accident" (`docs/engineering/wayfinder.md:78`).
- What stop rule ends a review-fix loop that never converges, and which layer enforces it?
- How should reports from several labs be combined without reranking, and who settles disagreements between them?
- Do cloud Claude Code sessions support implement-spec's background worktree subagents, given that gitignored fixtures are skipped there?
- The wizard and the HITL scripts are bash. What is the Windows path?
- How will the protocol's effectiveness be measured, given that the repo admits "There is no automated eval" (`docs/productivity/writing-for-agents.md:47`)?
