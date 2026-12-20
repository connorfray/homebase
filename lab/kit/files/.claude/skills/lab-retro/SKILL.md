---
name: lab-retro
description: Look back at recent lab changes and propose what to keep from them. Connor types /lab-retro.
disable-model-invocation: true
---

# /lab-retro

1. Run `npm run lab -- status --retro`. It lists recent changes with their findings, failed checks and notes.
2. Propose at most 5 items, numbered, cheapest durable form first:
   - a **check** (an architecture, type or lint rule, or a test) when code can enforce it;
   - a **pitfall** for `docs/lab/pitfalls.md` when the same mistake happened twice, naming the test or rule that enforces it;
   - a **lesson** only when it recurs, cannot be derived from the code, can be checked, and cites a project and a PR.
3. Show the list and stop. Connor answers `lesson yes <numbers>` for the lessons he wants proposed.
4. For each number he gave, call the homebase-lab tool `lab_lesson_propose`. Checks and pitfalls go through `/lab` as ordinary changes.

You can only propose a lesson. Connor approves it on the homebase-lab page.
