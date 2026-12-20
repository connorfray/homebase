# Brief

Branch: {{branch}}
Lane (predicted): {{lane}}

## Goal

{{goal}}

## Connor's words

Copied by the prompt hook when he typed them.

<owner-words>
{{task}}
</owner-words>

## Acceptance checks

Each has a verify-by command that fails today, and the evidence level it will reach (live run, test, type check or none).

{{acceptance}}

## Test seam

The highest level that works.

{{testSeam}}

## Regression test

For a bug fix: the test that fails on the old code. Otherwise "not a fix".

{{regressionTest}}

## Out of scope

{{outOfScope}}

## Predicted change

Paths:
{{predictedPaths}}

Counted lines: {{predictedLines}}

## Lessons

{{lessons}}

## Rule

Make the smallest change that passes the acceptance checks; no unrequested refactors.
