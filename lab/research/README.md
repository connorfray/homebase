# Research notes for the lab protocol

These thirteen notes are the research behind [`../PLAN.md`](../PLAN.md) and [`../PROTOCOL.md`](../PROTOCOL.md). AI research agents wrote them on 2026-12-18, each reading one set of sources and citing every claim. The last three are later checks of official docs (Claude Code, GitHub, Cloudflare); where they disagree with an older note, they win.

Read them as evidence, not as rules. Most numbers are the sources' own measurements, often on their own projects, and some came from search snippets because a site was unreachable (each note says which). Check a number at its source before you rely on it for a big decision.

| Note | What it covers | Main sources |
|---|---|---|
| [claude-code-native.md](claude-code-native.md) | What Claude Code itself offers: subagents, skills, hooks, workflows, plugins, cloud sessions, review tools, caching and cost controls | code.claude.com docs (Claude Code v2.1.3xx), anthropic.com posts |
| [frameworks-landscape.md](frameworks-landscape.md) | Other public agent frameworks (Spec Kit, BMAD, superpowers, GSD, OpenSpec, Agent OS, compound engineering and more) and studies of agent cost and quality | the frameworks' repos, papers, public write-ups |
| [gstack-roles-workflow.md](gstack-roles-workflow.md) | gstack's roles, artifacts, gates, review and ship policy, unattended runs | garrytan/gstack at `b182f30` |
| [gstack-evidence-economics.md](gstack-evidence-economics.md) | gstack's measured results, costs, model policy, second-model review and failure modes | garrytan/gstack at `b182f30` |
| [pstack.md](pstack.md) | pstack: router and playbooks, worker contract, verification skills, decision logs | cursor/plugins at `afb86ec` (pstack 0.15.51) |
| [cursor-plugins-related.md](cursor-plugins-related.md) | Other Cursor plugins with lab patterns: orchestrate, advisor, thermos, continual learning, ralph loop | cursor/plugins at `afb86ec` |
| [mattpocock-skills.md](mattpocock-skills.md) | Matt Pocock's skills: grilling, specs, tickets, TDD, code review, retro, writing for agents | mattpocock/skills at `61703f8` |
| [knowledge-layer.md](knowledge-layer.md) | Karpathy's LLM wiki pattern and evidence on repo knowledge files for coding agents | Karpathy's llm-wiki gist (2026-04-04), papers, tools |
| [multi-lab-review.md](multi-lab-review.md) | Adding reviewers from other AI labs: adapters, merging findings, triggers, privacy, prices, staged rollout | vendor docs, Cloudflare AI Gateway docs, gstack, studies |
| [homebase-fit.md](homebase-fit.md) | Which parts of the protocol homebase can host, and how, within its security model | this repo (v0.1.0), MCP SDK 2.4.0, Cloudflare docs |
| [claude-code-docs-check.md](claude-code-docs-check.md) | A fact check of details the protocol depends on: what cloud sessions load, GitHub identity, Claude in GitHub Actions, subagent fields, cost measurement, Stop hooks | code.claude.com docs |
| [platform-facts-check.md](platform-facts-check.md) | A second fact check: Claude Code hooks and setup on native Windows, permission rule limits, cost measurement, GitHub Free versus Pro, Actions allowance, which workflow file runs on a pull request, Cloudflare plans, AI Gateway limits | code.claude.com, GitHub and Cloudflare docs (read from their source repos where blocked) |
| [claude-code-docs-addendum.md](claude-code-docs-addendum.md) | Exact quotes from the Claude Code docs for details the protocol's hooks and settings rely on: how a subagent's report is captured, prompts that do not come from the user, forks and background runs, what reaches a subagent, hook limits and off switches, cloud environments | code.claude.com docs, quoted line by line |

Edits made before committing: the name of the owner's current private app was replaced with "the pilot app", and en and em dashes were replaced with plain punctuation. Nothing else was changed.
