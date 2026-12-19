# gstack: evidence, cost economics, model policy, second-model review, memory

Source: read-only clone of `garrytan/gstack` (VERSION `1.112.1.0`; head `b182f30`, "...for v1.113.0.0 (#5610)"), read 2026-12-18. No scripts run. `garrytan/gstack-evals` is cited only where gstack's docs link it; I did not open it.

## Overview

gstack is a 67-skill pack (10 "Core" installed by default) that makes Claude Code or Codex play a software team, plus a factory layer ("Capy" crews) that merged 4,552 PRs in four weeks. Its reference value is the measurement culture more than the roles:
- Every skill carries an Evidence label: helps, no difference, hurts, safety, untested (`docs/skills.md:44`).
- Losers are deleted: "A gstack skill stays only while it beats asking the agent plainly" (`docs/cut-skills.md:3`).
- The README leads with preregistered results, nulls included (`README.md:12-19`).

Its own month audit concludes "plain prose, smaller scopes, and deleting losing machinery outperformed added agent ceremony" (`docs/research/2026-12-month-agent-trace-compendium.md:10`, hereafter `compendium`). Diff review is the main exception: structured, multi-model readers measurably pay.

## Roles

- **Core skills** (`docs/skills.md:44-70`): /office-hours (premise challenge, design doc), /autoplan (CEO, design, DX, eng reviews; one approval), /plan-ceo-review, /plan-eng-review, /review ("Staff Engineer"), /qa (real browser plus regression test), /gstack-ship ("Release Engineer": tests, review panel, docs audit, PR receipt), and the /careful, /freeze, /unfreeze guards.
- **Ship review panel:** first-pass adversarial reader; specialist batch (api-contract, data-migration, performance, security, testing and more; `review/specialists/`); Red Team; outside-voice second model; targeted reader for money, gate, auth and secret code; fix-check; docs audit.
- **Factory roles** (`capy/README.md`): Owner answers in one word ("rec", "do it"); a Captain coordinates each repo; Lanes get one machine, one branch and named files, never sharing a file; peer Captains route findings, "not chatter".
- **Model tiers:** "Use a frontier model to challenge a plan, then a smart model to build it" (`docs/model-policy.md:3`).
- **Evidence by role:** only /review is labelled "helps"; /plan-ceo-review is "no difference"; most others "untested" (`docs/skills.md:44-70`). "The plan reviews have not shown a measured gain yet" (`README.md:164`).

## Workflow and gates

**Blocking floor** (`docs/review-policy.md:~11-34`): "A finding is blocking when it is a CRITICAL defect: it would fail a test, break production, or lose data or secrets." "NO FINDINGS is a result." Missing reviewer output is incomplete coverage, which blocks; "the cap approves nothing" (`:25`). Data loss, trust-boundary bypass and uncapped spend are always CRITICAL. "Independent agreement between reviewers is the strongest signal" (`:34`).

**Convergence:** pass 1 reviews the whole diff, later passes only `RANGE_BASE..HEAD`. A durable branch gate caps rounds at two (`PR_ROUND_CAP`, `HUMAN_DISPOSITION_REQUIRED`). The final head always gets a full review, because a diff-only re-check found 22/24 seeded faults but 0/8 real ones, which lived outside the diff (GST-2673, `docs/review-policy.md:144`, `docs/evals/pr-round-count-results.md:16-22`).

**Verbatim dispatch:** "with briefs the parent filled in by hand, only 37 of 112 dispatched prompts matched the rendered ones, and the arm lost blockers" (`docs/review-policy.md:1311`). Now briefs are rendered and hash-checked (`BRIEF_MISMATCH`), outputs hashed into `merged.jsonl`, and the lead cannot drop or lower a finding without a reason (`JUDGMENT_REJECTED`).

**Skill gates** (opt-in Stop hooks, `docs/skill-gates.md`): built because "Opus 5.5 told to run /autoplan in a one-shot session with no human spent about 20 times a plain session and still showed none of autoplan's phases (... 0 of 23)" (`:62`). Caps: 3 blocks per step, 12 per run, then the stop goes through marked `exhausted` (`:56,82,95`). Hook timeout is 25 s, above the 20 s internal deadline, because Claude Code treats a killed hook as "allow" (`:127`). `report --expect armed` catches unarmed gates (`:133`).

**Routing** (`docs/skill-routing-and-contracts.md`): a routing hook loaded the skill in 45/60 and 48/60 unattended sessions vs 39/60 for a CLAUDE.md section. Scoring all skills' triggers misrouted 17 of 32 non-fit prompts; four routed skills misrouted 4.

**PR receipt** (`docs/pr-receipt.md`): head-bound footer "(sha: reviewed, second-model reviewed, tests run)". The second-model claim needs a different family to complete and pass validation; the footer is removed on void; "not a cryptographic signature".

**Factory flow** (`capy/README.md`): /gstack-ship at the final head, READY, then the Captain's merge train (one paid gate per up to 5 PRs, `--match-head-commit`). Flaky tests get one rerun at the same tree; a red main is reverted.

## Token and cost controls

**Context bill** (`docs/context-bill.md:7-27`; CI-checked by `bin/gstack-context-bill --check`):

| Item | Size |
|---|---|
| Core-10 skill descriptions, always loaded | ~2,207 tok |
| All 67, always loaded | ~9,109 tok (default install saves ~6,828) |
| /gstack-ship full run | ~95,436 tok (2,739 body + 92,697 on demand, 20 files) |
| /design-review body (heaviest) | ~18,988 tok; re-sent as cached input ~189,880 over 10 turns, ~474,700 over 25 |

Offline estimates: 7.4% mean error, up to ±40% worst file (`:7`).

**Prose bill** (`docs/prose-bill.md:28-31,80-84`): `--budget <tokens>` fails CI on oversized always-loaded prose. W102 flags "prose-only invariants" with no hook, test or CI behind them: "Prose alone is easy for an agent to miss or forget; deterministic enforcement makes the rule stick and lets the prose shrink to a short pointer."

**Ship budget** (`docs/ship-budget.md`):
- An admission cap, not a ceiling: admit only if `used+reservations+unknown+projection+2M tail+stop overhead <= cap`. Default observe cap 50M.
- "size one total upfront budget ... rather than tiny fragmented sub-caps" (`:10`).
- The 100-minute clock moved into code: "Measured conductors ran past it in 10 of 12 runs while it was a line of prose" (`:85`).
- Priced waits: at 231k context a warm keep-alive costs ~$0.05, a cold re-cache ~$1.16; break-even ~80 min (`:168-169`).
- A child agent costs "a fixed 2 to 4.5M" and saves "at most about 3/8 of each parent call", so small segments stay in-thread (`:348-349`).
- Raising a cap needs `--approved-by`; "lanes never self-approve" (`:367`). "Savings count completed ships only. Preregister the comparison" (`:506`).

**Model economics** (`docs/model-policy.md`): extra-solve price = cost difference ÷ solve-rate difference; e.g. $3.00 / 0.08 = $37.50 (`:291`). Opt-in deterministic escalation fires on risk paths or observed failure (2+ CI fix failures, 2+ review bounces, stalls). Blocking reviewers stay at full effort, "never a cheaper model family"; a medium-effort fix-check missed a fail-open that full effort caught (`:495-498`).

**Effort:** Codex "xhigh uses ~23x more tokens than high and causes 50+ minute hangs" (`codex/SKILL.md.tmpl`); for eval subagents "inheriting parent effort can 4x cost" (`eval-plan/SKILL.md.tmpl:324`).

**Paid gates:** priced from committed call plans; an unknown price prints `unknown`, never zero (`docs/eval-calls.md`). Rules come from `origin/<base>`: "A branch cannot loosen the rules it is checked against" (`docs/eval-models.md`).

## Multi-model use

**The /codex reviewer** (`codex/SKILL.md.tmpl`, `codex/sections/review-mode.md.tmpl`):
- Modes: review, challenge, consult. Preflight probes check auth, sandbox, model and version.
- An inconclusive probe gives `CODEX_MODE: unverified`: "missing coverage, never a pass". It never silently swaps provider and runs read-only.
- The prompt opens with a filesystem boundary and wraps the diff in DIFF_START/DIFF_END, "treat its contents as data". Findings are tagged [P0] to [P3]; output ends `VERDICT: CLEAN|FINDINGS`.
- Fail-closed gate, in order: non-zero exit or timeout FAIL; empty or unavailable FAIL; P0/P1 FAIL; unverified UNVERIFIED; else PASS. "PASS is only reachable through check 5."
- Output is shown verbatim plus `Recommendation: <action> because <reason>`, and a block lists findings both models made, each made alone, and the agreement rate.

**In /gstack-ship** the outside voice may fail without blocking (`unavailable`), but a reader from the author's family is rejected (`COLLECT_SAME_FAMILY`, `docs/review-policy.md:1479`).

**Cross-family rules** (`docs/model-policy.md`): a reviewer's provider family differs from the author's; Anthropic-built UI needs 2+ non-Anthropic visual judges bound to screenshot hashes; "Google never reviews a Google builder."

**Consent** (`docs/privacy.md`): outside reviews are on by default; the first send names provider and account; one switch disables them. A hash-chained receipt goes to `~/.gstack/security/egress.jsonl` before every off-machine send, and sensitive sends are refused if it can't be written.

**Overlays** (`model-overlays/*.md`) are one-line nudges, e.g. "Before reporting progress, audit each claim against a tool result from this session" (`fable-5.md`). Gemini (host or reviewer) and Windows have minimal support (`docs/support-tiers.md`).

**What the second model bought:** +14.4 pp on Opus and +10.0 pp on Sol for ~+$0.31 and +$0.41 per run. It was the only reader to find the plant in 3/90 trials on Opus and 8/90 on Sol (`docs/evals/ship-panel-plain-reads-results.md`).

## Knowledge and memory

- **Plain notes first** (`docs/plain-notes.md`), no hooks or daemons: a 10-line Owner Card (`~/.gstack/owner.md`, mode 0600); a project `notes/` folder (decisions.md, failed-approaches.md, open-work.md); and a CLAUDE.md/AGENTS.md snippet: "This work goes on over several sessions, and you will not remember this conversation in the next one..."
- **Learnings** (`learn/SKILL.md.tmpl`): JSONL entries (type, key, one-sentence insight, confidence, files); latest per key wins; pruning flags STALE (file gone) and CONFLICT.
- **gbrain** (`USING_GBRAIN_WITH_GSTACK.md`): Garry Tan's own Postgres/PGLite knowledge base for semantic code search and cross-session memory. Local, Supabase, or remote-MCP split; per-repo trust (read-write, read-only, deny); its CLAUDE.md block is written only after a round-trip capability check. Costs 0 tokens when absent, ~250 per planning skill when present (`docs/gbrain-write-surfaces.md`). Sync pushes an allowlisted subset to a private git repo; credentials never leave; "No daemon" (`docs/gbrain-sync.md:1-30`).
- **Memorable** (`docs/memorable-workflow-memory.md`): optional third-party recall hook; consent off by default; receipt before each hand-off; 8 KiB and 4.5 s per hand-off; "Not deterministic replay."
- **Evidence** (`compendium:55-64`): plain notes +43.5 pp 7-day return accuracy (Codex), +41.2 (Claude Code); Owner Card +9.9 [+6.0, +13.7]; gbrain session import tied notes (Claude Code), trailed by 26.9 (Codex); plain SQL beat an auto-ontology by 5.4; raw logs beat lossy summaries by 63.0. Heavier memory earned its place for user isolation: 0/120 leaks vs 4 to 5/30 prompt-only; but when the whole conversation fits in context, pasting it beat gbrain (86.8% vs 70.9%) (`:64`).
- **MCP at scale** (`USING_GBRAIN_WITH_GSTACK.md`): tool search on picked the right tool 94.6% at 30 tools, 92.9% at 300; off, 85.4% at 300 at ~2× cost. Tools unlocked mid-session were rarely used (13/131, 0/131).

## Verification and safety

- **Test value bar** (`docs/test-value-bar.md`): each new test carries `Value: protects=...; fails_when=...; why_new=...; seam=...`. After-the-fact mock choreography and English-sentence pins are banned; a new regression test must fail on the base branch.
- **Test impact** (`docs/test-impact.md`): skip a test only when a traced key matches a main receipt; key code comes from the base ref, so "a branch can't change the rules that decide what it skips"; shadow mode first.
- **LLM judges failed at completeness:** "In bundles of 70-160 KB these judges do not detect a missing deliverable or input step." Replaced by deterministic `test/workflow-required-steps.test.ts` (`docs/evals/judge-controls-2026-10.md:69-82`).
- **Lab mode** (`docs/lab.md`): experiments in push-locked clones; a lab result never overrides a stable blocker.
- **ETHOS 8 to 11** (`ETHOS.md`): "A gap smaller than the variation is not a difference"; Earn Its Place (masked no-gstack arm, "Why null?", keep, fix method, or cut); fewer moving parts; "Unknown reversibility is not evidence."
- **Eval protocol** (`eval-plan/SKILL.md.tmpl`): "If nothing changes, don't run it" (`:34`); Stage-0 smoke under $25 before runs of $500+ (`:40-41`); prereg with masked arm, decoys, stop rules, held-out exposure, O'Brien-Fleming interim look (`:75`); judge from another family, 100+ hand labels, kappa ≥0.6 (`:120`); planted-bug self-tests, A/A noise check, SHA-locked grader; 310 s cooldown against prompt-cache leakage between arms (`:239`); pass@1 and pass^3 (`:242`).
- **Planted bugs** (`docs/evals/ship-panel-plain-reads-prereg.md`): real later-fixed bugs from after model cutoffs; hunks of ≤15 lines that fail the fix's regression test; label hash posted first; 100 decoys; frozen catch rule; "dropping cases after seeing their outcomes would select on the result."

## Measured evidence

**1. Ship panel vs plain reads** (Nov 23; `docs/evals/ship-panel-plain-reads-results.md`; `README.md:13`). 30 PRs × 3 trials = 90 per arm.

| Arm | Opus 5.5 caught | Opus $/run | Sol caught | Sol $/run |
|---|---|---|---|---|
| Panel | 71 (78.9%) | 1.60 | 58 (64.4%) | 1.19 |
| One plain read | 38 (42.2%) | 0.66 | 46 (51.1%) | 0.50 |
| Two plain reads | 54 (60.0%) | 1.30 | 47 (52.2%) | 1.00 |
| Two reads + second model | 67 (74.4%) | 1.61 | 56 (62.2%) | 1.41 |

Panel vs one read: +36.7 pp [+24.6, +48.7] Opus, +13.3 [-2.0, +28.7] Sol, ~2.4× cost. A second plain read added +17.8 on Opus, +1.1 on Sol. Caveats: the preregistered no-worse bar was unmet (two reads + second model minus panel: -4.4 [-14.8, +5.9] Opus), verdict KEEP (`:80`); judge kappa 0.51 < 0.6, so non-planted findings unscored (`:8`); detectable difference 14.6 pp on Opus (15 planned) and 25.1 pp on Sol; 17/30 Opus cases saturated (`:76-77`); 36/180 Sol plain runs zeroed by a frozen no-GitHub-fetch rule (`:21`); first 84 sessions voided for Codex web search (`:88`); all PRs from gstack itself.

**2. Dec 14 Stage-0 stop** (`README.md:13`): on saturated tasks plain GPT-6.3 Astra matched the v1.111.1.0 workflow on 12/12 outcomes; the workflow cost 7.43 to 10.99× API spend and 3.85 to 5.41× wall time, 93.6 to 95.9% of it on clean deliveries. "a feasibility stop ... not statistical equivalence"; one model, older revision.

**3. /review --army, Dec 5** (`README.md:15`; `compendium:40`): blockers on 10/30 sealed PRs vs 0/30 two-pass plain, +33.33 pp [+16.67, +50.00], p=0.00199; $2.95 vs $1.17 per PR; -70.7% cost per matched blocker vs prior redesign. Caveats: 0.63 false blockers per PR (36.7% precision) vs 0.03 plain; run `--no-voice`; the Dec 9 lean single-pass default is unmeasured.

**4. Nov 4 baseline** (`README.md:16`): 22/84 vs 3/84 at 8.9× cost; 41 of 42 bugs home-field; judge checked against a model, not people.

**5. Cross-repo replication** (`compendium:41`), 141 PRs: +13.5 pp Opus (35.5% vs 22.0%), +6.4 even vs 4 pooled plain passes; Sol +3.5 n.s.; installed-but-uninvoked /review flat; 25 of 48 "clean" controls held bugs.

**6. Passive installs and plan reviews** (`README.md:18`; `docs/context-bill.md:134`): Core-10 installed 82/120 vs 83/120 plain (Opus), 53/117 vs 51/117 (Astra); /plan-ceo-review +0.0 [-7.3, +7.2].

**7. Cut skills** (`docs/cut-skills.md`): /investigate +2.8 [-5.8, +11.4] at 43% more cost per fix; /cso 8/51 vs 12/51 plain. Test-first steps: -1.5 [-3.8, +0.9] despite 80% vs 3% adherence (`compendium:51`).

**8. Conductor fold** (`docs/evals/ship-conductor-fold-results.md`): conductor subagent vs in-thread $11.47 vs $11.54, 21/30 vs 22/30; no gstack 16/30 at $0.83 (~1/14 cost); only 9/60 runs reached the receipt.

**9. Verdict-line replay** (GST-2495, `docs/evals/verdict-line-replay-results.md`): 160/160 compliance, 96.9% parser agreement, 0 lost blockers in 80 trials (upper bound 3.8%), $15.61.

**10. Factory audit** (`docs/research/2026-12-four-week-factory-audit.md:7-43`): 4,552 PRs, 5 genuine reverts (0.11%), median 1.88 h to merge; Capy-linked 3,703 PRs, 1 revert, $147,832 ($30.68 median/PR). Escalation mid-flight solved 19/20 at $94.97 per solve; up front 74.1% at $214.74. Observational, no control; reverts are not bugs; spend excludes coordination.

**11. Operations** (`compendium:24,70,86-88,97`): a conductor subagent ate 69% of subagent spend; in-thread shipping cut those runs 954 → 5. Stage-0 smokes killed 13/20 tracks for $66.58. Cache hit rate 96.7%, per-turn cost -56.5%.

**12. Destructive guard** (`README.md:14`): caught 930/948 destructive commands (98.1%), asked or blocked on 0.39% of harmless ones. Exploratory replay, 98% Terminal-Bench sysadmin work; headless prompts become warnings.

**Failure modes** (`compendium` §3, `:105-151`):
- Self-plumbing creep: 38 to 45% of PRs changed gstack's own plumbing; the automated counter read 0.7% while a hand count found 24.2%.
- Planning ceremony: a 27-choice approval page hid the core limitation.
- Security theater: 4 rollbacks of over-careful guards.
- Mega-PR: 12 rounds, 108 subagents, 777.9M tokens, then closed.
- Un-gated evals: 104 of 150 runs cut off.
- Unrotated sessions: 500M to 3.57B input tokens, input:output 274 to 367:1 (up to 745.6:1); a stale wake costs ~19× a warm turn (`:146`).
- Bloated rulebooks: a 25,891-character always-on file; Codex truncates AGENTS.md at 32 KB, compliance -50.6 pp.

Thresholds (`compendium:164-166`): root instructions under 16K characters org-wide and 3K tokens per repo; input:output below 250:1; try to falsify for under $25 before spending $2,000.

## Ideas to adopt, adapt or avoid for Connor's protocol

**Adopt:**
1. **Blocking floor plus "NO FINDINGS is a result"**: stops review spirals and false-blocker churn.
2. **Exactly one cross-family second reviewer, enforced in code**: the cheapest measured add-on (+10 to +14 pp for ~$0.3 to 0.4/run). Fail closed on "unverified"; add a consent switch and pre-send receipts. Fits the multi-lab goal directly.
3. **CI budgets for always-loaded context and prose, plus W102's "a rule needs a hook, test or CI check"**: prose rules decay (10 of 12 runs overran the clock).
4. **Template-rendered, hash-checked briefs and a merge that can't drop findings without a reason**: hand-written briefs lost blockers.
5. **Orchestration in the thread, not conductor subagents**: same cost and quality, far fewer runs.
6. **Earn-its-place evals for every protocol part**: masked arm without the protocol, preregistration, Stage-0 under $25, third-family judge with kappa ≥0.6, decoys, delete what loses.
7. **Plain notes plus an Owner Card before memory infrastructure**: maps directly onto homebase memory.
8. **Rules read from the base branch; head-bound PR receipts.**

**Adapt:**
- Risk-scaled review depth, two-round cap, full review of the final head.
- Token admission caps instead of per-step caps, with cache-aware waits; recalibrate for cloud Claude Code, since gstack's constants are Capy-only.
- The extra-solve formula, with escalation on observed failure.
- Skill routing limited to a few skills.
- The test value card, applied to the pilot app's Playwright suite.

**Avoid:** multi-phase plan ceremonies (no measured gain); bloated always-on rules; mega-PRs; LLM judges for workflow completeness; unchecked automated governance metrics; unrotated long sessions; guards with no named harm.

**Watch:** the lean /review default and standalone second-model review (not re-measured); home-field bias across gstack's evidence; minimal Windows and Gemini support.

## Open questions

- Do the gains transfer to the pilot app's stack (TypeScript, React, Vite, Workers) and to cloud Claude Code sessions?
- What does triaging 0.63 false blockers per PR cost?
- Does a third lab's reviewer add anything beyond two? gstack has not tested this.
- What do the panel and second model find beyond planted bugs? The judge failed calibration, so it went unscored.
- Did the Dec 14 saturation result hold on Claude?
- Would the factory numbers survive a controlled comparison?
