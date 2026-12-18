# Multi-lab model review for an engineering-lab protocol

Research date: 2026-12-18. Scope: how to add reviewers from other AI labs to a Claude-centred workflow. Covers adapters, aggregating findings, risk triggers, privacy, prices and a staged rollout. It is written for Connor's TypeScript stack: the homebase MCP (local stdio server plus a hosted Worker with D1) and the pilot app. gstack, Cursor plugins/pstack and mattpocock/skills have their own sibling reports and appear here only for comparison.

## 1. Overview

**Primary sources read**
- Shallow clones:
  - `karpathy/llm-council` (92e1fcc, 2025-11-22)
  - `BeehiveInnovations/pal-mcp-server` (7afc7c1, 2025-12-15, v9.8.2)
  - `openai/codex` (sparse, a49a570, 2026-12-18)
  - `openai/codex-plugin-cc` (db52e28, 2026-07-07)
  - `google-gemini/gemini-cli` docs (d2cc59a, 2026-12-17)
- Cloudflare docs, through the Cloudflare docs tool.
- The MCP 2026-07-28 spec.

**Secondary sources (search summaries only):** arXiv papers (arxiv.org was blocked here, so only abstract-level claims), vendor benchmark posts, OpenRouter and Vercel docs, and LiteLLM incident write-ups. developers.openai.com and geminicli.com were unreachable, so CLI behaviour comes from source code.

**Bottom line**
1. **Adapter.** In cloud Claude Code, the sturdiest adapter is an MCP tool on the hosted homebase Worker. It sends a diff bundle through Cloudflare AI Gateway, with the keys kept in Cloudflare, and returns normalized JSON findings.
   - CLI reviewers such as Codex explore the repo more deeply, but each container needs its own install and login.
   - MCP sampling is a dead end.
2. **Aggregation.** Run independent blinded passes, then normalize, dedupe, verify before fixing, refute with a different model family, and give a fail-closed verdict. Never drop a severe finding just because only one reviewer raised it.
3. **Cost control.** Pay for the second lab by risk tier.
   - The lift is real: +10 to +14 points on planted bugs for about $0.31 to $0.41 per run in gstack.
   - Running the full workflow on easy tasks is not: it cost 7.4 to 11× more for no outcome change.

## 2. Findings by theme

### 2.1 Reviewer-adapter architectures

| Adapter | Options (Dec 2026) | Strengths | Weaknesses in cloud Claude Code |
|---|---|---|---|
| CLI subprocess (agentic) | `codex exec review`; OpenAI `codex-plugin-cc`; Gemini CLI `-p`; PAL `clink` | Explores the repo, runs tests, uses the vendor's tuned review prompt | Install and login per container, hosts to allowlist, long runs, reads the whole repo (more data leaves) |
| API gateway (stateless) | Cloudflare AI Gateway, Vercel AI Gateway, OpenRouter, LiteLLM | One HTTPS call, schema-shaped JSON, central logs and budgets | Sees only the bundle you send; you own the rubric |
| MCP tool | PAL MCP; a homebase `review_diff` tool; MCP sampling | Any agent can call it and gets a compact result | Tool timeouts mean long reviews need async jobs; sampling is deprecated |

**Codex CLI**
- `codex exec review` takes `--uncommitted`, `--base BRANCH` or `--commit SHA`.
  - Each of these is declared `conflicts_with_all` with the custom `PROMPT` (`openai__codex/codex-rs/exec/src/cli.rs:382-410`). So steering text and a target cannot be combined.
  - `--output-schema` is "Not supported with review" (`cli.rs:101`).
- The built-in rubric only flags bugs "introduced in the commit (pre-existing bugs should not be flagged)". It adds: "If there is no finding that a person would definitely love to see and fix, prefer outputting no findings" (`codex-rs/prompts/templates/review/rubric.md:15,36`).
- Findings come as JSON with `confidence_score`, `priority` 0 to 3, `code_location` and an `overall_correctness` verdict (`rubric.md:77-87`).
- `--dangerously-bypass-approvals-and-sandbox` is described as "EXTREMELY DANGEROUS. Intended solely for running in environments that are externally sandboxed" (`codex-rs/utils/cli/src/shared_options.rs:57`).

**OpenAI's Claude Code plugin** (github.com/openai/codex-plugin-cc)
- `/codex:review` "gives you the same quality of code review as running `/review` inside Codex directly" and is "read-only".
- `/codex:adversarial-review` is "steerable" (README).
- It defaults to `sandbox: "read-only"` and `approvalPolicy: "never"` (`plugins/codex/scripts/lib/codex.mjs:67-68`).
- Its optional Stop-hook gate fails closed. Empty output, a 15-minute timeout, a non-zero exit, invalid JSON or an unexpected first line all block (`scripts/stop-review-gate-hook.mjs:70-140`).
- The README warns that the gate "can create a long-running Claude/Codex loop and may drain usage limits quickly".
- It authenticates with the local Codex login: a ChatGPT plan or an API key.

**Gemini CLI is a fragile dependency**
- Headless mode is documented: `-p`, `--output-format json|stream-json`, and exit codes 0, 1, 42 and 53 (`docs/cli/headless.md:39-45`).
- On 2026-05-19, Google announced that Gemini CLI is moving to Antigravity CLI (`agy`).
  - Individual and free access ended on 2026-06-18. Paid API-key and enterprise users keep access.
  - Sources: developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/ and github.com/google-gemini/gemini-cli/discussions/27274, both seen as search summaries.
- Headless API-key login for `agy` was reported as unsupported (github.com/google-antigravity/antigravity-cli/issues/78).
- Headless Plan Mode is not read-only: "When exiting Plan Mode to execute the plan, Gemini CLI automatically switches to YOLO mode" (`docs/cli/plan-mode.md:488-497`).
- In non-interactive mode, `ask_user` is treated as `deny`. The docs call `deny` "the recommended way to exclude tools" (`docs/reference/policy-engine.md:152-156`).
- Conclusion: reach Gemini through the API.

**PAL MCP**
- `consensus` blinds each model: "Use continuation_id=None for blinded consensus - each model should only see original prompt + files" (`tools/consensus.py:588`).
- `codereview` skips the second-model check only when `review_validation_type` is `"internal"` (`tools/codereview.py:436-442`).
- The `clink` presets run Codex with `--dangerously-bypass-approvals-and-sandbox` and Gemini with `--yolo` (`conf/cli_clients/codex.json`, `docs/tools/clink.md:7,141-149`).
- The last upstream commit was on 2025-12-15. A community fork cites unanswered upstream maintainers (search summary).

**MCP sampling**
- The 2026-07-28 spec says it is "Deprecated as of protocol version 2026-07-28 (SEP-2577)… New implementations SHOULD NOT adopt it" (modelcontextprotocol.io/specification/2026-07-28/client/sampling).
- Claude Code never supported it (github.com/anthropics/claude-code/issues/1785).
- Even if it did, sampling borrows the host's model, which here is Claude, so it adds no diversity across labs.

**Gateways**
- **Cloudflare AI Gateway**
  - Exposes OpenAI- and Anthropic-shaped endpoints: `/ai/v1/chat/completions`, `/ai/v1/messages` and `/ai/v1/responses` (developers.cloudflare.com/ai-gateway/usage/rest-api/).
  - Also has a Worker binding: `env.AI.run('openai/…', …, {gateway:{id}})` (…/usage/worker-binding-methods/).
  - Your own provider keys (BYOK) sit in Secrets Store (…/configuration/bring-your-own-keys/).
  - Setting `byok_only: true` blocks falling back to Cloudflare-managed keys (changelog 2026-09-14).
  - Unified Billing charges provider prices plus a 5% fee on credit purchases (…/features/unified-billing/).
- **Vercel AI Gateway** charges list price with no markup, BYOK included (vercel.com/docs/ai-gateway/pricing).
- **OpenRouter** charges a 5.5% fee on credits. BYOK has a monthly allowance, then a 5% fee (openrouter.ai/blog/announcements/simplifying-our-platform-fee/).
- **LiteLLM** shipped two compromised releases in 2026:
  - 1.82.7 to 1.82.8 in March (docs.litellm.ai/blog/security-update-march-2026)
  - 1.107.0 in October (helpnetsecurity.com/2026/10/22/litellm-compromised-supply-chain-attack-pypi-docker/)

**Fit for cloud sessions.** This session's environment settings make configured MCP servers reachable by default; other hosts must be allowlisted. So a review tool on the hosted homebase Worker needs no new session secrets or hosts, while a Codex CLI adapter needs an install step, `api.openai.com` allowlisted and an API key as an environment secret. The GitHub MCP server here also exposes `request_copilot_review`: a zero-integration PR reviewer whose model family you do not control.

### 2.2 Aggregating findings

- **Schema.** Two primary schemas already overlap. Use their union, plus `reviewer_family`, `evidence` and `status` (unverified / confirmed / refuted).
  - Codex rubric: title of 80 characters or fewer, body, confidence, priority, line range and overall verdict.
  - The plugin's `review-output.schema.json`: `verdict: approve|needs-attention`, `severity: critical|high|medium|low`, `file`, `line_start`, `line_end`, `confidence` and `recommendation` (`plugins/codex/schemas/review-output.schema.json`).
- **Independent first opinions.**
  - PAL blinds each model with `continuation_id=None`, and llm-council's Stage 1 runs in parallel.
  - llm-council hides model names during peer ranking so a model "can't play favorites" (README). But the chairman prompt re-attaches `Model: {result['model']}` (`backend/council.py:133-138`), which lets self-preference back in.
  - Bugbot first ran 8 parallel passes, each with the diff in a random order. It kept bugs that more than one pass found, then applied a validator model and dedupe (cursor.com/blog/building-bugbot, 2026-01-15).
- **Vote instead of debate.** Majority voting accounts for most of the gains from multi-agent debate, and debate on its own behaves as a martingale (Choi et al., NeurIPS 2025, arXiv 2508.17536). Independent passes plus a vote are cheaper than debate rounds.
- **But do not vote away rare catches.** In gstack, the second model "was the only reader to find the plant in 3/90 trials on Opus and 8/90 on Sol" (`docs/evals/ship-panel-plain-reads-results.md`, via the sibling report `gstack-evidence-economics.md`). A majority rule would have thrown those away. Send single-reviewer P0/P1 findings to verification instead.
- **Verify before fixing.**
  - A P0/P1 becomes `confirmed` only with an executable reproduction: a failing test, a type error, or a concrete input trace.
  - Fixes come after confirmation.
  - This matches Codex's "provable" bar and gstack's gate, where "PASS is only reachable through check 5".
- **Try to refute each finding.**
  - Codex's adversarial prompt says "break confidence in the change… Do not invent files, lines, code paths" (`plugins/codex/prompts/adversarial-review.md`).
  - Turn that stance around: a family other than the one that raised a finding tries to disprove it.
  - Debate helps weaker judges: 76% for LLM judges and 88% for humans, against 48% and 60% without it (Khan et al., ICML 2024, arXiv 2402.06782).
  - Never let the author's own family alone dismiss a P0/P1 raised by another lab.
- **Fail closed.**
  - A reviewer that is unavailable, times out, or returns empty or unparseable output means UNVERIFIED, never PASS.
  - llm-council does the opposite. `query_model` returns `None` on any exception (`backend/openrouter.py:53`), and its CLAUDE.md says "Never fail the entire request due to single model failure". That is fine for chat but wrong for a gate.

### 2.3 When a second lab pays

**Evidence for**
- gstack:
  - +14.4 pp on Opus and +10.0 pp on Sol in planted-bug catch rate, for about $0.31 and $0.41 more per run.
  - On other repos, +13.5 pp on Opus (35.5% vs 22.0%) and +3.5 pp on Sol, which was not significant.
  - Source: sibling report, citing `compendium:41`.
- Research: more capable models make more correlated errors, and judges favor models similar to themselves (Goel et al., ICML 2025, arXiv 2502.04313).

**Evidence against blanket use**
- gstack retired cross-family reading of decision trails after it "caught one finding in 17 reads" (`docs/unattended.md` L1215).
- The full workflow cost 7.43 to 10.99× plain spend on saturated tasks (gstack `README.md:13`, as given in the sibling reports).
- `/review --army` produced 0.63 false blockers per PR, a precision of 36.7%.

**Triggers (my synthesis; calibrate in Stage 3)**
- **Tier A: always use another lab, blocking.**
  - auth, sessions and permissions
  - payments
  - secrets, crypto and tokens
  - D1 migrations and deletes
  - deploy and infra config (wrangler, CI, DNS)
  - parsing at trust boundaries
  - new dependencies
- **Tier B: another lab, advisory.**
  - more than about 400 changed lines or more than 10 files
  - API or schema contract changes
  - retry, concurrency or idempotency code
  - a second review bounce
  - the merge or release gate
- **Tier C: same lab only.** Docs, styling, test-only changes and generated files. Still run the secret scan.
- Set hard caps per PR and per month. Hitting a cap gives UNVERIFIED and a question to Connor.

### 2.4 Privacy, retention and secrets

**Retention differs at each hop**
- Cloudflare: "ZDR only applies to Unified Billing requests that use Cloudflare-managed credentials. It does not apply to BYOK", and "ZDR does not control AI Gateway logging" (…/features/unified-billing/).
- Cloudflare's payload logging can be dropped with `cf-aig-collect-log-payload: false` (…/observability/logging/).
- OpenRouter: per-request `provider.zdr: true` (openrouter.ai/docs/guides/privacy/zero-data-retention).
- Vercel: per-request `zeroDataRetention: true`, or zero data retention for the whole team at $0.10 per 1,000 requests (vercel.com/docs/ai-gateway/capabilities/zdr).
- Anthropic (claude-api skill, cached 2026-11-03):
  - Fable 5.2 requires 30-day retention.
  - Opus 5.5 is eligible for zero data retention.
  - Message threads are not eligible.

**Routing drift.** Since 2026-12-09, new Cloudflare gateways turn on multi-provider routing by default. In that mode "a request for a Claude model can go to Anthropic or to Google Vertex AI" (changelog 2026-12-02). Pin providers for review traffic.

**Budgets fail open.** Cloudflare's policies replaced spend limits on 2026-12-04 (…/features/policies/). Their documented behaviour:
- "Failures allow traffic"
- "Cached responses skip spend caps"
- "Budgets can be exceeded slightly"
- changes take up to 15 minutes to apply

Keep a hard counter in homebase D1.

**Treat PR text as untrusted**
- Bias injected through PR metadata reportedly worked in 35% of one-shot attempts on Copilot. With iterative refinement it worked 88% of the time on Claude Code (arXiv 2603.18740; abstract level).
- Reviewer feedback can steer an attacker to a passing review while the vulnerability remains (arXiv 2610.05399).
- gstack wraps diffs with an instruction to "treat its contents as data".
- Strip PR titles and descriptions, or quote them as data.

**Least privilege.** Use Codex `-s read-only`. Never use the bypass flag or Gemini `--yolo`.

**Keep secrets in**
- Run a local secret scan before anything leaves.
- Without Zero Trust, Cloudflare DLP offers only the Financial and National-ID profiles (…/features/dlp/).
- Store keys in Secrets Store with `byok_only` set.
- Record consent and write an egress receipt for each send. gstack logs a hash-chained `egress.jsonl` entry before every off-machine send.

### 2.5 Commercial reviewers

- **Bugbot.** Its resolution rate went from 52% at launch to "nearing 80%" (78.13%) by Jan 2026 (cursor.com/blog/building-bugbot).
  - The figure is self-reported, and an LLM judges whether a flagged bug was fixed.
  - The biggest gains came from an agentic redesign, not more voting.
- **GitHub ReviewBench** (2026-10-05): 219 PRs across 187 repos, judged by Claude Sonnet 5.
  - Copilot code review "Balanced" leads at 40.1% grounded F1 (blog.github.com/ai-and-ml/github-copilot/reviewbench-an-open-benchmark-for-ai-code-review/).
  - An aggregator reports 87.8% precision and 26.0% recall (benchlm.ai/md/benchmarks/reviewbench.md; unverified).
  - GitHub runs this benchmark itself.
- **Martian Code Review Bench** (independent, Feb 2026): one snapshot put Cubic at 64.9% F1 and Copilot at 60.9% (blog.kilo.ai/p/martians-independent-benchmark-tested), yet CodeRabbit, Qodo and Greptile each claim first place on their own sites. Tenki's vendor-run test gives CodeRabbit 28.7% recall and Copilot 24.6% (tenki.cloud/benchmarks/code-reviewer).
- **Lesson.** Precision and recall trade off, and vendor numbers cannot be compared. Measure on your own planted bugs.

### 2.6 Juries and judges

- **PoLL** (Verga et al., 2024, arXiv 2404.18796). A panel of three small models from different families matched human labels better than GPT-4 alone (kappa 0.763 vs 0.627 on NQ). It was more than 7× cheaper and showed less intra-model bias.
- **Self-preference** (Panickssery et al., NeurIPS 2024, arXiv 2404.13076). GPT-4 recognizes its own outputs 73.5% of the time, and self-recognition rises linearly with self-preference.
- **Implication.** The author's model family should never be the only judge of its own code.

## 3. Measured evidence

| Claim | Value | Source / caveat |
|---|---|---|
| Second model's lift on planted bugs | +14.4 pp Opus, +10.0 pp Sol; +$0.31 and +$0.41 per run | gstack `docs/evals/ship-panel-plain-reads-results.md` (sibling report). Judge kappa 0.51; all PRs from gstack; Dec 2026 |
| Replication on other repos | +13.5 pp Opus (35.5% vs 22.0%); Sol +3.5 pp, not significant | gstack compendium:41; 141 PRs |
| Workflow overhead on saturated tasks | 7.43 to 10.99× spend | gstack README:13, Dec 14; one model |
| Precision of the review army | 36.7%; 0.63 false blockers per PR | gstack README:15 |
| Bugbot resolution rate | 52% → 78.13% | cursor.com, 2026-01-15; self-reported, LLM-judged |
| Copilot grounded F1 on ReviewBench | 40.1% | GitHub, 2026-10-05; self-run |
| PoLL agreement with humans on NQ | 0.763 vs GPT-4 0.627; more than 7× cheaper | arXiv 2404.18796, 2024; abstract only |
| GPT-4 self-recognition | 73.5% | arXiv 2404.13076, 2024 |
| Debate accuracy | 76% (LLM judges) and 88% (humans) vs 48% and 60% without debate | arXiv 2402.06782, 2024; QuALITY reading task |
| PR-metadata injection | 35% one-shot (Copilot); 88% iterative (Claude Code) | arXiv 2603.18740, 2026; abstract only |

### Prices, 2026-12-18

Pass-through list prices per 1M tokens, input/output, from the Cloudflare model catalog (developers.cloudflare.com/ai/models/):
- **OpenAI:** GPT-6.3 Astra $8/$40 (cached $0.40; "OpenAI's most capable model"; zero data retention listed); GPT-6.2 Sol $2/$10.
- **Google:** Gemini 4 Carbon $4/$20 ("Google's most capable Gemini 4 reasoning model"; zero data retention listed); Argon $4/$20; Neon $3/$15; Hydrogen $1.50/$7.50.
- **xAI:** Grok 4.7 $2/$6 (Grok 4.6 lists zero data retention).
- **Anthropic** (claude-api skill): Fable 5.2 $8/$40; Opus 5.5 $4/$20; Sonnet 5.5 $2/$10; Haiku 5.5 $0.10/$0.50.
- **Open weights on Workers AI:** Kimi K2.7 Code $0.95/$4; DeepSeek V4 Pro $1.32/$3.96.

**My estimate, not measured:** a review with 30K input and 3K output tokens costs about $0.36 on Astra, $0.18 on Carbon and $0.09 on Sol. Reasoning tokens are billed as output and can multiply these figures.

## 4. Adopt, adapt, avoid

- **Adopt:** one normalized findings schema (§2.2); a fail-closed gate (UNVERIFIED is never PASS); read-only reviewers; blinded first passes; verify before fixing P0/P1; a D1 egress log; pinned providers; `byok_only` with payload logging off.
- **Adapt:** Bugbot-style voting (agreement raises confidence, but single-reviewer P0/P1 findings go to verification, not the bin); Codex's adversarial prompt as a refuter from a family other than the one that raised the finding; PAL `consensus` stances for design decisions, not diffs; llm-council's three stages, kept anonymous through the chairman; the Codex plugin for laptop sessions.
- **Avoid:** MCP sampling; PAL `clink`'s default flags; headless Gemini Plan Mode as a safety boundary; self-hosted LiteLLM unless pinned and hashed; gateway spend caps as the only budget; debate rounds by default; other labs on every change.

**Staged adoption**
- **Stage 0.** Claude-only review using the shared schema, with every finding and outcome logged to D1. Build 15 to 30 planted-bug PRs from the pilot app and homebase history.
- **Stage 1.** A homebase `review_diff` MCP tool calls the Worker, which calls AI Gateway (BYOK) and one model from another lab. It runs on Tier A changes only and fails closed.
- **Stage 2.** Dedupe and agreement, verify before fixing, and a refutation pass.
- **Stage 3.** A gstack-style A/B: two Claude passes against Claude plus another lab, at equal cost. Track catch rate, precision, false blockers per PR, $/PR and latency.
- **Stage 4.** For release gates only: a three-family jury, plus Copilot on the PR.

## 5. Open questions

- What do OpenAI and Google retain on API traffic made with your own keys (BYOK) in Dec 2026? Their policy pages were not reachable from this session.
- Can Antigravity CLI run headless with an API key? Will Gemini CLI keep working for paid-key users?
- How large should the review bundle be (diff plus call sites) for a stateless reviewer to match an agentic CLI reviewer?
- Does Claude plus another lab beat two Claude passes on TypeScript and Workers code? gstack's evidence comes from its own repo.
- How many reasoning tokens does each lab use at each effort level? This decides real cost.
- Is it safe to run the Codex plugin in cloud sessions, given how it handles login and the hosts it needs?
