# Shell command failures

The shell failures card shows why shell commands in agent sessions fail. It groups the failed command rows by their result text. It does not change hooks or agent rules. The fixes on the card are suggestions.

## What the card shows

- **Causes.** Ordered text rules sort each failed row into one cause, for example "Path missing", "Test failure", "Timeout", "Lint or format" or "Worktree isolation". A match is evidence for a cause, not proof. One shell call can run several programs. Rows that match no rule go to "Other" and need a manual review.
- **Commands.** For each cause, the card lists the command heads (`git`, `rg`, `pnpm` and others) with their failed runs, all runs, failure rate and some example lines.
- **Isolation blocks.** A guard can block a command that leaves the worktree of the session. The card counts these blocks by session type, path type, likely operation, project and session.
- **Fixes to try.** Each fix names a cause, an action and an estimate of the rows it can prevent. An estimate is a scenario, not a measured result.

## Exit attribution for Codex

The database parser reads the quoted commands of a Codex call before its template-string commands, and it gives the result exits to the commands by position. Mixed quote styles can change the command order. Concurrent calls can send their results in completion order. The export marks these rows as "Uncertain exit attribution". It does not give them a cause.

## Data

- Sources: the ClickHouse tables `idb.shell_commands`, `idb.parts FINAL` and `idb.sessions`.
- Parser: `stack/sql/091-shell.sql`.
- File: `app/src/gallery/data/shell_failures.json`. The folder is in `app/.gitignore`, because an export holds prompt text and session titles.
- Loader: `shellFailuresData.ts` checks each field before the card uses it. It also checks that the cause counts add up to the failed total.
- When the file is missing, the gallery shows "No chart data yet".

An export script is not in this repository. A new export must write the same JSON shape. It must use a fixed time window, check that each command has a result, and replace the file only after these checks pass.
