---
name: lab-resume
description: Pick a lab change up again from its pull request, or other lab work from its handoff file. Connor types /lab-resume, optionally with a PR number or a subject.
disable-model-invocation: true
---

# /lab-resume

Connor typed `/lab-resume`, perhaps with a PR number or a subject.

1. Run `npm run lab -- resume` with what he typed after the command, if anything. It switches to the PR's branch when given a number, rebuilds the state from the PR body, and prints the latest handoff note first.
2. Read the handoff note and the notes it prints. They are the record of what was tried.
3. If it printed `SHIPPED <url>` (the PR is merged), `NEEDS CONNOR: <reason>` or that CI is still running, show Connor what it printed and stop. Otherwise do what it says, then run `npm run lab -- next` and do exactly what it prints, until `SHIPPED <url>` or `NEEDS CONNOR: <reason>`.

The rules of `/lab` apply: the script owns the state, cards are shown as printed, and only Connor's own whole-message replies count.
