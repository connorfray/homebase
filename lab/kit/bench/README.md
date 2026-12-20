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

## The runner

`lab bench run` starts the trials: `claude -p` for each case in each arm, one at a time,
in the case's snapshot folder, with a pause between runs. Each trial's record is written
to the output file as it finishes.

A trial is **valid** only when the run did not error, a lab hook fired in that very
session (the canary; its CLI version is recorded), and the answer holds a findings list.
An invalid trial is paid for and counted, and scores nothing.

It **spends money**, so it is for Connor to run, in a plain PowerShell window:

- it refuses inside a Claude Code session;
- it needs `LAB_BENCH_API_KEY`, the key of the bench's own Claude Console workspace, and
  sets it for its own `claude` processes only;
- it prints the number of runs and the most they can cost, and refuses unless that fits
  under `--spend-limit`;
- it refuses a case whose snapshot folder has no kit in it.

The workspace's own **Monthly spend limit** is still the hard stop: `--max-budget-usd`
stops only at an estimate.

The harness invents no arm. `arms.example.json` shows the shape of the arms file: Connor
writes each arm's prompt and limits. An arm may also name its `model` and its `effort`
(low, medium, high, xhigh or max), as arms 7 and 8 of section 14 need. The permission
mode is one of acceptEdits, auto, manual, dontAsk or plan: never bypassPermissions.

## What is not built, and what was never run

- **The runner has never started a real trial.** It is tested with a stand-in for
  `claude`. The fields it reads from the real output (`result`, `is_error`, `session_id`,
  `total_cost_usd`) are the ones the research notes name.
- `--max-turns` is not in the `claude --help` of Claude Code 2.1.353, though the protocol
  cites it from the docs. If that version rejects it, every trial comes back invalid
  ("the run printed no JSON") at once and at no cost. The smoke run shows which.
- There are no real cases yet: no private repo of snapshots, labels or hidden tests.

## The build bench

`lab bench build` asks each arm to build each case's task, in a fresh copy of the case's
snapshot. The **hidden tests** are copied in only after the run, and the count of them
that pass is the score. A run that hit a limit is recorded as a stop, and what it built
up to then is still scored.

- A build case is `{ "id", "task", "testCommand" }`. The test command must be
  `npx vitest run <file>` or `npx playwright test <file>`.
- A build arm's prompt holds `{{task}}`: arm 1, plain Claude Code, is just `{{task}}`.
- An arm marked `"kit": true` must show a lab hook from its session, as a review trial
  must. A plain arm has no kit and no canary.
- `lab bench build-score <trials.json> --compare 1,2` prints hidden tests passed, stops
  and cost per arm, and what arm 2 cost over arm 1 (the overhead ratio).

It has the same guards as `run`, and it too has never started a real trial.

## Files

`smoke.example.json` shows the shape of a cases file. The real cases live in a private
repo, as one-commit snapshots without history.

A trials file is a list of `{ "arm", "caseId", "findings", "costUsd" }`, where `findings`
is the list from a review report.

## Commands

```
npm run lab -- bench plan <cases.json> --arms 4,5 --trials 3 --cost 0.40
npm run lab -- bench score <cases.json> <trials.json> --compare 4,5
npm run lab -- bench run <cases.json> <arms.json> --trials 3 --snapshots <folder> --out <trials.json> --spend-limit 25
```
