# homebase

A personal MCP server. It gives Claude and the local model in Jan the same memory, a view of this laptop, a few safe actions, and (for Claude) a way to hand work to the local model.

It runs over stdio: the app that uses it starts it and talks to it directly. It opens no network port and never runs as admin.

## Profiles

Started with `--profile claude` it offers every tool except the local memory tools. Started any other way it offers the short list (the `jan` profile): memory, laptop reads, `models_stop`, `ollama_restart`. No file tools, no app launching, no local-model tools.

## Tools

| Group | Tools | Profile |
| --- | --- | --- |
| Memory | memory_remember, memory_recall, memory_list, memory_update, memory_forget | jan (Claude uses the hosted "homebase memory" connector, see `../cloud`) |
| Sync | memory_sync (sync the laptop memory files with the hosted copy now) | claude |
| Phone model | phone_model_rebuild (rebuild the Reins model with notes from memory; fixed text in homebase-data\phone-model\base.md) | claude |
| Laptop reads | laptop_status, laptop_startup, laptop_ports, laptop_tailscale_check, laptop_drift_check | both |
| Laptop actions | models_stop, ollama_restart | both |
| Apps | app_open (fixed list in src/laptop.ts), path_open | claude |
| Files | file_list, file_read, file_write, file_copy, file_move, file_delete (Recycle Bin) | claude |
| Local model | local_models, local_ask, local_summarize_file | claude |

## Where things are

- Code: this folder. `src` is the source, `dist` is the built program.
- Data: `homebase-data` in your user folder (change with `HOMEBASE_DATA`). `memory` holds one plain text file per fact, `trash` holds forgotten ones, `log` holds one line per tool call.
- File tools work only inside Documents, Downloads, Desktop and dev, and never inside this folder.

## Change it

```powershell
npm run build
```

```powershell
npm test
```

Apps restart homebase when they start, so close and reopen Claude or Jan after a build.

- Add an app to `app_open`: one line in `APPS` in `src/laptop.ts`.
- Change the allowed folders: `ROOTS_RAW` in `src/util.ts`.
- Add a tool: copy an `add({ ... })` block in the matching file. `profiles` decides who gets it.

## Registered in

- Claude (user level): `claude mcp get homebase`. Remove with `claude mcp remove homebase -s user`.
- Jan: Settings, MCP Servers, entry "homebase".

## Sync with the hosted memory

The hosted copy (Cloudflare D1, see `../cloud`) is the master. The files in `homebase-data\memory` are a mirror that Jan reads and writes.

- Every memory tool call in the jan profile syncs first, and syncs again after a change. Newest edit wins. Forgotten entries go to the trash folder on both sides.
- No network: the tools work from the files and catch up on the next call.
- The laptop only calls out (HTTPS to `/sync`). Nothing listens here.
- The key is in `homebase-data\sync.key`, encrypted for this Windows account. It is not in Git. Rename or delete that file to switch sync off. Make a new key with `scripts\new-sync-key.ps1` in homebase-cloud.
- Keep a memory on this laptop only: add the line `local: true` to its header. If it was uploaded before, the next sync removes its text from the hosted copy.
- Edited a memory file by hand? It syncs on Jan's next memory call, or ask Claude to run `memory_sync`.
- Live test: `node test/sync-live.mjs` (uses scratch folders and entries named zz-sync-, then forgets them).

## The manual

A flip-through manual is generated to `docs/index.html` at the top of this repository on every `npm run build` (or `npm run manual` alone). Words: `manual\content.mjs`. Layout and live facts (tool lists from the running program, counts, dates, recent Git changes): `manual\build.mjs`. One self-contained file, no network. Never edit the HTML by hand.
