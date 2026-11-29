# shell-failure-rules

> TLDR: The cause rules of `queries/shell_failures.sql` get 3 new causes ("Shell quoting or glob", "Resource limit", "No error text"), one more "No match or difference" rule for a chain that ends in a search, and wider patterns for 5 causes. On a large private install, "Other" falls from 48.4% to 17.9% of the real Claude Code failures and from 39.9% to 23.2% of the Codex failures. The change can move a failure into another cause or group, and it can make the Charts card show a wrong action when `ShellCause` and the SQL disagree. Rollback: revert the branch commits. No stored data changes.
> Routing: mini (signal 9: more than 3 files in 2 parts, `queries/` and `app/`). The column shape stays a string, and the SQL and its only TypeScript copy change in one commit, so signal 2 does not apply. Issue: none. Branch: `feat/shell-failure-rules`.

## Goal / Non-goals

Goal:

- Fewer real shell failures in "Other", with causes that a developer can act on. A few clear causes, not many narrow ones.
- `ShellCause` (`app/src/gallery/search.ts`) equals the SQL literals, and a test enforces it.
- Each new cause has a fix text on the Charts shell failures card.
- Peak memory and time of `shell_failures` grow by 10% or less on the same server.

Non-goals:

- No change to `stack/sql/` (the `idb.shell_commands` view). The rules read the view as it is.
- No new card, chart or control. The Home "Tool errors" card lists command heads, not causes, so it gets no fix text.
- No rule for a form that only one private tool prints, and no rule for a form with fewer than 10 rows on the measured install.

## Evidence

Code today (file:line). No TypeScript language server ran in this session, so the reference searches used `rg`.

- The rules are one `multiIf` between `-- cause rules: start` and `-- cause rules: end` (`queries/shell_failures.sql:17-35`). They read `c.exit_code`, `c.program`, `c.head`, `c.harness` and `low` (the lowercase output, first and last 1,000 characters, `:16`, `:53`).
- The group comes from the cause: `No exit code: blocked or stopped` and `No match or difference` give "Not real errors" (`shell_failures.sql:7`).
- The inner select reads `head, program, failed, exit_code` from `idb.shell_commands` and keeps every command of the range for the window counts (`shell_failures.sql:37-38`). The view also has `programs`, every program of a chain in order (`stack/sql/091-shell.sql:48`).
- `program` is the first head that is not navigation or printing (`idb_shell_primary`, `091-shell.sql:36-38`). `test` is the program only when every head is navigation or printing, and `[` never gets into `heads` (`:31`). So in `cat notes.txt | grep todo` the program is `cat`.
- `ShellCause` lists the causes in rule order (`app/src/gallery/search.ts:61-81`). Its users: `shellFailuresData.ts:41-57` (`ACTIONS`, the fix text per cause), `ShellFailuresCard.tsx:50` (`Other`), `home-model.ts:201-202` (`NoMatch`, `NoExitCode`). `causeAction` falls back to "No rule matched these failures" for a cause with no entry (`shellFailuresData.ts:61-62`). No test compares `ShellCause` with the SQL literals.
- The Charts card shows `causeAction(cause)` for the selected cause and for "Changes to try" (`ShellFailuresCard.tsx:196`, `shellFailuresData.ts:137`). The Home card shows heads only (`home-model.ts:194-217`, `HomePage.tsx:332-348`).
- The rule test builds one literal row with `harness`, `head`, `program`, `exit_code` and `low`, and runs the rule block on the reader (`app/server/shell-failure-causes.test.ts:140-143`).
- Results stay fresh for 60 s in the app client (`app/src/data/client.ts:132`). No cause is stored.

zsh behavior, checked with zsh 5.9 on invented commands:

- `echo ====` in `zsh -c` and in `eval` prints `(eval):1: === not found` (or `zsh:1: ...`). zsh stops the whole command list, and the exit code is 1, also when later commands follow.
- `ls *.none` prints `no matches found: *.none`. zsh skips that one command with status 1, then runs the next command. So the glob form is evidence, not proof, like each other rule.

Measured on a large private install (the owner gave a read-only OK on 2026-11-28). Read-only client, all time. The measured draft has the same rule block and inner select as the committed query, byte for byte. The raw output stays outside the repository. Counts of real failures (groups "Claude errors" and "Codex"):

| Agent       | Real failures before | "Other" before | Real failures after | "Other" after |
| ----------- | -------------------- | -------------- | ------------------- | ------------- |
| Claude Code | 5,438                | 2,631 (48.4%)  | 5,700               | 1,020 (17.9%) |
| Codex       | 2,258                | 901 (39.9%)    | 2,227               | 516 (23.2%)   |

- The before and after columns come from two runs about 25 minutes apart, while the install took in new rows. "No exit code: blocked or stopped" has 5,739 rows in both runs. The change of the real failures differs by 2 rows from the sum of the moves into and out of "Not real errors".
- Each row with the zsh `=` form has exit code 1. The new shell rule takes 1,798 rows: 1,331 from "Other", 353 from "No match or difference" (the program was a search, but zsh stopped the command) and 114 from 11 other causes.
- `fork failed: resource temporarily unavailable` explains 53 of the 54 "Resource limit" rows.
- A chain whose last program is a search or a check, with exit code 1, explains 124 rows in "Other". As the third rule, it also moved 18 rows with real error text (for example a traceback piped into `grep`), so it goes after the text rules.
- 311 rows have no text other than an "Exit code N" line. 18 of 266 with exit code 1 hide the error stream with `2>/dev/null`.
- Smaller generic forms with 10 or more rows: `Read-only file system` (Codex sandbox), `Is a directory`, `could not compile` (Rust), a last line `Node.js vN` or `Bun vN` after an uncaught error, `unknown flag` and `accepts at most N arg(s)` (Go command line tools). The Reach column of `## Behavior changes` gives each count.
- Left out: a summary form that only the owner's own check scripts print, a test summary `N fail` (8 rows), an oxlint summary (6 rows) and `bad pattern` (0 rows).
- Cost, draft rules, 3 runs each in turns, at load 16. Median peak memory: 1,392 MiB before, 1,319 MiB after (all time), 1,359 MiB before, 1,260 MiB after (30 days). Median CPU time: 83.9 s before, 83.1 s after (all time), 48.7 s before, 50.0 s after (30 days). Both read 7.5 million rows.

## Plan

- [x] 1. **Guards before the change.** In `app/server/shell-failure-causes.test.ts`: pass the last program of a chain to the rule block as `last_program` (a `last` field, default the program of `head`). Add a test that `ShellCause` holds each literal of the rule block, in rule order. Add the order case "a traceback piped into a search" (`python3`, last `grep`, exit 1, traceback text) with today's output, `Script error`. Acceptance: all cases pass on today's rules. Check: the narrow test line of `## Validation`, at least 20 tests ran.
- [x] 2. **New rules.** First add one invented case per new or changed rule with its new cause, and run the test: each new case fails. Then change the rule block, the inner select (`if(failed = 1, programs[-1], '') AS last_program`) and the `Detail:` line of `queries/shell_failures.sql`, add the 3 causes to `ShellCause` in rule order, and add their fix texts to `ACTIONS`. Change the Permission denied fix text to name the sandbox rules. Update the `ShellCause.NoMatch` TSDoc (it also covers a chain end) and the `@packageDocumentation` of the rule test. The rule changes, in rule order:
  - New, after "No exit code": `c.exit_code = 1 AND match(low, '(?m)^(?:\\(eval\\)|zsh):[0-9]+: (?:=\\S* not found|no matches found: )')` gives "Shell quoting or glob".
  - "Type or build error" adds `could not compile`.
  - New, after "Git refused": `fork failed|resource temporarily unavailable|too many open files|no space left on device|cannot allocate memory` gives "Resource limit".
  - "Permission denied" adds `read-only file system`. "Path missing" adds `is a directory`.
  - "Script error" adds `(?m)^(?:node\\.js|bun) v[0-9]+`.
  - "Syntax or usage" adds `unknown (?:shorthand )?flag|accepts (?:at most )?[0-9]+ arg|requires at least [0-9]+ arg`.
  - New, after "Syntax or usage": `c.exit_code = 1 AND c.last_program IN ('grep', 'rg', 'egrep', 'fgrep', 'ag', 'ack', 'diff', 'cmp', 'test')` gives "No match or difference".
  - New, before "Other": `^\\s*(?:exit code -?[0-9]+\\s*)?$` gives "No error text".

  Acceptance: every case passes, `ShellCause` matches the SQL. Check: the narrow test line with `-t "buildShellFailures|cause rules"` (at least 33 tests ran), and `pnpm -C app typecheck`.

- [x] 3. **Docs and measurement.** Update `app/src/gallery/shell-failures.md` (groups, the columns that the rules read, "No error text"). Run the committed query on the measured install (counts and cost, before and after, with the before and after counts from one query, so both read the same rows) and on the demo install (cause counts before and after, exit 0). Check the Charts card on the demo in a browser. Update the Evidence counts. Acceptance: cost within 10%, the demo card renders, the demo counts change only as `## Behavior changes` lists. Check: the full Validation block.
  - Result: the cost and the counts come from the runs before the refill of the measured install (see `## Evidence`). A new run on one snapshot was not possible, because the install was still in the refill.
  - Result on the demo install: the committed query exits 0, and its cause counts are the same before and after (29 real failures, 2 in "Other"). The rebuilt demo app serves the new query. Its Charts card shows the same 29 failures, the 5 fixes of "Changes to try" and no console error.
  - Result of the manual check of rows 11 and 12: the demo history holds none of the new causes, so the card cannot show their fix texts. I read the 4 texts in `ACTIONS`. The type check confirms that each key is a `ShellCause` value.

## Behavior changes

| #   | Behavior and input                                                                                                                      | Today (file:line) → after                                                                                                        | Consumers                                                                                           | Data in flight                                     | Reach                                                  | Proof                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| 1   | Cause of a failure with exit code 1 and a zsh line `(eval):N: =... not found` or `no matches found:`                                    | "Other", "No match or difference" or a later cause (`shell_failures.sql:21-34`) → "Shell quoting or glob"                        | Charts card bars, cause select, "Changes to try"; Home head rows and "Left out" counts; Ask summary | None: causes are computed at read time. Cache 60 s | 1,798 rows on the measured install, 1,331 from "Other" | Step 2: equals case and glob case                                                                                          |
| 2   | Group of a search or check failure with a zsh line of row 1                                                                             | "Not real errors" (`:7`, `:21`) → "Claude errors" or "Codex"                                                                     | Same as row 1; Charts takeaway share of not real errors                                             | Same as row 1                                      | 353 rows                                               | Step 2: glob case in `rg` (today "No match or difference")                                                                 |
| 3   | Cause of a failure that names a process, file, disk or memory limit                                                                     | "Other" (`:34`) → "Resource limit"                                                                                               | Same as row 1                                                                                       | Same as row 1                                      | 54 rows                                                | Step 2: fork case                                                                                                          |
| 4   | Cause of a failure with exit code 1 whose last program is grep, rg, egrep, fgrep, ag, ack, diff, cmp or test, when no text rule matches | "Other" (`:34`) → "No match or difference", group "Not real errors"                                                              | Same as row 2                                                                                       | Same as row 1                                      | 124 rows                                               | Step 2: chain case. Step 1: traceback order case                                                                           |
| 5   | Cause of a failure whose output has no text other than "Exit code N"                                                                    | "Other" (`:34`) → "No error text"                                                                                                | Same as row 1                                                                                       | Same as row 1                                      | 311 rows                                               | Step 2: Claude case and Codex case                                                                                         |
| 6   | Cause of `read-only file system`                                                                                                        | "Other" (`:27`) → "Permission denied"                                                                                            | Same as row 1                                                                                       | Same as row 1                                      | 44 rows                                                | Step 2: sandbox case                                                                                                       |
| 7   | Cause of `is a directory`                                                                                                               | "Other" (`:28`) → "Path missing"                                                                                                 | Same as row 1                                                                                       | Same as row 1                                      | 50 rows                                                | Step 2: directory case                                                                                                     |
| 8   | Cause of `could not compile`                                                                                                            | "Other" (`:24`) → "Type or build error"                                                                                          | Same as row 1                                                                                       | Same as row 1                                      | 20 rows                                                | Step 2: Rust case                                                                                                          |
| 9   | Cause of a line `Node.js vN` or `Bun vN`                                                                                                | "Other" (`:30`) → "Script error"                                                                                                 | Same as row 1                                                                                       | Same as row 1                                      | 56 rows                                                | Step 2: Node.js case and Bun case                                                                                          |
| 10  | Cause of `unknown flag`, `unknown shorthand flag`, `accepts N arg`, `accepts at most N arg`, `requires at least N arg`                  | "Other" (`:33`) → "Syntax or usage"                                                                                              | Same as row 1                                                                                       | Same as row 1                                      | 18 rows                                                | Step 2: flag case and argument case                                                                                        |
| 11  | Fix text of "Shell quoting or glob", "Resource limit", "No error text"                                                                  | The fallback "No rule matched these failures" (`shellFailuresData.ts:61-62`) → a fix text per cause                              | Charts card note and "Changes to try"                                                               | None                                               | Each install with such failures                        | No test: copy text. Manual check: the demo holds none of these causes, so I read the texts in `ACTIONS`. Type check exit 0 |
| 12  | Fix text of "Permission denied"                                                                                                         | "Check the file mode and the user. ..." (`shellFailuresData.ts:52`) → "Check the file mode, the user and the sandbox rules. ..." | Same as row 11                                                                                      | None                                               | Each install with such failures                        | No test: copy text. Manual check: the demo holds none of these causes, so I read the texts in `ACTIONS`. Type check exit 0 |

- A URL with an old `fail_cause` value stays valid. All old cause names stay.
- Rows 1 to 10 come from the measured install. A row can move from a cause other than the one in "Today", because each failure takes the first rule that matches.

## DO NOT CHANGE

- `stack/sql/091-shell.sql`: the view is shared by other queries. A change there is a schema change.
- The existing cause names and the group names: `fail_cause` and `fail_group` URLs, `FailureGroup`, and `home-model.ts:201-202` read them.
- The output columns of `shell_failures` (`grp, cause, head, failures, runs, total_runs, examples`): `buildShellFailures` and `shellErrorRows` check them.
- The `-- cause rules: start` and `-- cause rules: end` markers: the rule test cuts the block at them.
- The existing test cases keep their expected causes.

## Validation

Commands verified in this session (`CONTRIBUTING.md` check table, `app/package.json`, root `package.json`):

```bash
python3 -m unittest discover -s tests
pnpm -C app typecheck
env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE="$PWD/.env.demo" pnpm -C app test   # under the shared lock
env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE="$PWD/.env.demo" pnpm -C app test -t "cause rules"   # narrow. Confirm that tests ran
pnpm -C app build                   # under the shared lock
node --test explorer/               # under the shared lock. 2 passkey browser tests can fail on this computer
pnpm exec vp fmt --check <each changed file>
```

## Evals

No. The change sorts query rows with text rules. No AI prompt or model output changes.

## Rollback

Revert the branch commits. The query computes causes at read time, so no stored data needs a fix.

## Decision Log

- 2026-11-28 — Routing: mini, signal 9. Signal 2 does not apply: the cause column stays a string, and the SQL and `ShellCause` change in one commit.
- 2026-11-28 — The owner gave a read-only OK to read the failed shell outputs of a large private install. This replaces the "invented data only" default of Phase 1 step 4 for the measurement. Only counts go into the repository. Each rule has an invented test case.
- 2026-11-28 — No open questions.
- 2026-11-28 — Dropped: a summary form of private check scripts (not generic), `N fail`, the oxlint summary and `bad pattern` (fewer than 10 rows). Dropped `out of memory` (too wide) and the codes `ENOSPC` and `EMFILE` (their messages already hold the matched phrase).
- 2026-11-28 — The chain-end search rule goes after the text rules, so a real error text in a chain wins.
- 2026-11-28 — The Home card lists heads, not causes, so it gets no fix text.
- 2026-11-28 — Advisor round 1: APPROVE, 10 minor findings. Fixed in this file: 2 wrong view citations, the Step 2 test filter, the demo settings on the narrow test line, the rule patterns in Step 2, a Bun case, 2 comments to update, and one snapshot for the final counts.
- 2026-11-28 — Kept (Advisor finding 8): the glob form comes before the text rules. zsh skips the command, so a later failure in the chain can take this cause. The query says that a match is evidence, not proof.
- 2026-11-28 — Kept (Advisor finding 10): "No error text" can show in "Changes to try". Its fix text is an action: run each step of the chain alone.
- 2026-11-28 — Step 1 review: PASS, 3 minor findings. The doc now says that each rule must stay on one line with its cause name at the end, because the guard test reads the line ends.
- 2026-11-28 — Step 2 review: PASS, 5 minor findings. Fixed: the `ShellQuoting` TSDoc (the rule matches a word that starts with `==`), the glob part of its fix text (quotes do not help a shell glob that matches no file), and the wording of Behavior row 9.
- 2026-11-28 — Kept (Step 2 review): the Charts card footer and the `queries/README.md` row say "the program". That stays correct with the last program of the chain, so they do not change.
- 2026-11-28 — Step 2 red run: 14 failed (13 new cases and the guard), each with today's cause. Green run: 37 passed. The demo cause counts did not change: the invented demo history has none of the new forms.
- 2026-11-28 — Another process emptied and refilled `idb.parts` on the measured install during Step 3. The counts and the cost in `## Evidence` come from runs before that refill.
- 2026-11-28 — Step 3 review: PASS, 4 minor findings. Fixed: the "No error text" sentence and the rule inputs in `shell-failures.md`, and the check results of rows 11 and 12. Kept: the one-snapshot run of Step 3 was not possible, because the measured install was still in its refill.
