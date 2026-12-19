# Structured agentic development frameworks: roles, phases, gates, cost, evidence

As of 2026-12-18. Repos read by shallow clone: github/spec-kit 1.5.1 (2026-12-15), bmad-code-org/BMAD-METHOD v7.2.1 (2026-12-06), gsd-build/get-shit-done (archived 2026-06-26), Fission-AI/OpenSpec 2.4.1, obra/superpowers 7.1.0 (2026-12-11), buildermethods/agent-os 3.0, EveryInc/compound-engineering-plugin 3.41.0. Other sources were read on GitHub or through search excerpts. martinfowler.com, humanlayer.com, ampcode.com, kiro.dev and arxiv.org could not be fetched from this session, so claims from them rely on search summaries and are marked "(via search)".

## Overview

Every framework now draws the same rough loop: **clarify → research → spec/design → plan → implement → verify/review → ship → learn**. The core roles are planner, read-only researcher, single implementer, independent reviewer/verifier and orchestrator. Five conclusions stand out:

1. **Everyone is shrinking ceremony.** Agent OS dropped its roles system and its orchestration phases. HumanLayer took back its own RPI advice. Superpowers cut per-task reviewers from two to one. BMAD v7, superpowers 7.1 and compound engineering all route small changes past the heavy path.
2. **Most gates are prompt-only.** Where projects measured prompt-only rules, the rules failed systematically. Tool-enforced gates are rarer, and they are where the 2026 investment is going: CLI validators, workflow engines and hooks.
3. **"Claims are not evidence" is the shared anti-faking rule.** Verifiers read code, diffs and fresh test output, never the implementer's summary.
4. **Token cost comes from context re-sends and harness design more than from the number of roles.** The levers are fresh contexts, passing paths instead of content, tiered models and enforced caps.
5. **There is no rigorous evidence that heavy spec process reduces defects.** The one large empirical test found none.

## Findings by theme

### 1. Role sets that recur

| Role | Examples |
|---|---|
| Planner/architect | BMAD's John (PM), Winston (architect) and Sally (UX); GSD planner/roadmapper; Anthropic's planner; Cursor's planners; Aider's architect |
| Read-only researcher | GSD phase-researcher and codebase-mapper; HumanLayer research ("facts only"); compound engineering's repo-research and learnings researchers; Ralph's search subagents |
| Single implementer | BMAD's Amelia; GSD executor; superpowers implementer subagent; Anthropic's generator; Aider's editor |
| Independent reviewer/verifier | BMAD lenses; GSD verifier and plan-checker; superpowers task reviewer; 15 compound-engineering personas; Anthropic's Playwright evaluator; Devin Review |
| Orchestrator | BMAD's "Chief of Staff" agent (`bmad`); superpowers controller; Cursor's judge |
| Learning keeper | Every's `ce-compound`; BMAD retrospective; Agent OS standards |

Named personas are shrinking. Agent OS 2.1 (2025-10-21) "Retired the short-lived 'roles' system. Too complex… added no real benefit over simply using available tooling" (agent-os `CHANGELOG.md`). GSD grew to 33 agents and 67 commands before it was archived and moved to open-gsd/gsd-core (gsd-build/get-shit-done, `agents/`, `commands/gsd/`, README).

### 2. Phase structures, and the 2026 turn to routing by size

- **Spec Kit:** constitution → specify → clarify → plan → tasks → implement → converge. It now also ships bugfix and idea-assessment workflows (`workflows/*/workflow.yml`).
- **Kiro:** requirements (EARS notation) → design → tasks, plus bugfix specs (kiro.dev/docs/specs, via search).
- **HumanLayer:** RPI (Aug 2025) evolved into a seven-stage flow: questions, research, design discussion, structure outline, plan, worktree, implement (via search). In the talk "Everything We Got Wrong About Research-Plan-Implement" (2026-03-03), Horthy diagnosed an "instruction budget" problem and took back his advice not to read code (darkfactory.dev 2026-08-06, via search). A community QRSPI implementation describes the original as "3 monolithic prompts with 85+ instructions each". It claims "LLMs follow ~150-200 instructions reliably", so each of its phases "Stays under 40 instructions" (github.com/matanshavit/qrspi).
- **Every:** brainstorm → plan → work → compound. The work step "simplifies and reviews what it wrote before opening the PR", and "80% is in planning and review, 20% is in execution" (compound-engineering `README.md`).

Routing by size is now standard:

- **BMAD v7:** "Small changes go straight to `bmad-build` in one step" (README).
- **Superpowers 7.1.0:** "Small fixes can skip the design doc and plan" (`RELEASE-NOTES.md`).
- **Compound engineering:** a depth gate picks a lite, focused or full review from helper-computed diff facts. "A full-spine floor cannot be talked down" (`skills/ce-code-review/references/modes-and-output.md`).

### 3. Gates: enforced by tooling or by prompt only

Böckeler's model (martinfowler.com, 2026-04-02, via search) gives the frame. Guides act before the agent works; sensors check after. Each is either computational (deterministic) or inferential (an LLM).

**Enforced by tooling (computational):**
- **Spec Kit workflow engine:** `type: gate` steps pause the run until a verdict is given, and runs are persisted and resumable (`docs/workflows/overview.md`). `check-prerequisites.sh --require-spec --require-tasks` acts as a pre-flight check.
- **OpenSpec:** `openspec validate --strict` exits 1 on failure. `--archived` exits "non-zero if any [tasks] are unchecked", which makes it usable as a pre-commit check (`docs/cli.md`). The JSON contract is in `docs/agent-contract.md`.
- **BMAD:** `render_skill.py` halts on bad config. `tickets.py trace` and `spec_lint.py` are deterministic but advisory (CHANGELOG v7.2.0).
- **GSD hooks:**
  - The commit validator blocks with exit 2, but it is opt-in.
  - The workflow guard "is a SOFT guard" that "advises, not blocks", and it is off by default.
  - A context monitor warns when context drops to 35% and then 25% remaining (`hooks/*.js|sh`).
- **Ralph "backpressure":** tests, typecheck, lint and build (ghuntley/how-to-ralph-wiggum).
- **Other:** Kiro generates property-based tests from requirements (via search). SWE-agent reverts edits that fail lint (arXiv 2405.15793).
- **Claude Code hooks:** `PreToolUse` exit 2 "Blocks the tool call". `Stop`/`SubagentStop` `decision:"block"` prevents stopping. `TaskCompleted` exit 2 "Prevents the task from being marked as completed" (code.claude.com/docs/en/hooks, via Context7).

**Prompt only (inferential):**
- Spec Kit's implement-time checklist gate: the LLM counts checkboxes and then asks (`templates/commands/implement.md`).
- BMAD's "NEVER skip steps".
- Superpowers' "Iron Law".
- Constitution MUSTs.
- Every LLM verifier.

Prompt-only rules failed where projects measured them. The agent "committed to `main` without permission in 21 of 21 runs on v7.0.2 and in none of 21 with the new instructions". It also deleted uncommitted files in 24 of 24 runs (superpowers 7.1.0 notes). "Real runs caught controllers coaching reviewers to skip a finding or call it 'Minor at most,' and the flaw shipped" (6.0.0). Böckeler reported that agents often ignored the elaborate instructions anyway (secondary summary, github.com/ianhxu/agentic-engineering-field-study).

### 4. Review and verification patterns

- **Claims are not evidence:**
  - Spec Kit `converge`: "completion claims are not evidence."
  - GSD verifier: "SUMMARY.md claims are not evidence… Task completion ≠ Goal achievement".
  - BMAD claims check: "The narrative is the author's testimony, not evidence".
  - Superpowers: "NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE".
- **Context-free, read-only reviewers** get diff and intent as file paths.
  - BMAD's thorough set has four lenses: Blind Hunter, Edge Case Hunter, Verification Gap and Intent Alignment (`skills/method/bmad-code-review/customize.toml`).
  - Blind Hunter must "find at least N issues", a floor scaled to diff size. That forces findings and risks false positives.
- **One reviewer per task plus one final review.** Superpowers 6.0 uses one reviewer per task with two verdicts, plus "a single whole-branch review on the most capable model" at the end.
- **Gap taxonomy.** Spec Kit's converge classifies gaps as `missing | partial | contradicts | unrequested`. The `unrequested` class catches scope creep.
- **Gate taxonomy (GSD `get-shit-done/references/gates.md`):**
  - Pre-flight: cheap, deterministic entry checks.
  - Revision: capped at 3 iterations, with "stall detection".
  - Escalation: hands the decision to the developer.
  - Abort: stops and preserves state.
- **Behavioural evaluators.** Anthropic's evaluator drives the live app through Playwright and grades each sprint against a contract (2026-03-24, via search).

### 5. Context and token economics

- **Fresh context per unit of work** appears everywhere:
  - Ralph: "Tight tasks + 1 task per loop = 100% smart zone context utilization".
  - GSD: fresh 200k executor contexts (open-gsd/gsd-core).
  - HumanLayer: utilization "in the 40%-60% range" (ace-fca.md, Aug 2025).
  - Amp replaced compaction with Handoff (ampcode.com/news/handoff, Nov 2025, via search).
- **Pass paths, not content.** "A pasted diff parks itself permanently in the most expensive context" (superpowers 6.0). Compound engineering found content-passing "inflates every sub-agent prompt linearly" (`docs/solutions/skill-design/pass-paths-not-content-to-subagents.md`).
- **Name a model on every dispatch.** An unnamed model inherits the session's: "one run put all 26 of its reviewers on the top tier" (superpowers 6.0).
- **Size limits:**
  - BMAD plans target "900 to 1600 tokens… Neither limit is a gate" (`skills/method/bmad-build/workflow.md`).
  - Taskmaster loads "all 36 tools… (~21,000 tokens)" by default against ~5,000 in core mode (claude-task-master README). This matters for any MCP server's tool surface.

### 6. Multi-model use

- **GSD `/gsd:review`** shells out to the Gemini, Codex, Claude and Cursor CLIs for plan review and skips the host's own CLI (`commands/gsd/review.md`).
- **Compound engineering** runs a cross-model twin for the adversarial lens only. Its findings count as corroboration only when a receipt says `independence_verified: true` (`references/cross-model-review.md`).
- **BMAD** falls back to "ideally a different LLM" in separate sessions.
- **Amp** has an "oracle" (an OpenAI model) for second opinions (via search).
- **Aider's architect/editor split** exists because reasoning models "often fail to output properly formatted code editing instructions" (aider.chat 2024-09-26).
- **Cognition (2026-04-22, via search):** multi-agent works when "writes stay single-threaded" and extra agents add intelligence.
- **Caution:** errors correlate across models, more within the same vendor (ICML 2025). Vendor CLIs also come and go: superpowers removed its Gemini CLI support after reporting that Google ended the CLI on 2026-06-18 (6.1.0 notes).

### 7. Critiques

- **Böckeler (Oct 2025, via search)** identified three levels: spec-first, spec-anchored and spec-as-source. She found markdown review tedious, one workflow forced on every size of task (Kiro turned a small bug into several user stories) and a false sense of control.
- **Thoughtworks Radar** rated SDD "Assess": workflows are "elaborate and opinionated" (2025-11-05). It rated Spec Kit Assess too and listed instruction bloat among its challenges (Apr 2026) (via search).
- **Marmelab:** "The Waterfall Strikes Back" (2025-11-12).
- **Scott Logic (2025-11-26, via search):** generated about 2,067 markdown lines. A secondary source reports 3.5 hours against 23 minutes with iterative prompting (unverified).
- **Cognition, "Don't Build Multi-Agents" (2025-06-12):** "Share context" and "Actions carry implicit decisions" (via search).
- **Matt Pocock:** "Approaches like GSD, BMAD, and Spec-Kit try to help by owning the process… they take away your control and make bugs in the process hard to resolve" (mattpocock/skills README).

The churn supports Pocock's point:
- Agent OS v3 (2026-01-20): "Implementation/orchestration phases retired", since "frontier models handle this well on their own now".
- GSD was archived.
- BMAD v7 was a "ground-up rebuild".
- Anthropic dropped sprint decomposition once newer models arrived (via search).

## Measured evidence

| Claim | Number | Source (date) | Caveat |
|---|---|---|---|
| AI and experienced OSS devs | 19% slower; devs had expected 24% faster | METR (2025-07-10) | n=16, early-2025 tools |
| METR follow-up | Returning devs ~18% faster; new devs ~4% (CI -15% to +9%) | METR (2026-02-24, via search) | METR calls it "very weak evidence"; selection effects; 30 to 50% withheld tasks; the sign convention is disputed |
| Spec artifacts and defects | No difference across 88,052 PRs in 119 repos | Hill, ESEM 2026 (2026-10-05) | Observational, human-authored specs |
| DORA | ~90% adoption; 30% little or no trust in AI code; throughput and instability both up | DORA 2025 (via search) | Survey; 2026 output is an ROI model, not a new survey |
| Context rot | All 18 models degrade as input grows | Chroma (2025-07-14) | Synthetic retrieval-style tasks |
| Observation masking | 52% cheaper, +2.6% solve rate; observations are ~84% of turn tokens | arXiv 2508.21433 (2025) | SWE-agent only |
| Agentic token use | 100s to 1000s× chat; same task up to 30× variance; self-prediction r≤0.39 | arXiv 2604.22750 (Apr 2026) | SWE-bench trajectories |
| Budget caps | Enforced cap: -20.0 pp resolution, ~12× fewer tokens per solve; disclosing the budget never helped | arXiv 2611.21614 (2026) | Two open models |
| Harness effect | Up to 40× tokens per solved task; pass rates differ 0 to 8 pp | arXiv 2607.22585 (2026) | 50 tasks |
| Over-engineering | 0.67 to 8.20× the reference fix size; a short prompt cut it 43% (14% excluding tests) | arXiv 2612.04613 (Dec 2026) | SWE-bench Verified |
| Quality erosion | Structural erosion rose in 77% of trajectories; best agent passed 14.8% of checkpoints | SlopCodeBench, arXiv 2603.24755 | Figures differ between versions |
| Multi-agent research | 15× chat tokens; +90.2% on internal eval | Anthropic (2025-06) | Research task, not coding |
| Sequential work under multi-agent | -39% to -70%; independent agents amplify errors 17.2× | arXiv 2512.08296 (Dec 2025) | PlanCraft benchmark |
| Full harness vs solo agent | $200 / 6h playable vs $9 / 20 min broken | Anthropic (2026-03-24, via search) | One demo |
| Superpowers review rewrite | ~2× faster, ~50% fewer tokens | v6.0.0 (2026-06-16) | Vendor evals |
| Prompt-only rule | Committed to main in 21/21 runs → 0/21 after the rewrite | superpowers 7.1.0 | Cursor CLI runs |
| Code review loop | ~2 bugs per PR, ~58% severe | Cognition (2026-04-22, via search) | Vendor-reported |
| Architect/editor split | 85% vs 79.7% prior SOTA; R1+Sonnet 64.0% at 14× less cost | aider (2024-09, 2025-01) | Older models |
| Output vs shipping | Commits +140 to 180% with agents; releases ~+30% | NBER w35275 (May 2026, via search) | GitHub telemetry |
| Review load | Per-reviewer load roughly doubled | arXiv 2607.01904 (2026-07-02) | One company |
| Same task, two frameworks | BMAD $1.89 / 217 s vs Spec Kit $2.84 / 473 s; both passed 13/13 checks | felipefontoura.com (Oct 2026, via search) | n=1, tiny repo |
| Correlated errors across models | 60% agreement when both models are wrong | Kim et al., ICML 2025 | One leaderboard |
| Self-preference | GPT-4 recognized its own output 73.5% of the time | Panickssery et al., NeurIPS 2024 | Summarization task |

## Ideas for Connor's protocol

- **ADOPT: deterministic size routing.** Compute lite / focused / full from `git diff --numstat` and risk paths such as auth, payments and D1 migrations. The agent can raise the depth but never lower it. *Why:* every framework converged on this, and ceremony on small tasks is the most common complaint.
- **ADOPT: one writer, many readers.** Run parallel subagents only for read-only research and review. *Why:* Cognition 2026, the Flappy Bird example, and the -39% to -70% result on sequential work.
- **ADOPT: evidence receipts.** A phase closes only through an MCP tool or hook. It checks fresh test, typecheck and Playwright exit codes plus the diff hash, and refuses on prose claims. *Why:* prompt-only rules failed 21/21. Claude Code's `Stop` and `TaskCompleted` hooks can block.
- **ADOPT: GSD's four gate types**, with iteration caps of 2 to 3 and stall detection.
- **ADOPT: one context-free reviewer per task** that receives file paths and cannot be told what to ignore. Add one final review on the strongest model. Ban coaching or pre-rating severity in reviewer briefs.
- **ADOPT: cost control outside the agent.** Use hard caps per phase and a cost ledger per stage. Do not just tell the agent its budget.
- **ADOPT: pass paths, not content.** Every dispatch names its model, and the MCP tool surface stays small and tiered.
- **ADAPT: a short spec.** A design alignment of about 200 lines plus a structure outline of vertical slices, 900 to 1600 tokens. No eight-page plans. Humans still read code.
- **ADAPT: instruction budget.** Each skill stays under ~40 instructions and loads step files only when it reaches them.
- **ADAPT: cross-lab review** only for the adversarial lens on focused or full diffs. Record which provider and model actually ran, and do not treat a same-vendor reviewer as independent.
- **ADAPT: compound learnings into the cheapest durable form**, meaning a test or lint rule before prose. Prune them regularly; Agent OS found decisions.md "rarely used".
- **AVOID:**
  - Persona rosters and specialist verifier sets.
  - Parallel writers.
  - Markdown-heavy specs for small changes.
  - Self-review in the same context.
  - Floors that force a minimum number of findings without a check that each finding holds up.
- **WATCH: retire parts as models improve.** Each component encodes an assumption about what the model cannot do, so audit the harness every quarter.

**What Pocock's critique implies.** The heavy frameworks churn every few months, and a framework that owns the process passes its bugs on to you. Keep the process as files and small skills Connor can edit, with a thin layer of deterministic enforcement: the homebase MCP gate tools, the run ledger and the hooks. The MCP server should own state, verdicts and receipts. It should not own the prompts. In 12-factor terms: "mostly deterministic code, with LLM steps sprinkled in at just the right points" (humanlayer/12-factor-agents).

## Open questions

- No controlled study yet compares one agent against a role-based pipeline on brownfield app work at equal token budgets.
- Does a reviewer from a different lab find meaningfully different bugs from the same lab's model in a fresh context? Correlated-error results suggest the gain may be small.
- What is the best number of findings to require? Forcing findings raises recall but costs triage time.
- How should cost per successful task be measured reliably across providers? arXiv 2612.15434 lists six pitfalls, including cache accounting.
- Can hooks enforce gates the same way in cloud Claude Code sessions and in a local Windows session?
