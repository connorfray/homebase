# lab-bench

The bench harness of `lab/PROTOCOL.md` section 14. It answers one kind of question: does a
part of the lab earn its cost?

## What is built

The parts that need no model, in `files/.lab/lib/bench.mjs`:

- **Case checks.** A planted case names its file and a hunk of at most 15 lines. A set
  needs at least one clean decoy.
- **Label hash.** `lab bench plan` prints a hash of the labels. Post it before the run, so
  the labels cannot be changed afterwards to fit the results.
- **Scoring by script.** A catch is a P0 or P1 on the planted file within 3 lines of the
  hunk. Every finding on a decoy is a false positive.
- **Paired comparison.** Two arms are compared on the same cases, by the cases only one
  of them caught. A case counts as caught when more than half of an arm's trials caught it.
- **Size and cost first.** `lab bench plan` prints cases x arms x trials x cost a trial.
- **The trial's command line and environment** (`claudeArgs`, `trialEnv`): `claude -p`
  with `--output-format json`, `--max-turns`, `--max-budget-usd` and an explicit
  `--permission-mode`, never `--bare`, and the bench's own API key set for that process
  only.

## What is not built

Nothing here starts a trial. Running the arms, asserting the hook canary in each trial,
recording the CLI version, cooling down between runs and the build bench are still to
come. They spend money from the bench's API key, so they wait for Connor.

## Files

`smoke.example.json` shows the shape of a cases file. The real cases live in a private
repo, as one-commit snapshots without history.

A trials file is a list of `{ "arm", "caseId", "findings", "costUsd" }`, where `findings`
is the list from a review report.

## Commands

```
npm run lab -- bench plan <cases.json> --arms 4,5 --trials 3 --cost 0.40
npm run lab -- bench score <cases.json> <trials.json> --compare 4,5
```
