# Lab kit changelog

## 0.1.0 (in progress)

Built in small pull requests from [`../PROTOCOL.md`](../PROTOCOL.md). Not released until
`release.json` is written and the tag `lab-kit-v0.1.0` exists.

- Lane rules: `files/.lab/lanes.json`, with the glob matcher and the lane computation in
  `files/.lab/lib/` (protocol section 2).
- Kit tests: `test/run.mjs`, run by the `kit-test` workflow on Windows and Linux.
