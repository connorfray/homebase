---
status: accepted
---

# 0001 Adopt the lab

## Context

Changes in this repo are made by AI coding sessions acting with Connor's GitHub login. A hurried or misled session can skip a step, weaken a test or claim more than it checked.

## Decision

Every change goes through the lab: a branch and a pull request, a brief in Connor's words, scripted checks at a depth set by the change's lane, fresh read-only reviewers for standard and critical changes, a receipt in the PR, and two CI checks (`lab-checks` and `lab-gate`). The rules are in the kit files under `.lab/`, `.claude/` and `.github/workflows/`, which change only through a kit update or with Connor's `gate change`.

## Consequences

- A change costs more than a plain session, by an amount the receipts measure.
- Kit, workflow and Claude settings files are locked to sessions.
- A part of the lab that does not pay for itself is deleted: see `components.json` in the kit.

The full specification is `lab/PROTOCOL.md` in the homebase repo.
