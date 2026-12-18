# Project knowledge layer: LLM wikis for code repositories

Research for Connor's lab protocol, 2026-12-18. Starting point: Karpathy's "LLM Wiki" gist. Reachability note: arxiv.org, docs.devin.ai, developers.googleblog.com and vercel.com were blocked in this session, so facts from them come from search-result extracts and are marked "(via search)". Everything else was read directly (GitHub repos, gist page, code.claude.com and platform.claude.com docs, raw spec files).

## Overview

Karpathy's gist (April 2026) proposes that an agent build and maintain an interlinked markdown wiki between immutable raw sources and the user, using three operations (ingest, query, lint), an `index.md` read first and an append-only `log.md`. He calls it "a persistent, compounding artifact" ([gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)). For code repositories the evidence supports a narrower version:

1. **It does not save tokens in a small repo.** The only public controlled run (blog posts, not code) saw little saving at 6 posts. At 20 posts the ingest cost paid back after 12 to 83 questions, depending on the baseline ([woliveiras/llm-wiki-experiment](https://github.com/woliveiras/llm-wiki-experiment)). Homebase is about 2,500 lines of TypeScript (about 40-50k tokens, measured at commit 44990ff), so reading it directly costs little. Claude Code now lists describing architecture in CLAUDE.md as retired advice: "Claude reads the repo itself. Only write down what isn't in there." ([best practices](https://code.claude.com/docs/en/best-practices)).
2. **What pays off at any size is knowledge the code does not contain**: decisions and their reasons, invariants, pitfalls and domain terms. One September 2026 study found documentation helps agents "only when it carries intent or a contract the code does not expose" ([Arman & Molybog, via search](https://arxiv.org/abs/2609.31587)).
3. **A wiki on its own makes agents confidently wrong.** In a benchmark posted on the gist, the wiki alone scored 0.64 and the wiki plus its cited sources scored 0.79. In another study, agents followed stale instruction files in 90.1% of choices, even when they had flagged the conflict ([Xu & Wu, Oct 2026, via search](https://arxiv.org/abs/2610.30571)).
4. **Minimum viable version.** A small in-repo "lab notebook" (`docs/lab/`) holding an index, a glossary, decision records and pitfalls. Every claim cites code, and a lint script that uses no model tokens checks the citations against HEAD. Module pages wait until the repo passes roughly 150-200k tokens of source, or until agents make the same mistake twice.

## Findings by theme

### 1. Karpathy's pattern and its implementations

- The gist's schema is three layers (raw sources, LLM-owned wiki, schema file such as CLAUDE.md/AGENTS.md). One ingest may touch 10-15 pages. Lint looks for contradictions, stale claims and orphan pages. The gist says an index-only approach works at about 100 sources or hundreds of pages, with qmd suggested beyond that (paraphrased) ([gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)). It is general-purpose, not code-specific.
- Claude Code skill implementations:
  - [ChavesLiu/second-brain-skill](https://github.com/ChavesLiu/second-brain-skill): `/wiki init|ingest|query|lint|wipe` with separate raw/ and wiki/ folders; no citation format or budgets.
  - [Astro-Han/karpathy-llm-wiki](https://github.com/Astro-Han/karpathy-llm-wiki): the most widely used skill package (via search).
  - [ScrapingArt/Karpathy-LLM-Wiki-Stack](https://github.com/ScrapingArt/Karpathy-LLM-Wiki-Stack): Obsidian + qmd + Claude Code, with a `.brain/` folder for software repos and ADRs under `wiki/decisions/`.
- The second generation of implementations adds provenance and lifecycle:
  - [soou](https://github.com/LucasAlvarezS/soou) has `status: proposed|current|replaced`, `supersedes` chains and `verification: tests_passed|unverified`. "A replaced decision is not deleted: it leaves the context."
  - [crow-hq/llm-wiki-v2](https://github.com/crow-hq/llm-wiki-v2) adds a write journal and supersession links.
  - [CTISLES/wiki-lint](https://github.com/CTISLES/wiki-lint) is a dependency-free checker: broken links, index drift, required frontmatter, orphan pages, max-lines, and staleness by `updated:` date (60 days by default), with exit code 1 on errors.
  - [NDOTO-G/doc.html](https://github.com/NDOTO-G/doc.html) hashes each section with SHA-256, which it says proves "content consistency" but "does not prove the content is true".
- For code, staleness by date (as in wiki-lint) is the wrong signal. What matters is whether the cited code changed.

### 2. Code-wiki products

- **DeepWiki / Devin Wiki (Cognition).** It generates architecture diagrams, source links and summaries. Teams steer it with `.devin/wiki.json` (`repo_notes`, `pages`; at most 100 notes of 10,000 characters each). An MCP server exposes `read_wiki_structure`, `read_wiki_contents` and `ask_question` free for public repos ([Devin docs, via search](https://docs.devin.ai/work-with-devin/deepwiki-mcp)). Maintainers report wrong option descriptions and pages that do not regenerate; users filed bugs based on them ([OpenWrt forum](https://forum.openwrt.org/t/important-consideration-deepwiki-ai-generated-docs-may-contain-inaccuracies/249471)).
- **Google Code Wiki** (public preview, 2025-11-13). It "scans the full codebase and regenerates the documentation after each change" and includes a Gemini chat ([Google blog, via search](https://developers.googleblog.com/en/introducing-code-wiki-accelerating-your-code-understanding/)). The private-repo Gemini CLI extension was still waitlisted as of May 2026 (via search). The Register called the output "still very much an 'educated guess'" ([The Register](https://www.theregister.com/2025/11/17/google_previews_code_wiki/)).
- **LangChain OpenWiki** (launched 2026-07-01, MIT) is the closest existing design to what Connor needs ([README](https://github.com/langchain-ai/openwiki)). Its "Grounded Claims" each point to "versioned source evidence, such as `repo://src/server.ts#L40-L82`" and are kept in `openwiki/.claims/` sidecar files. Updates cover commits since the last successful run, and "clean updates skip model work". It manages a block in AGENTS.md, opens docs-only PRs from a scheduled GitHub Action, and emits the Open Knowledge Format (OKF).
- **OKF v0.3** is Google Cloud's formalization of the LLM-wiki pattern ([SPEC.md](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md)). Only `type` is required. Optional fields include `sources` with stable `id`s (used as footnote labels for individual claims) and separate `generated` and `verified` records that give trust tiers: unverified, machine-confirmed, human-reviewed. "When an agent rewrites a concept after a human review ... the concept is not human-reviewed until a human confirms it again." There are also `status` with `superseded_by`, `stale_after`, and `x-` extension keys. OKF has no commit or hash field, so tracking code freshness needs an extension.
- **CodeWiki (FSoft)** reports 68.79% vs DeepWiki's 64.06% on its own rubric benchmark ([arXiv 2510.24428, via search](https://arxiv.org/abs/2510.24428)). That is a vendor-style comparison, not an independent one.

### 3. What agent vendors now say about context files

- **Claude Code** ([memory](https://code.claude.com/docs/en/memory), fetched today):
  - Size: "target under 200 lines per CLAUDE.md file. Longer files consume more context and reduce adherence." `@imports` "don't reduce its context cost". Auto memory loads only the first 200 lines or 25KB of `MEMORY.md` and reads topic files on demand.
  - Auto memory "skips anything it can derive from the codebase, such as architecture, file paths". `/doctor` cuts "directory layouts, dependency lists, and architecture overviews" and "keeps pitfalls, rationale, and conventions".
  - Path-scoped rules (`paths:` frontmatter) load only when matching files are read.
  - The docs suggest a Stop hook that proposes CLAUDE.md updates "while the gap it exposed is fresh" ([large codebases](https://code.claude.com/docs/en/large-codebases)).
  - CLAUDE.md is "context, not enforced configuration"; must-happen rules belong in hooks.
- **Codex** caps AGENTS.md content at 32 KiB by default (`project_doc_max_bytes`; `codex-rs/core/src/config/mod.rs:291`) and supports `AGENTS.override.md` ([openai/codex](https://github.com/openai/codex)).
- **AGENTS.md convention.** "The closest AGENTS.md to the edited file wins" ([agents.md](https://agents.md/), via search).
- **Thoughtworks Radar** puts "agent instruction bloat" in Caution (April 2026, updated November). It recommends converting instructions into hooks or checks, re-testing them with each new model, and progressive disclosure ([Radar](https://www.thoughtworks.com/en-sg/radar/techniques/agent-instruction-bloat)).

### 4. Does documentation help coding agents?

- **ETH Zurich, AGENTbench** (138 tasks, 12 repos): context files gave "no improvement in task success rates" and raised inference cost by more than 20%. LLM-generated files lowered success slightly; developer-written files helped by up to 4% ([Gloaguen et al., Feb 2026, via search](https://arxiv.org/abs/2602.11988)).
- **Lulla et al.** (124 PRs, 10 repos): AGENTS.md cut median runtime by 28.64% and output tokens by 16.58%, with comparable completion ([arXiv 2601.20404, via search](https://arxiv.org/abs/2601.20404)).
- **Vercel:** a compressed 8KB docs index in AGENTS.md reached a 100% pass rate. Skills reached 79% even when explicitly instructed, and the baseline was 53% ([Vercel, Jan 2026, via search](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals)). A small passive index beats tools the agent must remember to call.
- **Compact documentation study:** with the source visible, documentation made no significant difference (p=0.22 and p=0.25), and the issue-only condition ranked first. With docs generated by OpenWiki, the agent failed a contract-dependent task "exactly as it does with no documentation at all" ([arXiv 2609.31587, via search](https://arxiv.org/abs/2609.31587)).
- **Codified Context** (a 108k-line C# system): a 660-line always-loaded "constitution" plus 34 on-demand specs, about 26k lines of context infrastructure in all (roughly 24% of the code). The author warns: "When a specification goes stale, agents generate code based on outdated information" ([repo](https://github.com/arisvas4/codified-context-infrastructure)).
- **Agent READMEs** (2,303 files from 1,925 repos): context files "evolve like configuration code, maintained through frequent, small additions" ([arXiv 2511.12884, via search](https://arxiv.org/abs/2511.12884)). Bloat is the default outcome.

### 5. Staleness

- **"When Instruction Files Go Stale"** (732 runs, 22 tasks, 2 models) ([Mehtiyev et al., Nov 2026, via search](https://arxiv.org/abs/2611.09802)):
  - A stale test command was followed in 78 of 80 runs. In 19 of 40 Sonnet runs, the first fix check ran no tests while appearing to succeed.
  - "No instruction file was edited in any of the 732 runs."
  - Stale procedures were followed in about two-thirds of runs; stale code locations were never followed, because agents check locations against the code.
- **Override study:** agents followed stale files in 90.1% of choices across 320 runs. Claude Code flagged the conflict in 79 of 80 runs and followed the file anyway. Adding one user-level sentence saying existing code takes precedence moved agents to follow the code about 9 times in 10. The authors attribute the effect to instruction files arriving as instructions while code arrives as tool output ([Xu & Wu, via search](https://arxiv.org/abs/2610.30571)).
- **Outdated references in ordinary docs:** more than a quarter of the 1,000 most popular GitHub projects contained at least one outdated code-element reference ([Tan, Wagner, Treude, EMSE](https://arxiv.org/abs/2307.04291), via search).
- **Prior art for coupling docs to code:**
  - Swimm checks "code snippets, smart tokens, and smart paths against the latest version of your code". It auto-syncs routine changes and fails CI on impactful ones ([Swimm docs](https://docs.swimm.io/features/keep-docs-updated-with-auto-sync), via search).
  - GitHub Copilot Memory stores "memories with citations" and verifies them against the current branch before use, expiring them after 28 days ([GitHub blog, Jan 2026](https://github.blog/ai-and-ml/github-copilot/building-an-agentic-memory-system-for-github-copilot/), via search).
  - ContextCov compiles instruction files into executable checks, reporting 88.3% constraint compliance on SWE-bench Lite ([arXiv 2603.00822, via search](https://arxiv.org/abs/2603.00822)).

### 6. Compiled knowledge vs retrieval vs reading source

- **Context rot:** performance across 18 models "grows increasingly unreliable as input length grows" ([Chroma, 2025-07-14](https://research.trychroma.com/context-rot)). This argues for small, targeted reads over loading everything.
- **Search tools:**
  - Adding semantic search to grep improved Cursor's agent accuracy by 12.5% on average ([Cursor, 2025-11-06](https://cursor.com/blog/semsearch), via search).
  - A plain filesystem with grep and search tools scored 74.0% on LoCoMo, against Mem0's reported 68.5% ([Letta, 2025-08-12](https://www.letta.com/blog/benchmarking-ai-agent-memory), via search).
  - [qmd](https://github.com/tobi/qmd) offers BM25 (`qmd search`, no model), vector and hybrid+rerank search over markdown, with MCP tools `query/get/multi_get/status/metadata`. It needs about 2 GB of local models for hybrid mode and Node 22+. Its only accuracy numbers come from its own test fixture.
- **Deterministic maps:** Aider's repo map is generated with tree-sitter plus graph ranking, inside a token budget of 1k by default ([aider](https://aider.chat/2023/10/22/repomap.html), via search). Architecture maps can be generated rather than written. For TypeScript, [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) validates `forbidden` dependency rules in CI and outputs Mermaid.
- **Caching:** cache reads cost 0.05x the base input price on Opus 5.5 and Sonnet 5.5 (0.1x on most models) ([pricing](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)). For always-loaded text, the main cost is lost adherence, not money.

### 7. Cross-project memory precedents

- Cursor's continual-learning plugin mines transcripts into AGENTS.md through a stop hook. A September 2026 bug report says it writes personal memory into tracked team AGENTS.md files ([Cursor forum](https://forum.cursor.com/t/continual-learning-writes-personal-memory-into-tracked-agents-md-in-team-repos/171122)).
- For comparison only: mattpocock/skills keeps a glossary (`domain-modeling`, formerly `CONTEXT.md`) and decision records (`grill-with-docs`) ([repo](https://github.com/mattpocock/skills)). ADRs follow Nygard's 2011 format: title, status, context, decision, consequences ([Fowler](https://www.martinfowler.com/bliki/ArchitectureDecisionRecord.html); [MADR](https://adr.github.io/madr)).

## Measured evidence

| Claim | Value | Source, date | Caveats |
|---|---|---|---|
| Wiki tokens vs full reading, 20 posts | Opus 78,268 vs 266,000 (29%); Haiku 123,723 vs 275,150 (45%) | woliveiras `pilot20-*-metrics.md`, 2026-12-11 | Blog corpus, single runs; totals include subagent overhead |
| Ingest payback, 20 posts | Opus 2.26M ingest tokens, about 12 questions vs full read, about 83 vs an agent choosing what to read (105,352); Haiku about 19 | same, my arithmetic | Query only; code tasks still need code reads |
| 6 posts (~17k words) | Opus 81,430 vs 92,655 (12% saved); Haiku payback about 113 questions | woliveiras `r1/` | "at 6 posts ... the wiki saves little context" |
| Ingest errors | Haiku wrote a wrong claim into the wiki as fact; a later lint caught it. Cross-post problems found: Opus 8 of 9, Haiku 4 of 9 | `results/verification.md` | Blind Sonnet checker plus author review |
| Wiki bloat | 86 to 88 pages, 18.5k-22.6k words for a ~17k-word corpus | `r1/haiku-metrics.md` | The wiki was larger than its source |
| Wiki vs retrieval | wiki-only 0.64; hybrid RAG 0.72; wiki + 5 cited pages 0.79; full document 0.88; routed RAG 0.89 | hallaai, gist comment, 2026-11-15 | Unverified; FinanceBench, not code; cheap compile model; no lint |
| Confident errors | llm-wiki-v2 gave more confident wrong answers, about 18.5% vs 5-13% for baselines; answers cost 5-7x | crow-hq README | Author's own benchmark |
| Stale instruction compliance | 90.1% of choices; 79/80 flagged yet followed | Xu & Wu, Oct 2026 | Python projects |
| Stale test command | followed 78/80; 0 of 732 runs edited the file | Mehtiyev et al., 2026-11-06 | 2 models |
| Context files | no gain or a small loss; cost +20% or more; developer-written up to +4% | Gloaguen et al., Feb 2026 | Niche Python repos |
| AGENTS.md efficiency | runtime -28.64%, output tokens -16.58% | Lulla et al., 2026-01-28 | 124 PRs; workshop paper |
| Passive index | 100% vs skills 79% vs 53% baseline; 40KB compressed to 8KB | Vercel, Jan 2026 | Vendor's own Next.js eval |
| Copilot memory | merge rate 90% vs 83%; review feedback 77% vs 75%; 28-day expiry | GitHub blog, Jan 2026 | No sample size published |

## Ideas to adopt, adapt or avoid

### Recommended design: the lab notebook (`docs/lab/`, versioned with the code)

**Contents, in priority order.** MVP items are marked *.
- `index.md`*: one line per page, at most 150 lines or 8KB. The 8KB size matches Vercel's index and stays under MEMORY.md's 25KB load limit.
- `glossary.md`*: the project's ubiquitous language.
- `decisions/NNNN-*.md`*: ADRs in Nygard/MADR form. Bodies are immutable once accepted and are retired with `status: deprecated` + `superseded_by`.
- `pitfalls.md`*: each entry cites the code and the PR where the mistake happened. Add an entry when an agent makes the same mistake twice, which is Claude Code's own trigger for adding to CLAUDE.md.
- `invariants.md`: each invariant links to the test or dependency-cruiser rule that enforces it. An invariant with no check is only a hope.
- `runbooks/`: deploy, D1 migration and rollback. Each runbook points to an npm script and never contains copied commands.
- `log.md`: append-only, using the gist's grep-able `## [date] op | title` prefix.

These are generated by scripts rather than written by a model, because maps derived from code should cost no tokens and cannot drift: `map.md` (workspaces, entry points, a dependency-cruiser Mermaid graph) and `test-map.md` (source files to unit and Playwright specs). Module pages come only later, and only for modules agents keep misreading.

**Citation format.** OKF-compatible frontmatter (`type`, `sources`, `generated`, `verified`, `status`) plus an extension key that records evidence, following OpenWiki's Grounded Claims:
```
x-lab-evidence:
  - id: auth-flow
    path: apps/api/src/auth.ts
    symbol: verifySession
    lines: 40-82
    commit: 3f2a9c1
    span_sha256: 8e1d…
```
Claims use footnotes such as `[^auth-flow]`. Symbol and span hash let the lint re-locate code that has moved. The commit SHA records which snapshot the claim was verified against.

**Lint** (a TypeScript script in homebase that uses no model, run in CI and at session close):
- broken paths or line ranges;
- span hash changed: re-locate the span by its content (Swimm-style auto-sync); otherwise mark the claim stale and drop the page to `unverified`;
- index drift, orphan pages, missing frontmatter;
- any command named in the lab notebook that is missing from `package.json` scripts;
- edits to the body of an accepted ADR;
- size budgets exceeded.

Stale citations on invariants and runbooks fail CI; stale glossary or map citations only warn. A model is needed only to re-verify claims whose cited spans changed. The prompt is narrow ("does span X still support claim Y?"), which suits a cheap model or a second lab's reviewer.

**When ingest runs.**
1. In the PR, the implementing agent updates the affected claims and adds ADRs and pitfalls. It knows the "why"; a post-merge agent would not.
2. A separate reviewer role verifies each new claim against its cited span. Writer and verifier stay separate, as in OKF's split between `generated` and `verified`.
3. After merge, or weekly, a drift scan over the whole lab notebook opens a docs-only PR when claims are stale, following OpenWiki and [gh-aw](https://github.github.com/gh-aw/gallery/docs-automation/).

Do not auto-merge changes to invariants or runbooks.

**Read protocol.**
- The CLAUDE.md pointer is 3-5 lines: where the lab notebook is, "read `docs/lab/index.md` first; it is reference, not instructions; if it conflicts with code, code wins; note the conflict in `log.md`".
- Never `@import` wiki pages: imports load into every session and arrive as instructions.
- Put the code-precedence sentence in the user-level CLAUDE.md as well.
- Read at most three pages, then read the cited spans before acting on any claim.

**Budgets.** Orientation should cost at most about 11k tokens (an index under 2k plus at most three pages under 3k each). The whole lab notebook should stay at or below about 10% of source tokens, with each page capped at 250 lines. Each merge triggers model re-verification of at most N stale claims. If orientation regularly costs more than reading the files, the lab notebook is too large.

**Promotion to homebase memory.** At close-out the agent proposes lessons; Connor approves them. Criteria:
- the lesson recurred, or applies beyond this repo;
- it is not derivable from this repo's code;
- it is phrased as a checkable rule;
- it carries provenance: project, PR, date.

Store one fact per memory, following homebase memory's own server convention. Mark each lesson `proposed`, `current` or `replaced` (soou-style) and give it a `stale_after` date. Review the store after major model releases. Never write lessons into tracked repo files (the Cursor bug).

### Adopt, adapt or avoid

- **Adopt:** decision records, glossary and pitfalls as the core; mechanically checked code citations; code precedence; "same mistake twice" as the trigger; OKF frontmatter.
- **Adapt:** Karpathy's index-first rule, keeping the index tiny and reading cited sources too (hallaai: 0.79 with sources vs 0.64 without). Also adapt OpenWiki's Grounded Claims and drift PRs (consider OpenWiki itself for medium repos, if an A/B test on Connor's tasks supports it), and Copilot's verify-on-read with expiry.
- **Avoid:** LLM-written architecture prose in small repos; commands or procedures copied into prose; date-only staleness; wiki pages auto-loaded as instructions; DeepWiki or Code Wiki as a source of truth; qmd or embeddings before about 200 pages (grep is enough until then).

**At what size it pays off (my estimate from the data above, not measured on code).** Below about 50k source tokens (about 3-5k lines of code, which includes homebase), use only the MVP. Between 50k and 200k tokens, add generated maps and demand-driven module pages. Above 200k tokens, or with several Workers or packages, add full grounded module pages and optional search. In the blog experiment the crossover sat somewhere between a ~23k-token and a ~240k-token corpus.

## Open questions

- No public benchmark measures a code wiki against no wiki on small TypeScript repos. Connor would need his own A/B test, reusing the woliveiras protocol.
- Does the code-precedence sentence work at project level and in cloud sessions, where the user-level `~/.claude/CLAUDE.md` may not exist?
- How precise is cheap-model re-verification of stale claims? How many claims go stale per merge in the pilot app?
- Will OKF (pre-1.0) stay stable? Should `x-lab-evidence` be proposed upstream?
- Do path-scoped rules suit module-level pitfalls, given that compaction drops them?
- Do qmd or OpenWiki work reliably on Windows and in restricted cloud networks?
