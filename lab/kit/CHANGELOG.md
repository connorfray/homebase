# Lab kit changelog

## 0.1.0 (in progress)

Built in small pull requests from [`../PROTOCOL.md`](../PROTOCOL.md). Not released until
`release.json` is written and the tag `lab-kit-v0.1.0` exists.

- Lane rules: `files/.lab/lanes.json`, with the glob matcher and the lane computation in
  `files/.lab/lib/` (protocol section 2).
- Schemas: a small validator in `files/.lab/lib/schema.mjs` and the schemas of the
  config files (lanes, lock, project, prices, quarantine, baseline, release, components)
  in `files/.lab/schemas/` (protocol section 6). Unknown keys fail.
- Shell reading for the guard: `files/.lab/lib/shell.mjs` splits a Bash or PowerShell
  command line into its simple commands, nested ones included, and says when a quote
  or bracket never closes (protocol section 12).
- Kit tests: `test/run.mjs`, run by the `kit-test` workflow on Windows and Linux.
