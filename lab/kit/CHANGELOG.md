# Lab kit changelog

## 0.1.9

- Every lab change merges by itself once its checks are green. An answer that Connor typed on
  the way (`gate change`, `diff-guard ok`, `budget +<N>`) switched GitHub's auto-merge off and
  left him a merge click. Now his word in the session is enough. Where he was never asked, the
  lab asks once before the PR, and pushes nothing until he has answered: `gate change` for lab,
  CI or Claude settings files, `merge` for a one-way door that he was not asked about, and
  `merge` for a standard or critical change while the project is on trial. A `go` counts for the
  doors that the brief named then, and a migration that drops something is a door as well.
- `stop` and a raised lane hold a PR that is out already. The prompt hook sends the lead to
  `lab resume`, which makes the PR a draft, and GitHub does not merge a draft. The same goes for
  commits that were made or pushed after `lab pr`. After `stop` the lab goes on when Connor
  types a reply that does, at the latest `merge`.
- `/lab-resume` finishes the merge. When the checks are green and GitHub has not merged the PR,
  it does, at the commit that was checked and only if `lab-checks` and `lab-gate` both passed
  there. `SHIPPED` now means merged. It was printed for a green PR that was still open too.
- `/lab-resume` sees what holds a PR up. GitHub starts no checks for a PR that conflicts with
  main, so that one goes back to the lead, who merges main and checks again. A PR that stayed a
  draft is taken out of draft. Only the newest run of a workflow counts, and a skipped one does
  not hide the one that ran, nor one that was cancelled for it.
- Auto-merge is turned on only where main requires `lab-checks`, `lab-gate` and the checks that
  the project names in `requiredChecks`. GitHub would merge before the others have spoken.
- Lines added to tests no longer count toward the 40 lines that may follow the last review, so
  a fix that brings its tests does not cost a review round. Lines taken out of a test do count.
  After a review that found nothing, a change that small needs no new one: it asked for one
  after every CI fix.
- Every review seat that a change needs must have read the same last state of it. In the
  session and in the gate, a seat of an earlier round could stand in for a missing one, so a
  critical change could pass with one reviewer. The gate now also counts the seats of a lane
  that Connor raised.
- Three ways to get stuck are gone: a card whose question had settled itself kept `lab pr` from
  writing the receipt, a lane that was raised after a review never got its second seat, and a
  bug fix picked up in another place had lost the record of its failing test.
- A CI job that failed by chance costs no new commit, no new review and no click on GitHub:
  `npm run lab -- resume --rerun` starts the failed jobs of the PR again, once.
- When the review rounds are used up, Connor can type `one more review`. The card named no reply
  before.
- The cost meter says why it is unsure, in `/lab-status`, the PR and the gate's comment. A
  transcript that was only late no longer marks the spend as unsure for good.
- `lab.mjs rollout <owner/name>` updates a project from homebase. It works on a clone of its
  own, installs no packages, opens the kit PR and deletes the clone, unless that holds the
  patch of edits which the project had made to kit files. A kit PR merges by itself too where
  main requires both lab checks.
- `lab.mjs setup --repo <owner/name>` sets up the repository it names, also from a session. It
  takes the required checks from the settings on that repository's main, where `requiredChecks`
  can name the project's own, and takes nothing out of a ruleset that is there: before, an
  update put the kit's own list in its place.
- `/lab-resume <number>` for a PR whose branch holds another kit version is done by that
  version.
- In a cloud session the lab takes a PR out of draft and turns on auto-merge through the
  session's own GitHub routes, where it asked Connor to click. Not tried in one yet.

## 0.1.8

- `/lab` starts in a new session. As the first message of a session it was refused with
  "Claude Code unknown is below the kit minimum": the first hooks of a session run before
  its transcript names a version. Now the newest hook of the session that could read the
  version speaks for all of them. If none could, `/lab` says that, and not that Claude Code
  is too old. `/lab-doctor` judges the hooks the same way.
- `/lab-resume` notices a PR that GitHub merged by itself. It looked only for open PRs, so
  without a number it said that the change has no PR yet. With a number it could stop on the
  branch, which GitHub deletes after the merge. The number of an older PR no longer marks the
  change in progress as done, and the lab says when commits made after a merged PR are not in
  main.
- `/lab` and a new task on the branch of a finished change starts that task. It printed only
  `SHIPPED`, and the task was not started. The new change begins at GitHub's main of that
  moment, so nobody has to switch to main and pull first. While the last change is not
  merged yet, or another is in progress, the lab says so and keeps the task, and asks until
  Connor decides: `/lab-resume` goes on with that change, and `/lab` starts the task after its
  merge. It no longer takes the new words for the change it already has.
- A new change never gets the branch name of an earlier one. It would have found that one's
  brief and reviews.
- A change pays for its own part of a session: from the message that named the task, and not
  after it is merged. It was charged for the whole session, so talk before a change could
  use up its budget. Two changes in one session each pay for their own part.
- During a budget pause the lab's own `next`, `start`, `status`, `resume`, `doctor` and
  `note` still work, and a reviewer can still hand in its report. `next` shows the pause as a
  question, and `budget +<N>` counts at any point of it.
- A reviewer's finding can be proven. A test written as bare statements, without `test(...)`
  around them, ran as no test at all, and the finding stayed inconclusive. The lab now wraps
  it. When a proof still gives no answer, the lab prints what the run left and has the lead
  write a test of its own.
- The steps after a fix lead on. `next` asked for a review and `review-brief` for the checks,
  in a circle. Now the checks come first, then the review, also after a late commit. When two
  rounds have found something, a small last fix goes on to the receipt, and a larger one is a
  question for Connor.
- The lint check leaves out `lab-repro/`, where a finding's test is kept. It counted that file,
  so the checks after a fix failed.
- A question for Connor comes back when a budget pause or a refused edit took its place.
- The lab does not nudge a session to go on once its change is merged, or while Connor has yet
  to say which of two changes goes first.

## 0.1.7

- A kit update may change a workflow. The gate compared every file of an update with the
  release, and then still asked for a `diff-guard ok` for each workflow among them, and for
  a kit script with `--no-verify` in its text. Nobody can give one on a kit PR, so with an
  enforcing gate such an update could not be merged. Now items in the release's own files
  need no decision once the kit receipt holds, as in `lab-checks`. The comment still warns
  that a workflow changed. Any other file is held as before, also `.dependency-cruiser.cjs`
  when an update seeds it, since the release has no digest for it.
- `install` and `update` notice that the homebase clone is out of date. They compared it
  with what it last heard from GitHub, so with an old clone `update` pointed at the branch
  of the last update, or wrote an old release. Now they ask GitHub, which takes under a
  second, and name the command that brings the clone up to date. When the project already
  holds the release in homebase, `update` says that instead of asking about the old branch.
- The guard finds the branch of a folder that Git Bash on Windows spells `/c/Users/...`. It
  refused commits and pushes with `git -C` or `cd` and such a path, since it could not tell
  the branch. It still refuses them in PowerShell and in a script, where that path is a
  folder that is not there and git would go on in the session's own.
- The Claude desktop app's tools for the plan pane and for the box under a closing message
  (`mcp__ccd_turn__update_plan` and `mcp__ccd_turn__wrap_up`) are allowed in every project.
  They no longer have to stand under `extraMcpTools`, and are not logged as outside text.

## 0.1.6

- `lab-checks` compares a PR with main as it is now. It took the main the PR was opened on,
  so every PR merged since counted as part of this one: in the pilot app a PR of two text
  files failed for a workflow edit that another PR had made. Now it takes the main that
  GitHub merged the PR into for the run. With an older kit, merging main into the PR's
  branch gets around it.
- A test that fails once and passes on the rerun is named. The output said only that the
  check was flaky. Now the first three tests stand under it, each with why it failed, and
  how many more there were.

## 0.1.5

- Counting the tests takes seconds. The ratchet asks Vitest for a list of the tests, on the
  base and on the change, and Vitest 4.1 loads every test file, with all it imports, to
  make one. In the pilot app that took minutes for each side and hit a fixed limit of 10,
  which failed a good change. The base's list never came there at all, since a file it
  loaded was refused, so removed tests went unnoticed. The lab now has Vitest only read the
  files (`--static-parse`): 25 seconds for both lists of the pilot app's 9,850 tests. The
  count keeps to `checkTimeoutMinutes` too. Two limits of such a list: a row taken out of a
  `test.each` table goes unnoticed, and a file in which a function makes all the tests
  cannot be read, so the lab leaves it out and names it.
- An empty list no longer reads as no tests. When a Playwright spec does not load, the list
  holds no test at all; with such a spec on both sides, removed tests went unnoticed. Now
  the count fails and names the spec's error. The arguments of the mapped command, such as
  `--config`, go along too. Vitest neither counts nor runs copies of the project that a
  killed check left in `.lab/tmp/`.
- The diff-guard notices tests that no longer run. After the tests ran, it holds those of
  each changed test file against Vitest's report: a test of the base that something new
  keeps from running (`{ skip: true }`, an `if` or an empty loop around it, a hook that
  skips it), or that returns before its first check, needs a `diff-guard ok skip`. Before,
  only `.skip` on the changed line counted. A test turned into a comment is a deleted one,
  and tests that several files share count in whatever file they stand. Not noticed: a test
  switched off from another file, by the environment, or in a file the PR does not change.
  Playwright specs keep the rules for lines and the count.
- A test that moves to another test file with its title is not a deleted test. Tests moved
  into a shared function, a loop or `test.each` still ask.
- One `diff-guard ok` covers the count as well: `deleted-test` for a removed test, and
  `skip`, `todo` or `fixme` for one that no longer runs. The reply let the change through,
  but the count went on failing for the same tests, so a removal that Connor allowed could
  not pass, and would have failed main's own run after the merge. That run now only reports
  the count, as it does for diff-guard.
- The guard judges a command inside another one as if it stood alone. It saw a push behind
  `timeout`, but not `npx cross-env CI=1 npm run deploy`, `npx run-s build deploy`, `timeout
  5 rm -rf .lab`, `find . -name CLAUDE.md -delete`, `npx rimraf .lab`, `cmd /c rd /s /q
  .lab`, a command line given as text (`npx concurrently "git push origin main"`), or one
  that `echo` or a here-document feeds to a shell. `npm exec wrangler deploy --dry-run` was
  allowed as a dry run, though npm keeps the option for itself there and the deploy is real.
  Of a PowerShell list it saw only the last file: `Remove-Item .lab, src` passed.
- The guard reads a command that is held in a variable, when the line says what that holds:
  `CMD="npm test"; $CMD`, `cmd=(git status); "${cmd[@]}"`, `for t in git gh; do $t
  --version; done`, PowerShell `$exe = "npm"; & $exe test`, or a function that runs its
  words, `run() { echo "+ $*"; "$@"; }`. It refused them all as soon as the line named git
  or said push, merge or deploy anywhere. What the line does not say is still refused when
  it may be one of the guarded programs.
- The guard reads scripts for node and python: the commands they start and the files they
  change. It follows values through names, lists, loops, functions and paths put together
  from parts. It only looked for names, and only in inline code. So a script on the
  program's input could do anything (`python3 - <<EOF`), while inline code that just read
  `.lab/rules.json`, or named git in a comment, was refused. When a script writes a file
  whose name cannot be told, each path in it counts, but for those it only reads or leaves
  out. Inline code in other languages is still judged by the names in it.
- The guard no longer refuses what is harmless: a word that is no command (`grep -rn git
  src`, `which claude`, `mkdir -p src/claude`, `npx vitest run claude`), a push with `2>&1`
  behind it, a question for help or a version (`npx wrangler deploy --help`, `npm exec
  wrangler --version`), an install that names a program (`pnpm add -D wrangler`), and a copy
  of a protected file to another place. Over 7,115 commands from real sessions, it refuses 6
  more than 0.1.4 did, each a write to a protected path that 0.1.4 overlooked, and 133
  fewer.
- No reply is offered where it would lift nothing: for `cp CLAUDE.md $DIR/`, whose target
  may be another checkout, the denial asks for the path written out.
- What the guard still cannot see, and the checks on the PR are for: what an npm script or a
  script file does, a path held in a variable, and names that only come up while the command
  runs, such as what `xargs` reads or a PowerShell pipeline passes on.
- Every lab app shows in Connor's session widget. The merged settings bring the hooks of
  code-widget, which report a session to his own relay, in the background, and only in a
  cloud session whose environment sets the widget's two variables. An app that has them
  already does not get them twice. `lab.mjs release` asks for a renewed block, and
  uninstalling the kit takes the hooks out and says so.
- A project's own hook stays when it shares a group with one of the kit's in
  `.claude/settings.json`. An update took the whole group out.
- The installer reads every file of the project that it needs before it changes anything. A
  comment in `.claude/settings.json`, or a comma too many in `.lab/project.json`, stopped it
  halfway, on a new branch with half the kit written; now it names the file and stops on
  main. Whatever stops it later, the output has the commands that lead back, which keep the
  lab's own working files. A byte order
  mark, which some Windows editors put in front of a file, stops nothing. A branch left from
  an earlier run is named, with the way out: a second `repair` died of git's own error.
- Uninstalling no longer commits the lab's working files. The kit's lines in `.gitignore`
  kept `.lab/work/` and `.lab/tmp/` out of git, and uninstall takes those lines out before
  it commits. The files stay in the folder, and the output names them.
- Before the update from 0.1.4: that version's gate judges the update PR by its own rules,
  and refuses it where main has widget hooks added by hand, a hook of the project's own
  inside one of the kit's groups in `.claude/settings.json`, or a byte order mark in that
  file or in `package.json`. Put these right first, in a PR of its own.

## 0.1.4

- The reviewer runs on Opus 5.6 (`claude-opus-5-6`, still at effort high), at Opus 5.5's
  price. That model needs Claude Code 2.1.354, so this is the kit's minimum now: `lab
  start` and doctor refuse an older version. Claude Code's stable update channel can be
  behind it, and the refusal says how to switch.
- Every checkout of the repository is guarded. G7 to G9 covered the folder the lab runs
  from and agents' checkouts inside it, so a session could edit the workflows, kit files
  or Claude settings of a worktree beside the project, such as a desktop app session's
  own. A path in any checkout is now judged by the path inside it, for the file tools and
  for shell writes, git's `-C` and `--work-tree` included. A reviewer may not read there
  either (GC5). A second clone is still another repository to the guard.
- A checkout's `.git` and the records in `.git/worktrees/` may not be changed by hand: the
  guard knows a checkout by them, so moving one away would have switched it off there.
- Unpacking an archive over a whole checkout, or bringing a whole other commit into it
  (`git checkout main -- .`), needs `gate change`, as a patch does.
- The managed guard takes its folder from where the session was started, as the project's
  guard does, so an approval still counts after the session moved to another checkout.
- `gate change` is offered only where it works. The reply is recorded on the lab change
  in the session's folder, so in another checkout, or with no lab change in progress, the
  denial now says that it lifts nothing and what to do instead. The guard used to send a
  session to Connor for a reply that did nothing. The CLAUDE.md block says it too.
- After `gate change`, a shell write whose path hides its checkout behind a variable or a
  wildcard (`$DIR/.github/ci.yml`) is still refused: it could lie in another checkout.
- A command that the lab stopped at its time limit says so, and names
  `checkTimeoutMinutes`. It read as a fault of the project before ("the run left no test
  report", "the linter left no JSON to read"). Lint keeps to `checkTimeoutMinutes` now
  too, and an acceptance check cut off this way is INCONCLUSIVE, not NOT VERIFIED.
- A command stopped at its time limit is stopped with everything it started. Only its
  shell ended before: the test run inside it went on in the background, and on Windows it
  kept its folder locked. `limited.mjs` now runs each command and keeps to the limit.
- A check may print more than 1 MB. Node stops a command there unless told otherwise, so
  a loud test run or build failed for its output alone.

## 0.1.3

Found by firing a pilot-app session's usual calls at the installed guard: it blocked all
of the app's own agents, in every session, with or without a `/lab` change.

- A project's own agents and tools: `extraAgents` and `extraMcpTools` in
  `.lab/project.json` name the agents and MCP tools its sessions may use beyond the
  lab's own (G10 and G12). Both are optional, and nothing is listed by default. A list
  cannot name the lab's agents, a fork or every MCP server; G14 still stops a listed
  GitHub tool from merging, pushing or deleting; and the file is a G7 path, so a session
  adds to it only after `gate change`. A file that cannot be read allows nobody. The
  managed guard reads the same list. What this gives up: a listed agent's work is not a
  lab review, and it runs on the project's own prompt and model.
- An agent's own checkout: Claude Code gives an agent with `isolation: worktree` a copy
  of the repository under `.claude/worktrees/`, and G7 protects everything under
  `.claude/`, so such an agent could not edit one file. A path in a checkout is now
  judged by the path inside it: its app code may change, and its own `.lab/`, `.claude/`,
  `.github/` and `CLAUDE.md` are protected like the main ones. A reviewer may not read
  there (GC5), its tests are not run or counted as the project's, and doctor notes a
  project that lets agents run without ignoring that folder in git. The managed guard
  takes the main checkout as its root when an agent works in one of these.
- Shell writes: the guard reads braces, and judges a wildcard by the folder it starts
  from, so `rm ../../settings.*` in a checkout or `cd .lab && rm *` is refused.
- Budget: a subagent's usage is priced on its own tool calls, not only once it stops, so
  the ceiling also stops a project's agent, which has no turn limit of the lab's. This
  reads the transcript where Claude Code keeps it today; if that moves, the usage is
  counted when the agent stops, as before.
- `update` and `repair` leave `.lab/baseline.json` alone. Every update took the lint
  baseline again, and `lab-gate` failed the PR for changing a file that is not the
  kit's. The lint count now leaves out the kit's own files and agents' checkouts, so an
  update cannot bring new problems of its own.
- Prices: `.lab/prices.json` holds the current Claude models, read from Anthropic's price
  table on 2026-12-21. Fable 5.2 was priced at half its rate and Haiku 5.5's cache reads
  at half theirs; Opus 5.6 and the Sonnets were unknown, which marked the meter
  unreliable.
- `lab doctor` notes which of the project's own agents the guard blocks, so an install
  says so instead of a session finding out. The installer prints that note, and no
  longer prints a fix without the check it belongs to.
- New repos: git and ESLint ignore agents' checkouts.
- Known and left alone: Haiku 5.5 costs five times as much for a prompt over 100,000
  tokens, and the meter prices it at the lower rate. In a repo made by `install --new`,
  `build` fails until there is a workspace and `e2e` until there is a browser test, so
  the first critical change has to bring both: no tests is never a pass.

## 0.1.2

- The run on main after a merge (`lab check --ci` on a push) no longer fails on
  diff-guard. Decisions live in the PR body, which that run does not have, so it failed
  after every kit install and after any PR with a `diff-guard ok`. It now names the items
  and passes; they are judged on the PR, where the check can block.
- Installer: untracked files the lab left behind (`.lab/work/`, `.lab/tmp/`, `lab-repro/`,
  `lab-reviews/`) no longer count as uncommitted changes. After an abandoned install, a
  canary record on main blocked the next one.
- Known and left alone: when GitHub cancels a `lab-checks` run seconds after it starts
  (a PR opened and marked ready at once), the cancelled run's summary job stays on the
  PR as a red entry beside the green one of the run that replaced it. Skipping the
  summary job on a cancelled run would make it read as passed to a ruleset, so it is
  not changed.

## 0.1.1

Fixes found by installing 0.1.0 in the pilot app. The first three made the install PR
fail the kit's own `lab-checks`.

- Secrets: gitleaks read a digest in the kit's lock (`.lab/lock.json`) as a key. The
  kit's gitleaks config now lifts the generic key rule for that one file, whose values
  the lock's schema holds to 64 hex digits. No rule is turned off and no other path is
  excused.
- Diff-guard in `lab check --ci`: on a PR whose receipt is a kit receipt, the files that
  receipt lists (and the architecture rules file an install seeds) are left to
  `lab-gate`, which compares each with the release. Before, every install and update
  was held for three decisions nobody could give. `lab-checks` runs the PR's own copy of
  the kit, so this is a convenience and not a control: the control is `lab-gate`.
- First install: with no project file on the base branch, the lane's commands are no
  longer counted as missing. Only the built-in checks run, as before.
- Measured repro (protocol section 9): the coverage settings now go in through a config
  the lab writes (`lab-repro/vitest.measure.config.ts`, the project's own config with
  the settings merged in) when the project has a Vitest config at its root. A project's
  config can read the command line and change what it runs on a coverage flag: the pilot
  app left its Worker tests out, so a finding in Worker code could never be confirmed.
  A measured run now passes or fails by its test report, since a project's own coverage
  thresholds made every passing one-test run exit non-zero, and a confirmed finding
  could never be marked fixed.
- Time: `checkTimeoutMinutes` in `.lab/project.json` (1 to 60, optional) lifts the 20
  minutes one mapped command may run, and the `lab-checks` job's limit goes from 30 to
  90 minutes.
- Installer: end-to-end tests are proposed only when a Playwright config is at the
  project root. With the config elsewhere, `npx playwright test` finds none.

## 0.1.0

Built in small pull requests from [`../PROTOCOL.md`](../PROTOCOL.md). `release.json` is
written. The release exists once those pull requests are merged and Connor has made the
tag `lab-kit-v0.1.0` on main.

- Lane rules: `files/.lab/lanes.json`, with the glob matcher and the lane computation in
  `files/.lab/lib/` (protocol section 2).
- Schemas: a small validator in `files/.lab/lib/schema.mjs` and the schemas of the
  config files (lanes, lock, project, prices, quarantine, baseline, release, components)
  in `files/.lab/schemas/` (protocol section 6). Unknown keys fail.
- Shell reading for the guard: `files/.lab/lib/shell.mjs` splits a Bash or PowerShell
  command line into its simple commands, nested ones included, and says when a quote
  or bracket never closes (protocol section 12).
- Guard, part 1: `files/.lab/rules.json`, its schema, and the guard's decision function
  in `files/.lab/lib/guard.mjs` with the git rules G1 to G3 and the always-on git forms
  (protected settings, aliases, git run through another program, unreadable commands).
  kit-test prints each bite test and shows it passes through once its rule is removed.
- Guard, part 2: G4 (GitHub writes through gh, curl and the PowerShell web cmdlets),
  G5 (wrangler and cf beyond a local allowlist, `lab deploy`, `npm run deploy*`) and
  G6 (a nested claude), in `files/.lab/lib/guard-tools.mjs`.
- Guard, part 3: G7 (kit, workflow and Claude settings files, lifted by `gate change`),
  G8 (lab state) and G9 (local and user settings) for the Edit, Write and NotebookEdit
  tools, in `files/.lab/lib/guard-files.mjs`, with the path resolver in `paths.mjs`
  that follows `..`, `~`, either slash and links before a path is matched.
- Guard, part 4: G7 to G9 for shell commands, in `files/.lab/lib/guard-writes.mjs`:
  redirects, programs that write, move or delete files, git commands that rewrite
  paths, link creation, inline code that names a protected path, and running a
  `.lab/hooks/` script by hand. A `cd` earlier in the command line is taken into account.
- Guard, part 5: G10 (only the exact `lab-reviewer` dispatch, or `lab-scout`), G12
  (outside text and MCP tools), G14 (GitHub MCP writes) and the reviewer read guard, in
  `files/.lab/lib/guard-agents.mjs`.
- Records: schemas for state, canary, finding, review, review record, receipt, gate
  comment and verdict file, and `files/.lab/lib/receipt.mjs`, which writes and strictly
  reads the records kept in PR text and gives kit files their LF digests.
- Cost meter: `files/.lab/prices.json`, `lib/prices.mjs` and `lib/meter.mjs`, which
  prices the new part of a transcript and counts each response once, and guard rule
  G13, the budget brake (protocol section 8).
- Diff checks: `lib/diff.mjs` reads `git diff` output; `lib/secrets.mjs` holds the lab's
  one list of secret patterns and scans added lines; `lib/diffguard.mjs` finds focused
  or skipped tests, type-check suppressions, skip-CI markers and the rest of the
  diff-guard list, and says which need Connor's `diff-guard ok` in each lane.
- Git layer and the first command: `lib/git.mjs` (every call ignores `.gitattributes`
  from the change, and it finds the files CLAUDE.md and AGENTS.md import) and
  `bin/lab.mjs` with `lab size`, which prints the lane of the current change and why.
- The guard hook: `files/.lab/hooks/guard.mjs`, the script Claude Code runs before each
  matched tool call, and `lib/state.mjs`, which reads and writes `state.json` and the
  hook canaries under a lock. Tested end to end in a real repository.
- Merge files: `merge/settings.lab.json`, `merge/CLAUDE.lab.md`, `merge/gitignore.lab`
  and `merge/gitattributes.lab`, with `files/.lab/lib/merge.mjs`, which merges each into
  a project's own file by key and keeps the rest.
- The prompt hook: `files/.lab/hooks/prompt.mjs` and `lib/replies.mjs`. It copies the
  task typed with `/lab` and records a reply only when the whole message is one the
  pending card offers (protocol section 4).
- Three small hooks: `session-start.mjs` (canary, and `npm ci` in a cloud session when
  the lockfile changed), `stop.mjs` (one nudge when checks have not passed on the
  current tree) and `config-change.mjs` (blocks a settings reload during a session).
- Review capture: `lib/review.mjs` seals a review brief with the sha256 of its body and
  checks a reviewer's report against its brief, the current tree and the report
  schema; guard rule G11 applies those checks to SubagentHandback (protocol section 9).
  With it, every guard rule G1 to G14 has a bite test in the kit-test log.
- The last two hooks: `handback.mjs` and `subagent-stop.mjs`, with `lib/capture.mjs`.
  They write the review file of an accepted report, mark a seat INCOMPLETE when capture
  fails twice, and add each subagent's usage to the meter and the PR spend.
- Session files: the `lab-reviewer` and `lab-scout` agent files, the six skills (`lab`,
  `lab-resume`, `lab-review`, `lab-status`, `lab-retro`, `lab-doctor`) and the six
  templates with their renderer, `lib/templates.mjs`.
- Gate logic: `lib/gate.mjs`, the gate's verdict as a pure function (PASS,
  PASS-WITH-WARNINGS, FAIL, NO-RECEIPT; observe and enforce modes), and the text of the
  gate comment.
- The gate in CI: `files/.github/workflows/lab-gate.yml`, the `lab gate` command,
  `lib/gate-run.mjs` (gathers the facts from git and GitHub, posts the sticky comment,
  writes the verdict file, checks a kit receipt) and `lib/github.mjs` (REST calls
  through `gh api`).
- `lab start`: step 1 of the loop, in `lib/start.mjs`. It checks the kit against the
  lock, the hook canaries of this session, the Claude Code version, fork mode, local
  settings, a clean tree, a fresh main and a red main, then makes the branch and the
  first state from the captured task.
- `lab next`, `lab brief` and `lab note`: the state machine's core in `lib/flow.mjs`
  and the brief in `lib/brief.mjs`, through the red-main card, the brief, the one-way
  door and the build step.
- `lab check`: step 5, in `lib/checks.mjs`. It runs the lane's mapped commands on the
  committed tree, takes test counts from the runner's JSON report, reruns a failed test
  once, scans for secrets, applies diff-guard, and records each result with the tree.
- `lab review-brief`: step 6, in `lib/review-step.mjs`. It writes the review diff and a
  sealed brief per seat, prints the exact dispatch the guard allows, and handles round
  2. `lab next` waits for every seat before moving on.
- `lab findings`: step 7, in `lib/findings.mjs`. A finding is confirmed by a failing
  assertion in its repro on the reviewed tree, fixed when the same repro passes on a
  later tree, refuted by its own repro passing, and otherwise settled only by Connor.
- `lab receipt` and `lab pr`: steps 8 to 10, in `lib/receipt-step.mjs`. The receipt is
  built from the state for the head tree and refused when the state does not support
  it; `lab pr` puts it into the PR body, marks the PR ready and turns on auto-merge
  where section 0 allows it.
- `lab resume` and `lab status`, in `lib/resume.mjs`. Resume rebuilds a change's state,
  brief and notes from its PR when the session has none, reads what CI did, and ends
  with `SHIPPED <url>`, a way back to the checks, or `NEEDS CONNOR`.
- Seed files and `components.json`: the project settings, quarantine list, architecture
  rules, notebook pages and first decision record a project starts with, and the list
  of the lab's parts with what each must earn.
- The installer and the release step: `bin/lab.mjs` and `bin/installer.mjs`, with
  `install`, `update`, `repair` and `release`. It copies kit files, merges, seeds,
  proposes the project's commands, writes the lock and makes one commit on its branch.
- CI checks: `files/.github/workflows/lab-checks.yml` with `lab check --ci` and
  `lab doctor --ci` (`lib/ci.mjs`). The commands and lanes come from the base branch,
  and the job holds a read-only token and no secret.
- Selftest: `files/.github/workflows/lab-selftest.yml` and `lab selftest`
  (`lib/selftest.mjs`). Once a week it plants bait for the guard, diff-guard, the
  secret scan, the lanes, the receipt and the gate, and fails if any gets through.
- Deploys: `lab deploy` (`lib/deploy.mjs`), the laptop deploy that refuses unless HEAD
  is a clean, green `origin/main` and always logs out of Cloudflare, and the optional
  `optional/.github/workflows/lab-deploy.yml` for deploy on merge.
- The guard hook now prices the lead's transcript on each call, so the budget brake
  works on real spend. Three small commands in `lib/small-steps.mjs`:
  `lab size --raise`, `lab scout-brief` and `lab handoff` (read back by
  `lab resume <subject>`).
- `lab notebook lint` (`lib/notebook.mjs`): page budgets, citations checked against the
  code, decision records immutable once accepted, each pitfall with its enforcer, and
  no imported notebook pages. Files a pitfall cites are now a lane input.
- PRs outside the loop (`lib/outside.mjs`): `lab pr --kit-install` and `--kit-update`
  open the kit PR with its kit receipt; `lab review-brief --pr <n>` or `--commit <sha>`
  starts a two-seat review with a fixed task line, and `lab pr --review-record` posts
  the sticky review record.
- Review guides: `lab review-doc` and `lib/docx.mjs`, a dependency-free .docx writer and
  reader. A guide leads Connor through steps with a blank for each answer, and his
  answers are read back from the saved file.
- Guest models (`lib/guest.mjs`): `lab guest start` makes a guest branch with the same
  brief, `lab guest pr` opens it as an outside PR that is never auto-merged, and
  `lab adopt` takes a guest's ticket into a Claude lead's change as unreviewed work.
- `lab red` and `lab baseline` (`lib/redbase.mjs`): a bug fix's test must be recorded
  failing on an assertion before the fix, and lint is counted per file and rule against
  a baseline so that only new problems fail.
- `lab doctor` (`lib/doctor.mjs`): kit files against the lock, the project's settings
  against the kit's, local and user settings, skills, the session's switches and the
  tools. `lab doctor --canaries` lists each hook's last fire in this session.
- `lab tools` (`lib/tools.mjs`): downloads the pinned gitleaks 8.30.1 for a cloud
  session and checks its sha256 before unpacking anything.
- Installer `setup` (`bin/setup.mjs`): merge options, Dependabot and the `lab-main`
  ruleset through `gh api`. Installer `uninstall`: removes the kit files and the kit's
  part of the merged files on its own branch, and keeps the project's own lab files.
- Installer `install --new` and `seed/new/`: a private root package.json with npm
  workspaces, a strict tsconfig, and ESLint, Vitest and Playwright configs. A new repo
  starts with the gate enforcing and reviews on.
- Installer `install-managed` and `optional/managed/`: the managed settings file and a
  managed copy of the guard that acts only in a repo that has the kit.
- `fixture/`: a tiny npm-workspaces app with a Worker, a must-fail case for each
  architecture rule, and `check-rules.mjs`, which runs the real dependency-cruiser on them.
- `lab bench plan` and `lab bench score` (`lib/bench.mjs`, `bench/`): label hashes,
  scoring by script, paired comparison of arms, and a run's size and cost printed first.
  Nothing in it starts a trial.
- The test ratchet (`lib/ratchet.mjs`), from the standard lane up: the runners' own test
  lists on the base and on the head; fewer tests or more skips fail.
- The Dependencies lockfile check (`lib/deps.mjs`): on any lockfile change, every
  package must resolve to the npm registry under its own name and version.
- The static D1 migrations check (`lib/migrations.mjs`): old migrations unchanged,
  numbers without gaps or repeats, and `-- lab: destructive-ok <reason>` on a DROP, a
  RENAME or a DELETE without WHERE.
- gitleaks in the Secrets check (`lib/gitleaks.mjs`, `.lab/gitleaks/`): the change's
  commits are scanned with the kit's own config and ignore file, with `gitleaks:allow`
  ignored. `lab-checks` gets the pinned gitleaks with `lab tools` and requires it.
- Installer `update` and `repair` save the project's own edits to kit files as a patch
  in `.lab/tmp/` before they overwrite them.
- Strict red-first in `lab-checks` (`lib/redfirst.mjs`): each test the receipt names as
  red is copied onto the base tree, where it must fail an assertion, and must pass on
  the head.
- The report reader now tells a Playwright assertion failure from a crash or a timeout,
  so `lab red` and strict red-first work for Playwright specs.
- `lab status --retro` (`lib/retro.mjs`): recent changes with their failed and flaky
  checks, findings, replies, decisions, spend and notes, for `/lab-retro`.
- In `lab-checks`, Chromium is installed for Playwright before an end-to-end run
  (`npx playwright install --with-deps chromium`); a failed install fails the check.
- Acceptance verdicts (`lib/acceptance.mjs`): `lab check` runs each acceptance check's
  verify-by command and records VERIFIED, NOT VERIFIED or INCONCLUSIVE with its evidence.
- The gate recomputes a kit PR's merged files from main's copy and the release's merge
  sources, holds seeded files, the lock and package.json to what a kit PR may write.
- Escalation: a confirmed P0 from round 1 adds one review seat to the rounds that
  follow, on the same budget.
- Fix: running a reviewer's repro test now writes `lab-repro/vitest.config.ts`, which
  its command names. Without it every such repro failed to start.
- Fixes from a real end-to-end run: `install --new` seeds a `.gitignore` (a new repo
  had none, so `node_modules` was committed); `lab review-brief` waits for the checks
  to pass on the tree; doctor's version probes no longer print a Node warning.
- A failed test check names the failed tests and why, from the runner's report.
- The npm audits of the Dependencies check: advisories warn, and a package with an
  invalid or missing registry signature blocks.
- Doctor's three GitHub checks: no Actions secrets beyond the two for deploys, an
  active branch ruleset, and a read-only default workflow token.
- The installer fires the new guard before it commits, and from the command line runs
  `npm install`, `lab baseline` and doctor itself. Where the project has ESLint it maps
  lint to the direct command, so lint can be counted.
- Doctor checks that the managed guard, where installed, holds this project's release
  of the kit.
- Escalation by red CI heads: two red `lab-checks` heads in a row add one review seat,
  which is how a quick change comes to have one.
- A builder-written Vitest repro confirms a finding only when it also ran a cited line,
  measured with Istanbul coverage. The installer adds the coverage package at the
  project's Vitest version.
- On a first install the installer asks about each command: Enter accepts the proposal,
  a dash leaves it UNMAPPED, text replaces it. `--yes` takes the proposals as they are.
- Biome's JSON is counted per file and rule like ESLint's, so a project on Biome gets
  the lint baseline too.
- `rulesets/lab-main.json`: the ruleset with both required checks, for import by hand.
- `lab bench run`: starts the review bench's trials under a spend limit, on the bench's
  own API key, and marks a trial valid only when a lab hook fired in it.
- `lab bench build` and `build-score`: the build bench, scored by hidden acceptance
  tests copied in after each run, with stops, cost and the overhead ratio.
- Fixes from the review of pull request 77:
  - Guard: the words after a command runner (`timeout`, `setsid`, `find -exec`) are
    read as a command of their own; a variable or a substitution as the program word is
    denied on a line that names a guarded program or says push, merge or deploy; GC1
    also covers the settings whose value is a program git runs (`core.sshCommand`,
    `core.pager`, `core.editor`, `core.askPass`, `core.gitProxy`, `diff.external` and
    the like); downloads, archives and `patch` count as writes under G7.
  - Gate: a pull request with no receipt fails when it changes a G7 path or a kit file,
    review record or not; unpinned actions fail only in the workflows a pull request
    changes, and `lab doctor` reports the ones a project already had.
  - `/lab-review pr <n>` refuses, before it switches branches, a pull request that
    changes a G7 path or the `lab` script in package.json.
  - `lab pr`, kit PRs and guest PRs go on when GitHub refuses to mark the PR ready or
    to turn on auto-merge: they print the step left for Connor and record the phase.
- Kit tests: `test/run.mjs`, run by the `kit-test` workflow on Windows and Linux.

### Built, and not yet run for real

Every part of the kit tree in section 12 of the protocol is built and has kit tests.
These parts have run only against stand-ins, since they need a live Claude Code
session, a GitHub runner in a repo that has the kit, an administrator window or money.
Stage 1 of the protocol is where they are first tried:

- the hooks and the guard on real tool calls, the review seats, the receipt and `lab pr`;
- `lab-checks` and `lab-gate` on a runner;
- `setup` (the ruleset) and `install-managed`;
- the cloud path of `lab tools`;
- the installer's prompt, in a real terminal;
- both bench runners. Whether Claude Code still accepts `--max-turns`, which its help
  text no longer lists, is for the smoke run to show.

`rulesets/lab-main.json` is what `setup --enforce` sends, not yet a download from a real
repo's ruleset. Compare it with the pilot repo's export in Stage 5a.

### Outside the kit

- The ledger, the auditor, lessons and outside reviews belong to the homebase-lab Worker
  (`cloud/lab/`), which later stages build.
- Bench cases: the private repo of snapshots, labels and hidden tests.
- A linter other than ESLint or Biome passes or fails on its exit code, with no baseline.
