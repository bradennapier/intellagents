# Shell command failures

The shell failures card on the Charts page shows why shell commands in agent sessions fail. It reads the saved query `queries/shell_failures.sql` with the global filters. The changes to try are suggestions.

## What the card shows

- **Causes.** Ordered rules sort each failed command into one cause, for example "Path missing", "Test failure", "Timeout" or "Lint or format". A match is evidence for a cause, not proof. A failure that matches no other rule and printed no error text goes to "No error text". The other failures that match no rule go to "Other". Read their example lines.
- **Groups.** "Claude errors" and "Codex" hold the real failures of each agent. "Not real errors" holds Claude Code calls with no exit code (a permission rule, a hook, the user or a guard stopped them) and searches or checks with no match (grep, rg, diff, cmp or test with exit code 1, also as the last program of a chain).
- **Commands.** For each cause, the card lists the command heads (program and subcommand, for example `git push` or `pnpm test`) with their failures, all their runs in the filters and up to 3 example error lines.
- **Changes to try.** The 5 causes with the most real failures, each with one fixed action.

## How the query counts

- A command fails when its result is an error or its exit code is not 0 (`idb.shell_commands`, `stack/sql/091-shell.sql`). A chain of commands counts under its main program.
- The rules read the agent, the exit code, the program, the last program of the chain, the command head and the first and last 1,000 characters of the failed output. A Codex call with several commands gives each command its own output.
- The query reads only failed results, never the text of all results. On a database with 1.8 million parts rows it peaks at about 0.5 GiB.
- `app/server/shell-failure-causes.test.ts` runs the rule block on one invented row or more per rule.

## Change the rules

1. Edit the rule block between `-- cause rules: start` and `-- cause rules: end` in `queries/shell_failures.sql`. Keep each rule on one line, with its cause name at the end of the line. The rule test reads the cause names from the line ends.
2. Keep each cause name in `ShellCause` (`app/src/gallery/search.ts`), in rule order, and its action in `shellFailuresData.ts`. A test checks that `ShellCause` equals the cause names of the rules.
3. Add a case to the rule test. It must fail before the rule change.
