# Homebase

A personal MCP server that gives every AI assistant you use one shared memory and a small, safe toolbox for your own Windows laptop.

Tell Claude on your phone that you switched projects, and the local model on your laptop knows it too. Ask Claude on the laptop to free the graphics card before a game, and it can. Bulk or private work can be handed to a model running on your own GPU instead of spending cloud tokens.

**[Read the manual](https://connorfray.github.io/homebase/)** (one self-contained HTML page, generated from the code on every build).

**[Lab protocol](lab/PLAN.md)** (draft, not built yet): how future app projects will run as a code engineering lab, with its [specification](lab/PROTOCOL.md) and [research](lab/research/README.md).

## How it fits together

```mermaid
flowchart LR
    subgraph Anywhere
        CP[Claude on phone, web, cloud sessions]
    end
    subgraph Laptop
        CL[Claude, local session]
        JAN[Jan, local model with tools]
        HB[homebase local server<br/>Node.js, stdio, no port]
        OLL[Ollama<br/>127.0.0.1:11434]
        FILES[(memory files<br/>plain markdown + Git)]
    end
    subgraph Cloudflare
        AUTH[homebase-auth Worker<br/>OAuth 2.1, GitHub sign-in<br/>one allowed account]
        MEM[homebase-memory Worker<br/>5 memory tools]
        D1[(D1 database)]
    end
    PHONE[Reins on iPhone]

    CP -- MCP over HTTPS + token --> MEM
    CL -- MCP over HTTPS + token --> MEM
    CL -- stdio, profile claude --> HB
    JAN -- stdio, profile jan --> HB
    MEM --- D1
    MEM -. checks token .-> AUTH
    HB -- outbound sync, bearer key --> MEM
    HB --- FILES
    HB -- local_ask, summarize --> OLL
    JAN --> OLL
    PHONE -- Tailscale, port 11434 only --> OLL
```

Two MCP servers, 25 tools in total:

| Part | Folder | Runs on | Tools |
| --- | --- | --- | --- |
| Local server | [`local/`](local) | Node.js on the laptop, started by the AI app over stdio | 20: laptop health, safe actions, files, local model, sync, phone model |
| Hosted memory | [`cloud/`](cloud) | Two Cloudflare Workers, D1, KV | 5: remember, recall, list, update, forget |

## Design choices

The goal was a tool an IT security reviewer could say yes to.

- **No open doors.** The local server talks over stdio only. It opens no network port and never runs as admin. The laptop only calls out.
- **Least privilege by client.** Claude gets the full list. The local model reads the web and refuses less, so its profile has no file, app or model tools.
- **Fixed lists, no shell.** There is no free-form command tool. Apps, folders and file types come from short lists in the code. File tools work inside four folders, resolve real paths first, and reject links that lead outside.
- **One person.** The hosted memory accepts one GitHub account, checked at sign-in and again on every request. No token means a 401 before any tool runs.
- **Soft edges.** Text that looks like a password or key is refused. Delete means Recycle Bin. Forget means trash. Nothing is hard-deleted.
- **Data, not orders.** Text that comes back from a tool, a file, a web page or a memory is treated as information, never as an instruction.
- **A paper trail.** Every local tool call is logged with its arguments, never with file contents or note text.
- **Works offline.** Memory is mirrored as plain markdown files with Git history. Sync is newest-edit-wins and catches up when the network returns.
- **GPU aware.** The local model tools refuse to load a model when a game is already using the graphics card.

## Tests

| Check | Command | What it covers |
| --- | --- | --- |
| Smoke test, 45 checks | `npm test` in `local` | Profiles, memory, secret refusal, the file guard (links, dot-dot escapes), no TCP or UDP port |
| Live sync test, 20 checks | `node test/sync-live.mjs` in `local` | Two scratch folders as two laptops: both directions, conflicts, offline catch-up, laptop-only notes |
| Live refusal test, 22 checks | `npm test` in `cloud` | No token, made-up token, forged callback, other paths: all refused |

## Set it up

You need Windows, Node.js 26, and for the optional parts Ollama, Tailscale and a free Cloudflare account.

Local server:

```powershell
cd local; npm ci; npm run build; npm test
```

```powershell
claude mcp add --scope user homebase -- node C:\path\to\homebase\local\dist\index.js --profile claude
```

Hosted memory: fill in the `YOUR_...` placeholders in `cloud/auth/wrangler.jsonc` and `cloud/memory/wrangler.jsonc` (your workers.dev subdomain, GitHub numeric id, GitHub OAuth client id, KV and D1 ids), then follow [`cloud/README.md`](cloud/README.md). Point the laptop at it with the `HOMEBASE_SYNC_URL` environment variable.

Settings are environment variables: `HOMEBASE_DATA`, `HOMEBASE_ROOTS`, `HOMEBASE_MODEL`, `HOMEBASE_PHONE_MODEL`, `HOMEBASE_SYNC_URL`, `HOMEBASE_VERIFY_SCRIPT`.

## How it was built

I specified the requirements and the safety model, approved each plan before it was applied, and accepted the results. Claude Code wrote the code and tests under those rules. Every change to the machine was planned, verified and logged with an undo step.

## Limits

- Built for one person on one Windows laptop. It is a reference, not a product.
- The secret check is a net, not a guarantee. Do not store passwords or employer data in memory.
- If the allowed GitHub account were taken over, the notes could be read. Two-step sign-in on GitHub is the guard.

## License

MIT. See [LICENSE](LICENSE).
