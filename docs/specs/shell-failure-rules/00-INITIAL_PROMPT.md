# Initial prompt (verbatim)

Repository: `bradennapier/intellagents`. The request came from the parent agent thread on 2026-11-28. Private parts are replaced with `[removed: private]`.

## 2026-11-28 — task from the parent thread, verbatim

> Goal: improve the shell failure cause rules of intellagents, so fewer real failures land in "Other", on branch `feat/shell-failure-rules`. Finish with a committed branch that is ready for a PR. The parent thread (the one that started you) pushes, opens the PR and merges it.
>
> Repository: bradennapier/intellagents (public). First check your checkout: `git remote get-url origin` must be https://github.com/bradennapier/intellagents.git and `git merge-base --is-ancestor 476d5a0 HEAD` must exit 0. If not, stop and report.
>
> Today:
>
> - `queries/shell_failures.sql` sorts each failed shell command into one cause with ordered text rules ("Path missing", "Test failure", "Timeout", "Lint or format", and others). `ShellCause` in `app/src/gallery/search.ts` must equal the SQL literals. `app/server/shell-failure-causes.test.ts` runs the rules on the reader with one invented row per rule.
> - On the owner's large history, "Other" holds more than half of the real Claude Code failures.
>
> Owner OK (given on 2026-11-28): you may read the owner's real failed shell outputs, read-only, to find better rules. Source: the owner's private hub on this computer, which holds the history of all the owner's computers and runs the current shell view. Read it as `[removed: private]` with the SQL on standard input. Use `idb.shell_commands` (failed rows have `failed = 1`) and the tool result text of each failed call in `idb.parts`. Query in small samples with LIMIT. Never write to that server.
>
> Hard rule for the real data: never copy real output text, commands, paths, project names, ticket ids or session text into the repo, the spec, a commit message, a test or your report. Commit only generic rules (patterns of error forms that any project can produce) and invented test rows. Report the effect as counts only: the share of "Other" before and after, per agent (Claude Code, Codex), and the count per cause.
>
> What to build:
>
> 1. Find the most common error forms in "Other", read-only. Group them into causes that a developer can act on. Prefer a few clear causes over many narrow ones.
> 2. Add or change rules in `queries/shell_failures.sql`, keep `ShellCause` equal, and give each new cause a fix text on the Home tool errors card and on the Charts shell failures card if those cards list causes.
> 3. Add one invented test row per new or changed rule in `app/server/shell-failure-causes.test.ts`. Each test must fail before your rule change.
> 4. Measure the peak memory and time of `shell_failures` before and after, on the same server (the change must not add more than 10 percent).
>
> Process:
>
> - Use the /superspec-mini skill (in this repo at .agents/skills). Its routing table picks the tier. This repo commits its specs in `docs/specs/<spec-name>/`: write the spec in `docs/specs/shell-failure-rules/` and commit it. The spec is public: counts only, no real text, no local paths. Run its advisor gate with fresh subagents, and its reviewer gate per step. You may start subagents for those gates only. Give every subagent the hard rule for the real data.
> - Owner rule: every change also lands in the owner's private copy of the app. Add a "Port notes" section to your final report.
>
> Rules (each one is load-bearing):
>
> 1. [removed: private]
> 2. Do not push, open a PR, comment on GitHub or change GitHub settings, also not with the T3 pull_request tools. Commit on your branch only.
> 3. The owner's real open-source install runs on this computer as compose project `intellagents` (port 7317). Never run `./intellagents up`, `update`, `uninstall`, `sql`, `migrate` or `rebuild` in your checkout. For a test install, first write `.env.demo`: `umask 077; printf 'COMPOSE_PROJECT_NAME=intellagents-shellrules\nIDB_PORT=7720\nIDB_DB_PORT=18720\nIDB_OTLP_PORT=14720\n' > .env.demo`. Then run `./intellagents demo --no-open`. Docker is short of network address pools: if `demo` fails to create a network, report it instead of changing Docker settings.
> 4. Run each heavy step under the shared lock: `flock [removed: private] <command>`: `./intellagents demo`, `pnpm -C app build`, the full app test suite, and the explorer test suite. This computer is under heavy load: a test that times out can be load, so run it again alone before you change code.
> 5. When you finish, run `./intellagents demo --remove` and close every browser page you opened.
> 6. Scratch files go in [removed: private], never /tmp. Set TMPDIR there for tests. Delete any scratch file that holds real output text before you report.
> 7. Checks before you report: `python3 -m unittest discover -s tests`; `pnpm -C app typecheck`; `env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE=$PWD/.env.demo flock ... pnpm -C app test`; the build and the explorer tests (2 passkey browser tests can fail on this computer). `pnpm exec vp fmt --check` on each changed file.
>
> When you finish, send your final report to the parent thread with the t3_thread_send tool: threadId [removed: private], mode queue. Send nothing else to the parent.
>
> Final report: the new and changed causes, the share of "Other" before and after (counts only), the query cost before and after, the checks with their numbers, port notes. The last line must be exactly: BRANCH feat/shell-failure-rules | WORKTREE <absolute path> | HEAD <full sha> | CHECKS <short state>
