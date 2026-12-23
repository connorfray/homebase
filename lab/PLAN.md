# Lab plan

Date: 2026-12-18. Status: decisions made, ready to build. The full specification is [`PROTOCOL.md`](PROTOCOL.md); the evidence behind it is in [`research/`](research/README.md).

## The answer in brief

- **Each project becomes a lab by adding a small kit of files to its repo.** You type `/lab` and what you want. A script walks Claude through the same steps every time, hooks (small scripts that Claude Code runs by itself, such as the guard, which checks each command and file edit before it runs) stop steps being skipped, and two GitHub checks confirm the result: `lab-checks` runs the tests, and the gate (`lab-gate`) compares the pull request (PR) with its receipt (the record in the PR description of what ran, what it cost and who approved) and posts its verdict on the PR as the gate comment. Claude Code on your laptop is the default; cloud sessions use the same files.
- **Every change goes on a branch and becomes a pull request (PR) that GitHub merges by itself once its checks pass,** so GitHub, not Claude, runs the final checks. Your click is needed only for the exceptions in "What is automated". `/lab` makes the branch and the PR for you.
- **A script sorts each change into one of four lanes** (docs, quick, standard, critical) by the files it touches and its size. Riskier changes get more checks and fresh reviewers; small ones get almost none. A lane can go up, never down.
- **Distinct roles, no personas.** Your main Claude session builds. Reviewers are separate, read-only Claude agents (Opus 5.6, high effort) that see only your words and the code, never the builder's explanation; a problem they find is closed by a test, not by argument. A cheap Haiku 5.5 scout summarizes files for the builder, scripts and CI do the checking, an auditor in homebase-lab (see below) watches from Stage 3, and another AI lab's model reviews risky changes from Stage 4. Planning personas were left out: gstack's one measured plan review gained nothing.
- **Best practices are checks, not advice:** types, lint, unit and end-to-end tests, architecture rules, secret scans and dependency audits run at each lane's depth, and a bug fix needs a test that fails on the old code.
- **Cost: about 1.5 times a plain Claude Code session** (an estimate until a benchmark run compares the two). Each PR has a spending ceiling; at the ceiling, work pauses and asks you.
- **homebase gets one new hosted Worker, homebase-lab,** for what must live outside the session: a daily audit of your repos, a cost ledger, lessons only you approve and, later, reviews by other AI labs' models using keys Claude never sees. An MCP server cannot make Claude follow a process, so the process itself lives in each repo.
- **Honest limit:** Claude works with your GitHub login. You are on GitHub Pro, so from Stage 1 GitHub itself refuses direct pushes to main and merges with failing checks. It cannot stop a session from clicking merge on a green PR, or from faking your typed approval inside a session: those rest on instructions and session hooks, as the table under "Why it's hard to cheat" shows.
- **Rollout: about 8 weeks in stages, with your current app as the pilot.** Claude builds the kit; your part is a few settings, commands and checks per stage (see the build plan) and merging PRs.

## What is automated

You chose less manual work, from the start, over your own last look (2026-12-19):

- **Merging.** When a change is ready, the lab sets its PR to merge by itself, and GitHub merges it once the required checks pass. If GitHub did not, `/lab-resume` does it once they are green. You do not click or read. A question you answered in the session never comes back as a click on GitHub. Where the lab never asked you, it asks once before the PR and you type one word: for changed lab, CI or Claude settings files, for a one-way door that nobody foresaw, and, while a project is on trial (reviewers off, or the gate only watching), for every standard or critical change.
- **Deploying.** From Stage 1, each merge to main deploys by itself.
- **Setup.** One command, `lab.mjs setup`, sets a repo's merge options, Dependabot and ruleset, for the pilot app and for each new project.

Still yours: questions Claude cannot settle, one-way doors, `gate change`, `diff-guard ok`, `merge` and budget pauses, typed in the session; the merge click for PRs the lab did not make; rollbacks; the Friday check. Your typed answer is the last human look at such a change, for example when it switches a test off, so read the card before you answer.

What this costs: from Stage 2, a change to sign-in, payments or data can reach production with no human look. It rests on the tests, two reviewers, the gate and, from Stage 4, another lab's review. A fake receipt or a faked check would now ship instead of waiting for you. The daily audit (Stage 3) tells you afterwards, and rollback undoes a deploy. I recommended against auto-merging standard and critical changes; say the word and those go back to your click.

## Trying another lab's model

The default stays a Claude lead. When you want to see what Astra or another lab's model does with a task, ask for it one of two ways:

- **As the lead.** You run `npm run lab -- guest start <model> <task>`, which makes a branch and writes the same task brief a Claude lead would get. You start the other lab's own coding tool there and let it build. `npm run lab -- guest pr` opens the pull request, and the roles flip so the review stays independent: two Claude reviewers check the guest's work, and the tests, the gate and the audit run as usual.
- **As a specialist beside Claude.** Claude keeps the change and hands the guest one piece on its own branch. Claude takes the result in as unreviewed work, so the reviewers see it before anything merges.

Three limits. A guest's change never merges by itself: you click. The lab's session guard and cost ceiling do not run inside another lab's tool, so cap its spending at its provider and keep it away from sign-in, payment and deploy code unless you are watching. And which coding tool each provider offers, and how to set it up, is not researched yet. Astra is OpenAI's and Neon is Google's Gemini model, as you told me; my research notes cover neither one's coding tool.

## Review guides

Whenever there is something for you to check or test (a change waiting for your click, a stage's acceptance list, the Friday check, a rollback test), Claude gives you a Word document that leads you through it step by step. Each step says what to open or run and what you should see, with a blank line right there for your answer or for anything that looks wrong.

- **Laptop session:** the file is saved in the project's `lab-reviews` folder, named by date and subject. Fill it in, save it, and tell Claude it is done; Claude reads your answers from the file.
- **Cloud session:** if your laptop folder is connected to the session, the file is saved in the same `lab-reviews` folder. If not, Claude gives you the file to download; fill it in and upload it back.
- **One limit:** the document collects your findings and notes. Replies that unlock something (`go`, `gate change`, `diff-guard ok`, `budget +5`) must still be typed in the session, because a file is something a session could write itself.

## Session handoffs

A change is handed from one session to the next through its pull request, which holds the task, the spend and Claude's running notes; `/lab-resume` picks up from there, on the laptop or in the cloud. Two rules make that dependable:

- **A note before every stop.** Claude cannot show you a "clear and resume" card until it has saved a handoff note: what is done, what is in progress, what failed and why, and the next step.
- **Work that is not a pull request gets a handoff file.** Stage setup, a review guide in progress or an investigation is saved to the project's `lab-reviews` folder, and `/lab-resume <subject>` starts from it. In a cloud session without your laptop folder, Claude gives you the file to upload to the next session.

## What you'll do day to day

On your laptop, in PowerShell:

1. Go to the project folder and run `claude`.
2. Type `/lab` and the task in plain words, for example `/lab add a dark mode switch to settings`.
3. Claude shows the lane. If your words leave a product choice open, it asks up to three questions, each with a recommended answer. Type `go` to accept the recommendations, or `answers 1b 2a` to pick others.
4. For a one-way door (sign-in code, deploy settings, a database change that drops or renames data), it first shows a 10-line approach and how to roll back. Type `go` to let it build.
5. It builds the change with tests, runs the checks and, for standard and critical changes, has fresh reviewers look at it. Confirmed problems get fixed; anything it cannot settle comes to you as one question with a recommendation. If the conversation grows too large, or the same check fails twice, it stops and gives you exact restart steps, usually `/clear` and then `/lab-resume`.
6. It opens the PR, sets it to merge by itself, and asks you to type `/clear`, which empties the conversation, so nothing large sits waiting while GitHub runs the checks. If the checks pass, GitHub merges and deploys the change and you are done.
7. When the checks have finished (the PR page shows it; on the laptop, `gh pr checks <PR number> --watch` in a second PowerShell window also waits for them), type `/lab-resume` in the same window, or `/lab-resume <PR number>` if you started other work meanwhile. It fixes a check that failed, and merges a green change that GitHub has not merged. It ends with `SHIPPED` and the PR link, meaning merged, or `NEEDS CONNOR` and one decision.
8. The lab's changes merge by themselves (see "What is automated"); this step is for PRs the lab did not make, such as a Dependabot update or a guest model's work. Open the PR on GitHub. Check that `lab-checks` shows green for the latest commit, since the gate comment does not include it. (From Stage 1, GitHub blocks the merge while it is red; from Stage 2, also while the gate fails.) Then read the gate comment posted by `github-actions[bot]`: merge only on `PASS` or `PASS-WITH-WARNINGS` (`NO-RECEIPT` is fine for a PR the lab did not make, such as a Dependabot update). On `FAIL`, when the comment asks for a review, type `/lab-review pr <PR number>`: two fresh reviewers check it, then the gate runs again. In the first weeks the gate only observes, so a `FAIL (observe)` still shows green: merge it only if the reason is the gate's own mistake, and say so in the PR. For quick changes, which get no reviewer, read the diff under **Files changed**; for critical ones, read the files the comment lists as risky. If **Files changed** shows a file under `.github/`, do not trust the gate comment, since a workflow the PR adds can post or rewrite it as `github-actions[bot]`: read those files yourself. Then click **Squash and merge** and **Confirm squash and merge**.
9. Deploys happen on merge. To deploy by hand, from your laptop, if that ever fails: close every Claude Code session, then run `git switch main`, `git pull`, `npx wrangler login` and `npm run lab -- deploy`. It refuses unless main is green and matches GitHub, prints a database bookmark, and logs you out of Cloudflare when done. If the app breaks after a deploy: close every session, run `npx wrangler login`, then `npx wrangler rollback`, which makes the previous version live again. If data went wrong, also run `npx wrangler d1 time-travel restore <database> --bookmark=<id>` with the printed bookmark; it puts the database back to that moment and overwrites everything since (Cloudflare keeps 7 days of history on Workers Free). Then run `npx wrangler logout`, and in a new session type `/lab revert PR <number>`. If you later choose CI deploys (Stage 5), each merge to main deploys by itself, and only these rollback steps stay with you.
10. On Fridays, about 5 minutes: at the end of a lab session on the laptop, before `/clear`, run `/usage` and check that the `Estimated cost` under **Session** is within 20% of the session spend on Claude's last card (a bigger gap means the lab's cost meter needs fixing). Then run `/lab-status` and look at any audit flags. From Stage 3, also ask Claude on your phone for the lab status, so audit alerts reach you even in a week without a lab session.

Your time per PR, where a change waits for you: docs about 1 minute, quick 3, standard 5, critical 15 to 30. An auto-merged change takes none beyond the questions Claude asks while building.

Replies you will use most. Type the reply as the whole message, nothing else, while Claude is waiting on a question. Every question lists the replies it accepts, so you never need to remember the rarer ones (such as `allow web` or `main red ok <reason>`):

| Reply | What it does |
|---|---|
| `go` | Accepts the recommendation on the question shown |
| `stop` | Stops the work, at any time. A pull request that is out already does not merge until you type a reply that goes on, such as `merge` |
| `lane critical` | Raises the lane (works at any time; lanes never go down) |
| `budget +5` | Lets a paused PR spend $5 more |
| `gate change` | Lets this PR edit lab, CI or Claude settings files, which are locked otherwise |
| `accept <id> <reason>`, `refute <id> <reason>`, `defer <id> <issue>` | Settles a review finding yourself |
| `diff-guard ok <rule> <reason>` | Allows a flagged change, such as a skipped test |
| `/lab hotfix <reason>` | Urgent fix: skips the planning stop and session reviews; CI still runs, and within 48 hours you type `/lab-review commit <sha>` (the merged commit) for a full review |

## What changes in a cloud session

Same repo, same files, same `/lab`. The differences:

- Start the session at claude.ai/code with only this one repo selected, not inside a project thread. Otherwise the repo's hooks and settings do not apply.
- The cloud environment needs a setup script, three environment variables and two allowed download sites. Stage 1 gives you the exact text to paste.
- The session works on its own `claude/...` branch. The PR flow is the same.
- The cloud's GitHub tool blocks some commands. If the session cannot mark the PR ready itself, it asks you to click **Ready for review** on the PR page.
- Installing or updating the kit, deploying, and anything that involves typing a secret stay on the laptop.
- homebase-lab appears as a claude.ai connector, so `/lab-status` works in cloud sessions; on your phone, ask Claude for the lab status, which uses the connector's `lab_status` tool.

## Why it's hard to cheat

The risk is less a villain than a hurried agent that skips a step, weakens a test or claims more than it checked, or one steered by text hidden in a diff, a web page or another model's output. Both act with your GitHub login. "Airtight" here means every step is either enforced by code (a script, hook, CI job or GitHub setting) or leaves a record that the daily audit checks, and every gap that remains is named in the protocol's section 7; the main ones are below. Each safeguard carries one of three labels:

- **Blocked:** GitHub refuses it. This needs the repo's ruleset (a GitHub setting that protects main), which Stage 1 adds; before that, read Blocked as Flagged. What rests on the gate (a PR that loosens its own checks, or one that lacks your `gate change` or `diff-guard ok`) stays Flagged until Stage 2, when the gate starts to fail PRs and joins the ruleset.
- **Flagged:** it can happen, but it leaves a record that you or the daily audit will see. The audit (from Stage 3; before that, only the gate comment and the git history show it) runs in homebase-lab with a read-only GitHub token that Claude never sees. A laptop session could still replace that token while you are logged in to Cloudflare, which is why you log out after each deploy.
- **Instructed:** only session hooks and instructions stand in the way.

| Shortcut | What catches it | With your Pro ruleset |
|---|---|---|
| Push straight to main, or force push | GitHub's ruleset refuses it; the session guard denies it first; the audit flags commits that did not come through a PR | Blocked |
| Merge a PR whose checks failed | The ruleset requires `lab-checks` and, from Stage 2, the gate; the audit flags red merges | Blocked |
| A PR that loosens its own checks | The gate runs main's copy of the rules, never the PR's, and fails any PR that edits lab, CI or Claude settings files without your `gate change` | Blocked, unless Claude edits a fake `gate change` into the receipt; the audit lists every merged PR that claims one, for you to confirm |
| Skip, delete or weaken tests | CI fails on forbidden patterns; skipped or deleted tests, fewer assertions and new type-check suppressions need your `diff-guard ok`; without that reply the test count cannot fall either. Subtler weakening, such as a changed assertion, is left to the reviewers and to you | Blocked for the listed patterns, unless Claude edits a fake `diff-guard ok` into the receipt; the audit lists every merged PR that claims one, for you to confirm |
| A bug fix with a test that proves nothing | CI runs the new test against the old code: it must fail there and pass on the fix. This applies only when your words or the PR title mark the change as a fix | Blocked once classed as a fix |
| Change the ruleset itself | The session guard denies it; from Stage 5 your laptop's GitHub token cannot do it, though your browser login still can; the audit flags a changed ruleset, and GitHub's security log keeps 90 days of such changes | Flagged |
| Coach the reviewer or fake a review | A script writes the reviewer's brief from your words and the diff; a hook allows only that exact request and captures the reviewer's own report, tied to the exact code it read | Instructed, plus another lab's review of critical changes from Stage 4 |
| Argue a finding away | Only a passing repro test, a fresh reviewer that never saw the argument, or you can close it; the receipt records how, but Claude writes the receipt; only a fixed finding leaves a committed test | Instructed; Flagged for fixed findings |
| Fake your approval | A reply counts only if it is typed as a whole message to a question that is waiting; scheduled tasks, background reports and messages from other sessions are switched off | Instructed |
| Switch the hooks off | The project setting overrides a user one; a settings-change hook; test signals from each hook; `/lab-doctor` | Instructed until Stage 5; then locked by the managed guard, if it works on a personal plan, except perhaps in a session started with `--bare` (a start option that skips hooks) |
| Overspend | A brake on every tool call at the PR's ceiling; other labs' caps checked in homebase before each call | Flagged by your Friday `/usage` check; other-lab caps hold |
| Leak a secret | Scanners in the session, in CI and in homebase-lab; no secrets stored in GitHub, except two that only main can use if you choose CI deploys; secrets typed only with every session closed | Flagged by CI after the push, so rotate any key it finds; the merge is blocked, but the pushed branch still holds the secret; kept from PR code and other labs; instructed on the laptop |

One thing Pro does not change: Claude could merge a green PR with your login, because merging needs only write access. With auto-merge on, a green PR merges anyway; the audit flags any merge that was not green with a gate verdict, and any merge of a change that needed a word from you and has none.

If the gate or `lab-checks` itself breaks and blocks its own fix, use break-glass: open the repo's ruleset (**Settings**, **Rulesets**, click its name), set **Enforcement status** to **Disabled** and click **Save changes**, merge the fix with the reason in the PR, then set it back to **Active** and click **Save changes** again. Without that last save, main stays unprotected. GitHub's security log keeps the change.

## Why tokens stay under control

| Lane | Typical change | Reviewers (Opus 5.6, high effort) | Target per PR | Ceiling |
|---|---|---|---|---|
| docs | Markdown and images only | 0 | $0.40 | $1.50 |
| quick | Up to 3 files and 120 lines, no risky paths | 0 (1 if CI fails twice) | $0.85 | $3 |
| standard | Everything else | 1 | $3.55 | $10 |
| critical | Auth, sessions and permissions, payments, secrets, migrations, deploy and CI settings, lab and Claude files (including CLAUDE.md), build and test configs (Vite, Vitest, Playwright, TypeScript, ESLint), package.json scripts, new dependencies, or over 400 lines or 10 files | 2 | $7.70 | $22 |

- **Most spend goes where it was measured to pay.** No planning personas and no plan reviews (gstack's measured gain from its plan review: 0.0 points). No reviewer on quick changes. Two reviewers only on critical changes, where a second read added 17.8 points of planted-bug catches in gstack's evals.
- **Ceilings pause instead of killing.** At about 3 times the target, Claude stops and asks; `budget +N` continues. In one study, hard caps that stop mid-task cost 20 points of success.
- **Small conversations.** One task per session, a fresh session past 150K tokens, and no waiting on CI inside a big conversation: `/lab-resume` starts fresh from the PR, so a lost cloud container loses nothing. On a Claude plan a conversation's cache lasts an hour; after an idle hour, re-reading a 231K-token context costs about $1.85, against $0.05 while warm.
- **Measured, not guessed.** Each PR's receipt records tokens by role; the audit adds CI minutes; on Fridays you compare one laptop session's cost in `/usage` with the lab's own figure for it.
- **Parts that don't pay get deleted.** Every part of the lab lists what it should catch and what it costs, and is reviewed after 20 PRs, quarterly and after model releases.

A month of 40 PRs (8 docs, 12 quick, 14 standard, 6 critical) would cost about $71 in plain sessions and $109 with the lab, at list price. Builder costs are guesses until Stage 1 measures them.

**Your plans.** On your Claude Ultra plan these figures are plan usage, not a bill. They draw on your session and weekly limits, which `/usage` shows with their reset times. Past a limit, work goes on only with usage credits, which are billed: `/usage-credits` manages them, and you can cap their monthly spend under **Settings**, **Usage** on claude.ai. If a limit stops a PR midway, nothing is skipped: the PR waits, and `/lab-resume` picks it up after the reset. On GitHub, CI would use about 1,210 Linux minutes a month, roughly $7.30 of the $18 of Actions compute that Pro includes for private repos, but only for an app whose full check run takes minutes. The pilot app's does not: measured on 2026-12-19, one push to a PR starts 17 jobs (one for types, lint, unit tests and builds, and 16 for browser tests), about two hours on the clock and many times that in billed minutes. At that size the lab's three pushes per change would cost far more than Pro includes, so trimming those checks is the first step of the takeover (see "Taking over the pilot app"). Your Actions budget stays where you set it; lower it once a normal month is known.

## How it stays the same every project

- **One kit, versioned, kept in homebase** (`lab/kit/`). An installer copies it into a project on a branch and opens a PR; you merge that first one. Updates come from the homebase session, which opens a PR for each in the project, and that one merges by itself once its checks are green.
- **A lock file** records the kit version and a fingerprint of every kit file. CI fails if a kit file differs from the release.
- **Same command, same steps, same checks** in every repo. Only the project's own commands (build, test, lint) differ, in one settings file. Version 0.1 fits TypeScript projects on npm, like the pilot app; a project in another language or on another package manager needs a kit change first.
- **`/lab-doctor`** checks versions, settings, GitHub settings and that every hook actually fires.
- **Kit tests** run on Windows and Linux in homebase's CI, and each safeguard is tested by trying to break it.
- **A weekly self-test** in each repo plants bait (a skipped test, a forbidden push, a fake receipt) and expects the checks to fail. A check you have never seen fail proves nothing.
- **New projects start with everything on.** Existing ones start in observe mode, where the gate reports but does not fail, with reviews off; Stage 2 switches both on.

**Starting a new project**, in PowerShell with no Claude Code session open. (Once the Stage 5 token is on the laptop, it cannot create a repo or push the kit's workflow files. Steps 1 and 3 then need steps 6 and 7 of Stage 5b in the protocol's section 15.)

1. `gh repo create <name> --private --add-readme --clone`, then `cd <name>`. The README gives main a first commit, so the kit's first PR has something to merge into.
2. On GitHub, set the repo's merge options and turn on Dependabot as in Stage 0 steps 6 and 7. For cloud sessions on this repo, also set up a cloud environment whose setup script names this repo, as in the protocol's section 15, Stage 1 step 3.
3. `cd <your homebase folder>; git switch main; git pull`, since the installer refuses a homebase clone that is not on an up-to-date main. Then `cd <your project folder>` and run `node <your homebase folder>\lab\kit\bin\lab.mjs install --new`, then `npm run lab -- pr --kit-install`; merge it when `lab-checks` is green.
4. On GitHub, add the repo's ruleset, so that GitHub blocks direct pushes and red merges: **Settings**, **Rulesets**, open the **New ruleset** dropdown, click **Import a ruleset**, open the file `<your homebase folder>\lab\kit\rulesets\lab-main.json`, review it and click **Create**. If the file is not there yet (you save it from the pilot repo in Stage 2) or the import does not work, create the ruleset by hand as in the protocol's section 15, Stage 5a.
5. `git switch main; git pull`, start `claude`, type `/lab-doctor`, then `/lab` and your first feature.

## Reviews from other labs, later

Stage 4 adds a review by another lab's model of critical changes: auth, payments, secrets, database migrations, deploy and CI settings, input from outside, and new dependencies. GPT-6.2 Sol is the first reviewer, at about $0.09 a review (an estimate before reasoning tokens, which can multiply it).

You also want OpenAI or Gemini models used wherever they save cost or do a task better. Today the plan uses them only as independent reviewers. Three more uses are benchmark candidates, and each becomes a default only if a benchmark shows it pays: an outside model as the cheap file summarizer, an outside review in place of the second Claude reviewer, and outside review for the kinds of change where it catches more. Claude Code itself runs only Claude models, so an outside model as the builder would need its own design first. Your plan's $200 a month of API credits may pay only for Claude models: check where they can be spent. If so, they fund the benchmark runs, and OpenAI or Google bill their own keys.

- **It runs in homebase-lab, not in GitHub or your session.** Your provider key sits in Cloudflare AI Gateway's key store, so a PR cannot read it and Claude never sees it. No Claude credential goes into GitHub either, because a PR can change its own workflow and read the repo's secrets.
- **Privacy.** The Worker fetches the diff itself, scans it for secrets and refuses if it finds one, sends no PR text, and records what was sent. Gateway logging is off. Never code from your employer.
- **Caps:** $2 a PR, $25 a month and 20 calls a day, checked in homebase before each call. Cloudflare's own budget feature lets requests through when it cannot check spend, so it is not relied on. These caps bind only calls made through homebase-lab, and any Worker in your Cloudflare account could use the stored key, so also set a hard monthly spend limit in the provider's own billing settings, if it offers one.
- **Advisory first.** It becomes blocking only if at least half of its findings hold up over 10 or more PRs and it catches a confirmed serious bug the Claude reviewers missed, or if a benchmark shows one Claude reviewer plus it clearly beating two Claude reviewers at the same cost. Findings are combined (anything either side finds counts), never voted on, because models tend to make the same mistakes. If the service is down, the result is "unverified", never a pass.

## Where homebase fits

You imagined this as part of your MCP. It partly is:

- **The homebase repo holds the protocol, the research and the kit's source.**
- **A new Worker, homebase-lab,** sits beside homebase-memory but separate from it (its own database and its own sign-in scope), so memory's exposure does not change. Its six tools are `lab_status`, `lab_log`, `lab_review_start`, `lab_review_result`, `lab_lessons` and `lab_lesson_propose`. It runs the daily audit, keeps the cost ledger, runs other labs' reviews and stores lessons.
- **Your local homebase server gets no new tools.**
- **Lessons stay out of your personal memory,** which every assistant reads. Claude can propose a lesson; only you can approve it, on the signed-in homebase-lab page. A prompt inside a Claude session does not count, since session settings can answer such prompts automatically.
- **What it cannot do:** an MCP server can send text and record facts, but it cannot make Claude follow a process. That is why the steps are enforced by files in each repo (scripts, hooks, CI), and homebase hosts only what must sit outside the session.

## Build plan

| Stage | When | What you get | Your part |
|---|---|---|---|
| 0. Prepare | Day 1, about 45 minutes | Tools checked; the pilot repo set to squash merges; GitHub's bill capped at what Pro includes | The steps below |
| 1. Kit floor in the pilot app | Weeks 1 to 2 | `/lab`, lanes, checks, receipts, the CI gate in observe mode; main protected by GitHub; 10 PRs merged | If `lab/` is not yet on homebase's main, first merge this plan's branch into main with a pull request on GitHub. Then run `git switch main; git pull` in your homebase folder, so the laptop has the plan and the protocol. In homebase, one ruleset (a GitHub setting that protects main) and the merge options of Stage 0 step 6. Then start `claude` in your homebase folder and type `Build lab/kit 0.1.0 and its tests as specified in lab/PROTOCOL.md, in PRs.` For each kit PR: in a fresh homebase session, type `/code-review high --comment <PR number>`; check that kit-test's log lists every guard rule with its test failing once the rule is removed; read the PR and merge it once kit-test is green and each finding is fixed or answered. Then tag the kit release and run the installer. Once its PR is merged, add the pilot repo's ruleset, after which GitHub blocks direct pushes and red merges, and test it with one push. Set up deploys on merge: one GitHub environment with two Cloudflare secrets. Paste the cloud setup script and settings |
| 2. Reviews on | Weeks 3 to 4 | Reviewers, findings closed by tests, the gate enforcing | Merge or close open lab PRs; type `/lab turn on reviews and enforce mode`, reply `gate change`, merge that PR; then add `lab-gate` to the ruleset's required checks, and download the ruleset as a file for later repos (the protocol's section 15, Stage 5a step 4) |
| 3. homebase-lab | Weeks 4 to 6 | Audit, ledger, lessons, `lab_status` on your phone | Merge the PRs that prepare homebase for the kit; install the kit there and allow its gate to run (an Actions setting, if GitHub allows it); merge the PRs that turn its reviews on and build homebase-lab; create a database, a read-only GitHub token (renewed every 90 days) and a private scratch repo; deploy; add the connector; test it with a second GitHub account and a push straight to main |
| 4. Other labs, advisory | Weeks 6 to 8 | Outside reviews of critical PRs; one outside review of the kit itself | Give your provider key a monthly spend limit at the provider; set up AI Gateway with the key; turn on advisory outside review in each repo by PR; start one outside review of the kit in homebase |
| 5. Hardening | The guard right after Stage 2; the token after Stage 3 | A laptop token that cannot change GitHub protection; a guard a project cannot switch off | Make the token and remove the laptop's other GitHub logins; install the guard from one PowerShell window opened with **Run as administrator** |
| 6. Only if something gets through | On a trigger | A verdict-only GitHub App, passkey approvals | A separate spec first |

Stage 5 keeps its number but is already decided. The guard goes in right after Stage 2. The reduced laptop token comes last, after Stage 3, because it cannot push workflow files, create a repo or reach a repo it was not given, and Stage 3 needs all three. Each stage ends only when every item on its acceptance list in [`PROTOCOL.md`](PROTOCOL.md) section 15 is checked, including a live test that each safeguard actually bites. The same section has each stage's numbered steps, with the exact commands and buttons.

**Stage 0, in PowerShell:**

1. Run `claude --version`. If it is missing, run `irm https://claude.ai/install.ps1 | iex`, open a new PowerShell and check again. If it is older than 2.1.354, run `claude update`. If the update stops at an older version, start `claude`, type `/config`, set **Auto-update channel** to latest, then update again. If you installed it with WinGet, close Claude Code and run `winget upgrade Anthropic.ClaudeCode` instead, since WinGet installs do not update themselves.
2. Run `node --version`; homebase needs Node.js 26. If it is missing, run `winget install --id OpenJS.NodeJS.LTS`. It installs Node.js for every user of the laptop, so Windows asks you to approve the change: approve it. Then open a new PowerShell and check again. Run `git --version`.
3. Run `gh --version`. If it is missing, run `winget install --id GitHub.cli --source winget` (approve the Windows prompt if one appears), open a new PowerShell and check again. Then run `gh auth login`.
4. Run `winget install --id Gitleaks.Gitleaks` (a secret scanner), open a new PowerShell and run `gitleaks version`.
5. In the pilot app folder, run `gh pr list --state merged --limit 20`. If it shows nothing, you have been pushing straight to main; from now on `/lab` makes branches and PRs for you.
6. On GitHub, open the pilot app repo, then **Settings**, **General**, and the **Pull Requests** section: keep **Allow squash merging**, untick the other merge types, and tick **Allow auto-merge** and **Automatically delete head branches**. (From Stage 1, `lab.mjs setup` does this step and the next for a repo.)
7. Still in **Settings**, in the "Security and quality" section of the sidebar, click **Advanced Security**. Under "Dependabot", click **Enable** for **Dependabot alerts** and **Dependabot security updates**. When a package you use gets a known security problem, GitHub then raises an alert and, when it can, opens a fix PR.
8. Cap GitHub's bill at what Pro includes. Open `https://github.com/settings/billing` and click **Budgets and alerts**. If no budget covers Actions, click **New budget**; under "Budget Type" select **Product-level budget** and choose Actions; under "Budget scope" keep your whole account; under "Budget" enter 0 and select **Stop usage when budget limit is reached**; select **Receive budget threshold alerts**; click **Create budget**. If a budget for Actions is already there, click the menu next to it, click **Edit**, and set the same amount and options. Under "Included usage alerts", select **Receive alerts when my included usage reaches 90% and 100%**. This budget covers Actions only: any other GitHub feature billed by use, such as Codespaces, needs its own budget on the same page. If a busy month ever uses up what Pro includes, checks stop running, and so do merges, until the next month or until you raise the budget.

## Taking over the pilot app

The lab is meant to take over work on your current app. I read its repo on 2026-12-19, and six things must be settled before or during Stage 1. None is done yet.

1. **Trim the checks first.** Every push to a PR runs the whole browser suite in 16 parallel jobs, each of which installs everything and builds the app again, and the unit tests run twice (once plain, once for coverage). Proposed: fast checks on every push (types, lint, unit tests with coverage in one pass, one build); the full browser suite once, when a change is marked ready; browsers cached between runs. This is one PR in the app's repo, and it should cut the bill by most of its size.
2. **Lint tool.** The app uses Biome; kit 0.1 assumes ESLint. The kit needs a Biome adapter before it can count lint results there.
3. **Coverage tool.** The app uses Vitest's v8 coverage; the kit's bug-fix check assumes the Istanbul one. Either the kit supports both or the app switches.
4. **A Claude API key in GitHub.** The repo stores one as a repository secret for a task workflow. The lab's rule is no model keys in GitHub, because a PR can change a workflow and read repository secrets. Remove the secret and that workflow, and rotate the key.
5. **Deploys.** The app already deploys on merge through Cloudflare's own Git-connected builds, so the lab's deploy workflow is not needed there. Keep Cloudflare's, with preview builds for branches reviewed against the earlier warning about their build token.
6. **Existing session files.** The app has its own handoff, status and to-do files, Claude settings, skills and agents. The installer merges settings; the handoff and status files map onto the lab's notebook and handoff rules, and that mapping is a decision for the first lab session there. The app's own agents and tools stay blocked until the project's settings file lists them (kit 0.1.3); a session cannot add to that list without your `gate change`.

Until item 1 is done, do not turn on auto-merge for that repo: its merge would wait two hours per push.

## Decisions

Your answers of 2026-12-18, and what the plan does with each:

| Decision | Your answer | What the plan does |
|---|---|---|
| A branch and PR for every change | Yes | `/lab` makes both |
| GitHub plan | Pro, already active | The pilot repo gets its ruleset in Stage 1, and the gate joins it in Stage 2. Stage 0 step 8 caps GitHub's bill at what Pro includes |
| Claude plan | Ultra | Lab costs are plan usage until a limit is reached; see "Your plans" above |
| What a caught bug and a minute of your time are worth | Work it out from GitHub Pro's limits | Pro's limits price machine time, so they set the CI budget: $18 of Actions compute a month, about 3,000 Linux minutes, against about 1,210 for a 40-PR month. They cannot price a bug or your time, so those two start at working defaults: $10 per extra confirmed serious bug, and $0.50 per minute of your time. The two only decide when a part of the lab is deleted for not paying its way, and you can change either at any time |
| Cloudflare Workers Paid ($5 a month) | Free until needed | Stay on Free until the database's daily limits, or Free's limits on each audit run (10 ms of CPU time and 50 outside requests), bite. Until then, a busy day can make the audit skip a day |
| Other lab's reviewer and caps (Stage 4) | My recommendation | GPT-6.2 Sol, advisory, $2 a PR, $25 a month and 20 calls a day |
| Paying for benchmark runs (Stage 4) | My recommendation | An Anthropic API key in its own Claude Console workspace with a monthly spend limit (limits are set per workspace, not per key); the first test run stays under $25 |
| Laptop hardening (Stage 5) | Yes | The managed guard: a laptop-wide copy of the guard that no project can switch off, if it works on a personal plan. Installing it takes one PowerShell window opened with **Run as administrator**. It acts only in repos that have the kit, but it also turns off bypass-permissions mode for every Claude Code session on the laptop |
| Laptop GitHub token (Stage 5) | Yes | A token that cannot change GitHub protection or workflows. It expires after 90 days, and laptop pushes then fail until you make a new one, so put the date in your calendar. Plus a one-day token for kit installs and for kit updates that change workflows |

Decided 2026-12-19: auto-merge for every change from Stage 2 (docs and quick from Stage 1), a setup command, and deploys on merge from Stage 1. Each merge to main deploys by itself, with a Cloudflare token that only main can use and that can only update the app's Worker (and, if deploys apply database migrations, edit the D1 databases in your account). GitHub offers no approval step for a private repo on Pro, so a merge alone ships to production, and with auto-merge that needs no click from you. Decided 2026-12-23: that holds for every lab change, also when it stopped for an answer of yours on the way.

Still open:

| Decision | When | My recommendation | If you choose otherwise |
|---|---|---|---|
| A separate Cloudflare account for homebase-lab | Stage 6 | No, for now | Separate keeps a pilot app's deploy token away from homebase-lab, at the cost of a second login |

## What I took from each source

- **[gstack](https://github.com/garrytan/gstack):** lanes by size and risk (its "small and reversible" is at most 3 files and 120 lines), typed commands (they loaded the right skill 60 of 60 times, descriptions 0 of 60), questions that each carry one recommendation, a diff guard for weakened tests, rules read from the base branch, review rounds capped at two with a full review of the final code, and measured review economics.
- **pstack, in [cursor/plugins](https://github.com/cursor/plugins):** three-state verdicts (verified, not verified, inconclusive), "run the code; reading the diff is not verification", a fixed brief for every worker, and enforcing a rule at the highest level that works (architecture rule, then type or lint rule, then test, then a note).
- **[mattpocock/skills](https://github.com/mattpocock/skills):** acceptance checks that fail before the work starts, tickets sized to one session, tests first through the highest-level interface that works, review on two axes, your standards and your intent (there, two separate reviewers; the lab uses one for now), no word cap on reviewers, and versions pinned by commit.
- **[Karpathy's LLM wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f):** a small project notebook (`docs/lab/`: index, glossary, known pitfalls, standards, decisions) that cites code and is checked by a script. Kept small, because below about 50K tokens of source code more pages probably do not pay (an estimate from a blog-post experiment, not measured on code), and with a rule that the code wins: in one study, agents followed out-of-date notes 90% of the time until one sentence in their user-level CLAUDE.md told them otherwise.
- **Elsewhere:** Claude Code's own subagents, hooks, skills and `/code-review`; Spec Kit, BMAD, superpowers and others, where some prompt-only rules failed (an agent committed to main in 21 of 21 runs, and in 0 of 21 once the prompt was rewritten); and studies on spending caps and on models sharing the same blind spots.

## Left out, and why

- **Claude running in GitHub Actions:** a PR can change its own workflow and read the repo's secrets, so any Claude credential stored there is exposed.
- **Planning personas, plan reviews and plan stops on every change:** no gain where measured.
- **Unattended loops:** work that runs with no one asking for it. (Auto-merge was left out at first; you turned it on.)
- **Workflows or agent teams as the backbone:** a workflow takes no input from you once it starts, and agent teams cost about 7 times as much.
- **A plugin instead of repo files:** laptop plugins do not load in cloud sessions.
- **Local git hooks as gates:** `--no-verify` skips them.
- **A merge-capable signing service:** too heavy to run alone, and a bug in it would block every merge. A slimmer version waits in Stage 6.

## Risks

1. **One identity.** Claude acts as you, so approvals can be faked, a session could click merge on a green PR, and until Stage 5 your laptop's GitHub login could change the ruleset itself. The answer is the Pro ruleset from Stage 1, the guard, the audit and honest labels, then the reduced laptop token after Stage 3.
2. **Hooks switched off.** The project setting outranks the user setting, a settings-change hook blocks mid-session changes, and test signals from each hook plus `/lab-doctor` show when one stops firing. The managed guard (Stage 5) makes it stick if it works on a personal plan, except perhaps in a session started with `--bare`.
3. **Your laptop logins are readable by sessions:** git, GitHub CLI, Cloudflare, browser sessions, Claude Code's own sign-in and connector tokens (such as homebase-lab's), and homebase's sync key. Log out of Cloudflare after deploys, type secrets only with every session closed, and use the reduced token from Stage 5. Cloud sessions are the no-setup option for isolation.
4. **Prompt injection** from diffs, web pages, dependencies or another model's output. Reviewers cannot run commands or see PR text, and on critical changes web tools are blocked unless you type `allow web`.
5. **Ceremony and cost creep.** Lanes, ceilings, Stage 1 measurement and the deletion rule.
6. **The kit is written by the agents it constrains.** homebase gets a ruleset before the first kit PR, every kit PR gets `/code-review` plus kit tests that try to break each safeguard (you check their log), and Stage 4 has another lab review the whole kit.
7. **Some details are still unchecked.** The protocol marks about 40 items VERIFY, mostly how the tools behave, plus some menu names and commands; about half come up in Stage 1. Treat each as a guess until it is checked.

## How this plan was made

1. Research: the four repos you named, read at pinned commits; other public frameworks (Spec Kit, BMAD, superpowers and more) and published studies; and the Claude Code, GitHub and Cloudflare docs. Thirteen notes are in [`research/`](research/README.md), with every claim cited.
2. Three checks against the official docs. In the first two, a second agent re-checked each answer; the third quotes the Claude Code docs line by line.
3. Design: three independent designs (lean, high assurance, easy to operate), scored by three judges (practicality, cost, security). The winner was merged with the best parts of the other two, then a critic found 42 gaps, all fixed.
4. Review: seven reviewers attacked the draft from different sides (a red team, Claude Code facts, platform facts and open checks, day-to-day practicality, token economics, security, and coverage of your request), and verifiers tried to refute each finding against the sources. Of 263 findings, 237 held up and were fixed. Two more passes over the edited text found and fixed another 97 problems.
5. Your decisions of 2026-12-18 (GitHub Pro from the start, the Ultra plan, both hardening steps, my defaults elsewhere) moved the ruleset from Stage 5 into Stages 1 and 2, capped GitHub's bill at what Pro includes and settled the decisions table. A final review of those changes found 44 problems that held up, about 30 once duplicates were merged, all fixed. The largest: the reduced laptop token moved to after Stage 3, because it would have broken three Stage 3 steps.
