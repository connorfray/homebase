# Standards

What reviewers check a change against, besides whether it does what Connor asked. Keep it short: a rule belongs here only if a reviewer can point to code that breaks it.

- **Input from outside** (a request, a file, a message, another service) is checked for shape and size before it is used.
- **Errors are handled where they can be acted on.** No empty catch blocks; a caught error is logged, returned or rethrown.
- **Secrets** never appear in code, logs, error messages or test fixtures.
- **Data changes** that cannot be undone (a dropped column, a bulk delete) come with a way back, in the PR.
- **Tests** check behavior through the highest-level interface that works, and a bug fix has a test that fails on the old code.
- **Scope.** A change nobody asked for (a refactor, a rename, a new option) is a P2 finding with category `scope`.
