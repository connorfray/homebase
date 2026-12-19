# homebase fit: hosting the engineering-lab protocol in Connor's MCP

Scope: `connorfray/homebase` v0.1.0 (read-only, branch `claude/clever-davinci-bb8vls`), `@modelcontextprotocol/server` 2.4.0, Cloudflare `agents` 0.35.0 and `@cloudflare/workers-oauth-provider` 1.4.0 (npm-packed, README and `.d.ts` read, no code run), Cloudflare docs, Claude Code docs. Source notes: `developers.cloudflare.com` was blocked for direct fetch in this session (proxy), so Cloudflare pages were read through the Cloudflare documentation search tool, which returns page chunks with their URLs; Claude Code docs were fetched from `code.claude.com`. No facts came from Connor's stored memory.

## Overview

homebase is two MCP servers with 25 tools: a laptop stdio server (20 tools) and a hosted memory pair of Workers with D1 and KV (5 tools) (`README.md` L45-48). The location of each part sets what it can do for a lab protocol:

- A cloud Claude Code session reaches only the hosted Worker. The manual's matrix for "Claude elsewhere | iPhone app, Chat tab, cloud sessions" reads memory yes, laptop tools no, files no, local model no (`local/manual/content.mjs` L27), and "Cloud, SSH and phone sessions cannot start a program on this laptop. That is by design" (L35). This session shows the same: it has `mcp__homebase_memory__*` and no local tools.
- An MCP server can deliver text and record facts. It cannot make the client follow a process. In Claude Code, process control lives in hooks (exit code 2 or `permissionDecision: "deny"` blocks a tool call; exit code 2 on `Stop` "Prevents Claude from stopping") (https://code.claude.com/docs/en/hooks).
- homebase has no shell by design ("There is no free-form command tool", `README.md` L56). Gates that need tests run must therefore run in the client, not in homebase.

Proposed placement:

| Concern | Per-project repo | Claude Code plugin | Hosted Worker (new `homebase-lab`) | Local stdio (laptop) |
|---|---|---|---|---|
| Roles | which roles are on | `agents/*.md` (canonical) | role cards as prompts/resources | none |
| Phase playbooks | pinned version + digest | `skills/*/SKILL.md` (canonical) | versioned registry, optional MCP skills | none |
| Execution gates (tests, types, lint) | commands in `CLAUDE.md`, `.claude/settings.json` | `hooks/hooks.json` command hooks | none | none |
| Process gates (review done, budget, version) | budgets | `mcp_tool` hooks | `lab_gate_check` + D1 ledger | none |
| Lessons | ADRs, local notes | `/lab:retro` skill | D1 notebook (cross-project) | optional markdown mirror |
| Multi-model review | allowed providers | `/lab:review` skill | AI Gateway fan-out | `local_review_file` cheap tier |

## Roles

homebase cannot define subagents; Claude Code plugins can (`agents/` in the standard layout, namespaced as `plugin:agent`, https://code.claude.com/docs/en/plugins-reference). homebase already gives each client a different set of tools: the `--profile claude` flag selects Claude's tool set and every other start gets the `jan` set (`local/src/util.ts` L17). Tools are filtered by `def.profiles.includes(PROFILE)` (`local/src/index.ts` L27), and "the local model reads the web and refuses less, so its profile has no file, app or model tools" (`README.md` L55). The lab should keep this rule: tool lists enforce a role, prompts do not. That means read-only tools for reviewer subagents, no tools at all for outside reviewer models (text in, JSON out), and no lab tools for the `jan` profile. homebase can provide two roles of its own:

- **Cheap screener.** This is the local model. `local_ask` is described as "free, private, slower and weaker than Claude. Good for cheap bulk work" (`local/src/local.ts` L51), and the manual says its answers "are treated as information to check" (`content.mjs` L80).
- **Outside reviewers.** These are models from other labs, called through a gateway in the Worker.

## Workflow and gates

**Enforcement.** Claude Code hooks come in five types: `command`, `http`, `mcp_tool`, `prompt` and `agent` (hooks docs). An `mcp_tool` hook calls a tool on a configured server. To block, "have the MCP tool return a single text content item containing only a JSON output object". `isError` does not block unless the hook sets `onFailure: "block"`. Such a hook "doesn't start an OAuth flow" and is skipped for `SessionStart` at launch (https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields). That suggests a split:

- Execution gates are `command` hooks shipped in the plugin or the project. They run the tests where the code is.
- Process gates are `mcp_tool` hooks on `Stop` or `TaskCompleted` that call `lab_gate_check({session_id, gate})` on homebase-lab, which reads a D1 ledger.

The agent writes the ledger rows itself, so they are self-reported. Treat them as bookkeeping, not proof.

**Delivery and versioning.**

- **Prompts.** These appear as `/server:prompt (MCP)` and `/mcp__server__prompt` commands, and "Prompt results are injected directly into the conversation" (https://code.claude.com/docs/en/mcp).
- **Resources.** These are referenced as `@server:protocol://path`.
- **MCP skills.** The Skills extension (SEP-2640) works through `SkillsExtension` with a custom `SkillSource` that could be backed by D1, and per-file SHA-256 digests (SDK `dist/extension-B1GvIBnG.d.mts`). Claude Code MCP skills are a "public beta and require Claude Code v2.1.331 or later". They are not supported in `claude -p`, GitHub Actions, the Agent SDK, or cloud sessions started with `claude --cloud`, from Slack or by scheduled tasks. The docs advise: "put a skill in the plugin when the skill is the same for every user" (mcp docs).

So the plugin and the per-project files hold the canonical copy, and homebase keeps a versioned mirror.

List-change notifications from the Worker are "isolate-local: they do not reach subscriptions in other Worker isolates" (`agents` `docs/mcp-servers.md` L146). homebase's own manual warns that "A session opened before a change keeps its old tool list" (`content.mjs` L35). Versions should therefore be immutable: `lab://protocol/v{N}/...` URIs plus a digest pinned in each project.

**Human approval.** Push-style `createMessage` and `elicitInput` are deprecated as of 2026-07-28 (SEP-2577), with the advice: "Migrate to calling LLM provider APIs directly" (`dist/mcp-BCJHyo7l.d.mts` ~L486-494). Their replacement is multi-round-trip `inputRequired`. `requestState` "is attacker-controlled input on re-entry. The SDK applies no protection of its own". The opt-in `createRequestStateCodec` is "signed, not encrypted" (`dist/index.d.mts` L429-461). Claude Code declares form and URL elicitation on 2026-07-28 connections, but only "bare `elicitation: {}`" (form only) on older-revision connections such as claude.ai connectors (mcp docs). Use it to ask "send this diff to 3 providers, cost X?"

**Long runs.** MCP tasks are "2025-11-25 wire vocabulary with no SDK runtime" (`mcp-BCJHyo7l.d.mts` L353, L414-429, on `Task*` types). Claude Code gives HTTP servers 60 s by default to start responding, and an idle call fails after five minutes on HTTP (mcp docs). Reviews should therefore be submit-then-poll: `lab_review_start` → `lab_review_result`. A Cloudflare Workflow can run the fan-out, since a Workflow step has "Unlimited" wall time and its own retries (https://developers.cloudflare.com/workflows/reference/limits/).

## Token and cost controls

**Client side** (mcp docs):

- A warning appears above 10,000 tokens of tool output. The default maximum is 25,000 tokens.
- Text results over 50,000 characters are saved to a file.
- Server instructions are cut at 4,096 characters.
- Tool search loads only "tool names and server instructions … at session start".

homebase-lab tools should declare `outputSchema` and return `structuredContent` verdicts (supported by `registerTool`, `mcp-BCJHyo7l.d.mts` L3373-3390), keep full reviews in D1, and return a `review_id` plus a short summary. Today the memory Worker returns plain text only (`cloud/memory/src/index.ts` L68-80).

**Diff transport.** This is an inference, not a documented fact. If the main model pastes a diff into tool arguments, it pays output tokens for the whole diff, and a large diff risks truncation. The SDK HTTP handler also caps bodies at 4 MiB by default (`createMcpHandler-DzlXH0KL.d.mts`). It is cheaper for the Worker to fetch `base..head` from GitHub itself. That needs a read-only, repo-scoped credential in the Worker, which is new.

**Server side.** Spend controls should be layered:

1. Per call: `max_tokens` on every request.
2. Per run: a cap on the number of models.
3. Per project: a daily budget in D1, checked before each call. This is a "second lock" in the style of `cloud/memory/src/index.ts` L265.
4. Gateway Policies. Their documented limits make them a backstop only: "Failures allow traffic", "up to 15 minutes to apply", "Cached responses skip spend caps", and "Cost is estimated" (https://developers.cloudflare.com/ai-gateway/features/policies/).
5. Prepaid Unified Billing credits as the hard ceiling (credits "deduct … in real time", AI Gateway changelog).
6. Worker `limits`: "To protect against runaway code or unexpected costs, you can also set a lower limit for both subrequests and CPU usage" (Workers changelog 2026-02-11).

**Cheap tiers.**

- The local model runs at "about 110 tokens per second" and needs "about 13 GB of graphics memory" (`content.mjs` L78, L80). It refuses while more than 5000 MiB of GPU memory is in use, unless `force` is set (`local.ts` L7-15).
- Workers AI is the cheap tier that cloud sessions can reach: "10,000 Neurons per day at no charge", then $0.011 per 1,000 Neurons (https://developers.cloudflare.com/workers-ai/platform/pricing/).

AI Gateway caching is off by default; "cache hits skip DLP" (caching docs).

## Multi-model use

`agents/models` sends model strings through AI Gateway: "A string needs no vendor package and no vendor key" (`docs/models.md` L17). `byokAlias` and `zdr` are available, and `zdr` applies to "a Unified Billing request" only (L250-253). Credential options, from best to worst:

1. **Federated credential bindings** (beta since 2026-12-16). These cover `anthropic`, `openai`, `aws` and `gcp`, with "no static keys stored, and no credentials in Worker memory" (https://developers.cloudflare.com/workers/configuration/federated-credentials/). It is not confirmed whether they pass through AI Gateway.
2. **AI Gateway BYOK.** Keys live in Secrets Store. **Require provider credentials** (`byok_only`) makes requests without a key fail with `400` instead of falling back to Unified Billing (https://developers.cloudflare.com/ai-gateway/features/unified-billing/).
3. **Unified Billing.** Cloudflare holds the credential, and ZDR is available, but "ZDR only applies to Unified Billing requests … It does not apply to BYOK".
4. **Plain Worker secrets.** These are set with `wrangler secret put`, the same pattern homebase uses for `GITHUB_CLIENT_SECRET` and `SYNC_KEY` (`cloud/README.md` L46). Secret values "are not visible within Wrangler or Cloudflare dashboard after you define them" (https://developers.cloudflare.com/workers/configuration/secrets/).

**Privacy trap.** "Starting December 9, 2026, multi-provider routing is on by default for new gateways", and "a request for a Claude model can go to Anthropic or to Google Vertex AI" (AI Gateway changelog 2026-12-02). Use `cf-aig-allowed-providers`, or turn multi-provider routing off, so code goes only to providers Connor chose. Keep a fixed model allowlist in the code, matching homebase's "Fixed lists" rule (`README.md` L56). Tag each request with `cf-aig-metadata` (up to 10 entries, 12,288 bytes) for per-project accounting.

## Knowledge and memory

The existing memory table has six fixed types (`index.ts` L22). Bodies are capped at 20,000 characters (L58), and recall returns bodies of up to 3,000 characters (L137). Forget is a soft delete (L171; `schema.sql` comment "nothing is hard-deleted"). Sync is newest-edit-wins and goes to laptop markdown.

Do not put lab lessons in this table: they would crowd personal recall and sync to the laptop. Instead create `cloud/lab/schema.sql` on a separate D1 database:

- `lessons(id, project, phase, kind, title, body, source_model, status 'proposed'|'promoted', supersedes, created, changed_at, deleted)`
- `protocol_versions(version, digest, bundle, created)`, immutable
- `runs(id, project, session_id, gate, verdict, models, tokens_in, tokens_out, cost_est, gateway_log_id, created)`
- `audit(ts, tool, args_redacted, ok)`

Provenance follows the memory Worker's own rule: "A memory whose source is "jan" was written by a local model that reads the web: weigh it with care" (`index.ts` L62). Lessons written by models stay `proposed` until Connor promotes them through an elicitation or a plugin command.

D1 Free plan limits: 5 million rows read per day, 100,000 rows written per day, 5 GB total. These are enforced since 2026-09-01. A single database can hold at most 10 GB (https://developers.cloudflare.com/d1/platform/pricing/).

## Verification and safety

How the proposals fit homebase's design rules (`README.md` L54-62):

| homebase rule | Fit, or strain |
|---|---|
| No open doors | The hosted Worker is already public HTTPS. A second Worker adds surface, so keep "401 before any tool runs" (`cloud/README.md` L16) and never use `wrangler dev` (L41). |
| Fixed lists, no shell | Models, providers, projects and tools are allowlists. Strain: tests need a shell, so they stay in client hooks and outside homebase. |
| One person | `authorize()` approves one fixed `SCOPES` for one resource (`cloud/auth/src/index.ts` L23, L27, L81, L131). A lab resource needs `resources: [MCP_SERVER_URL, LAB_SERVER_URL]` and scopes per resource, because "Every authorization grant and access token is bound to exactly one registered resource" (oauth `docs/authorization-server.md` L154). Use step-up via `insufficientScope` for spending (L185), and keep the owner check from `index.ts` L266. Gap: "Not yet tested: a second GitHub account being refused" (`content.mjs` L105). |
| Soft edges | Lessons are soft-deleted and runs are append-only. Strain: paid API calls cannot be undone. |
| Data, not orders | Reviewer output is untrusted, because a diff can carry injected text. Reviewers get no tools, and their output must pass a JSON schema (severity enum, file, line, claim of at most N characters). Never apply their patches automatically. The main agent checks each finding against the code before acting. |
| A paper trail | Only local calls are logged today, with `LONG_FIELDS` redaction (`util.ts` L52-63). The hosted Worker logs nothing per call, so add the `audit` table. AI Gateway logs prompts unless `cf-aig-collect-log-payload: false` is set (logging docs). |
| Secrets | `SECRET_PATTERNS` exists three times: `cloud/memory/src/index.ts` L35, `local/src/memory.ts` and `cloud/scripts/seed.mjs`. Move it into one shared module and run it over outbound diffs. AI Gateway DLP is a second net. "The secret check is a net, not a guarantee" (`README.md` L97). |

Risks:

- **Secrets.** Provider keys or a GitHub read token in the Worker. Prefer federated credentials or Secrets Store.
- **Prompt injection** through review text.
- **Cost runaway.** Policies fail open, and a loop in an agent can call `lab_review_start` repeatedly.
- **Privacy.** Every provider and the gateway's logs receive the code. Exclude employer repos, since homebase already bars employer data from memory (`README.md` L97).
- **Account takeover** (`README.md` L98) would now also grant spending.

**Extension points:**

- `cloud/lab/{src/index.ts, schema.sql, wrangler.jsonc}`. Bindings: `AUTH_SERVER`, `DB`, `AI`, `limits`, and `secrets.required: ["REQUEST_STATE_KEY"]`.
- `cloud/auth/src/index.ts`: second resource and lab scopes.
- `cloud/shared/secrets.ts`: the shared secret patterns.
- `cloud/test/live.mjs`: lab refusal checks and a second-account check.
- `cloud/package.json`: `deploy:lab`.
- `local/src/review.ts`: `local_review_file`, claude profile only, reusing `gpuReady`/`ask` and the path guard.

## Measured evidence

- **Local model:** "about 110 tokens per second" and "about 13 GB of graphics memory" (`content.mjs` L78, L80). Caveat: self-reported, one laptop, `gpt-oss:20b`, no method given.
- **Test suites:** 45 smoke, 20 live sync and 22 live refusal checks (`README.md` L68-70). These are counts of checks, not coverage.
- **Claude Code MCP output limits:** warning above 10,000 tokens; default maximum 25,000 tokens; results over 50,000 characters saved to a file; per-tool maximum 500,000 characters; instructions cut at 4,096 characters; deferred tool descriptions cut at 16,384 characters. Caveat: version-dependent defaults.
- **Claude Code timeouts:** HTTP servers get 60 s to start responding; idle limit is 5 min on HTTP and 30 min on stdio; with `MCP_TOOL_TIMEOUT` unset, a call can run about 28 hours.
- **MCP skills:** up to 100 skills per server; 16 MiB and 512 files per skill (both the Claude Code docs and SDK `SKILL_LIMITS`).
- **AI Gateway Policies:** up to 100 per gateway; up to 15 minutes to propagate; fail open; costs are estimated.
- **AI Gateway retries and metadata:** at most 5 retry attempts; up to 10 metadata entries and 12,288 bytes per request.
- **Workers AI:** 10,000 free Neurons per day, then $0.011 per 1,000 Neurons. Frontier models: 20 requests per minute on standard billing, 50 with credits.
- **Workers Free plan:** 10 ms CPU per HTTP request (time waiting on fetch does not count); 50 subrequests per request; 100,000 requests per day; 5 Cron Triggers per account. **Paid plan:** 30 s CPU by default, up to 5 min; 10,000 subrequests by default.
- **D1:** see Knowledge and memory.
- **Durable Objects:** idle eviction at about 70-140 s (`agents` `docs/long-running-agents.md` L161).
- **OAuth refresh grant:** 30 days by default.

## Ideas to adopt, adapt or avoid

1. **Adopt: a separate `homebase-lab` Worker** registered as a second OAuth resource. The memory Worker's blast radius stays as it is.
2. **Adopt: plugin hooks as the enforcement layer.** Command hooks prove execution; `mcp_tool` hooks check process. Rationale: an MCP server cannot force the client to do anything.
3. **Adapt: ledger gates are bookkeeping only.** The agent writes the ledger itself, so do not count it as evidence.
4. **Adopt: canonical protocol in the plugin and repo, mirrored in homebase.** Use immutable versions with digests, pinned in `.lab/lab.json`. Rationale: MCP skills are beta and missing from headless and scheduled sessions.
5. **Adopt: compact structured results**, long text in D1 by id (Claude Code output limits).
6. **Adapt: the Worker pulls diffs from GitHub.** Rationale: it avoids paying main-model output tokens for the diff. Cost: a new read-only credential.
7. **Adopt: AI Gateway with pinned providers, `byok_only`, payload logging off and metadata tags.** Rationale: one point where code leaves, with observability.
8. **Watch: federated credentials.** They are the best way to hold secrets, but they are a two-day-old beta.
9. **Adopt: layered caps with a D1 budget as the second lock.** Rationale: Policies fail open.
10. **Adopt: elicitation to confirm each send to other providers**, with a signed `requestState`. Rationale: consent per run, for both cost and privacy.
11. **Adopt: the local and Workers AI cheap tiers**, with graceful fallback when the laptop is unreachable.
12. **Avoid: lessons in the `memories` table, and synchronous fan-out longer than 60 s.**
13. **Watch: plugin `experimental.evals` and OTEL MCP audit (`OTEL_LOG_TOOL_DETAILS=1`)** for measuring the protocol (plugins-reference; https://code.claude.com/docs/en/monitoring-usage).

## Open questions

- Is the Cloudflare account on Workers Paid? On the Free plan, the 10 ms CPU limit and D1's daily caps would apply.
- Which MCP revision does the claude.ai connector negotiate with homebase? `cloud/test/live.mjs` uses `2025-06-18`. The answer decides whether elicitation, MRTR and MCP skills are available.
- Can `mcp_tool` hooks target a claude.ai connector in a cloud session?
- Do federated credential bindings work together with AI Gateway?
- Should the lab tools live in one Worker (no new connector) or two (smaller blast radius, but a second consent)?
- Which providers may see which repos?
- `developers.cloudflare.com` was blocked here, so pages were read as search chunks. Read them in full before building.
