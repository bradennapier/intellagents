# Initial prompt (verbatim)

Repository: `bradennapier/intellagents`.

## 2026-11-28 — owner message, verbatim

> also i think homepage should definitely show graphs for what tools cause errors - especially specifically inside of them like i want to know not just bash tool is erroring but it should show me bash tool errors then add a "split by bash cmd" or w/e so i know what is erroring so much exactly

## Standing context

- Owner order on 2026-11-28: update all dependencies, go public as a preview, then build the hook inventory as a PR. This request came during the dependency update. Its place in that order is not set yet.
- Related data: `idb.shell_commands` (`stack/sql/091-shell.sql`) already splits shell calls by program. `queries/tools.sql` and `queries/shell_programs.sql` are existing tool and program queries.
- Port rule (owner, 2026-11-28): every feature lands in both intellagents and the owner's private copy of the app. The parent ports each merged change.

## 2026-11-28 — addendum: task from the parent thread (summary, not verbatim)

- Branch `feat/charts-and-tool-errors`. Two changes. Commit only. The parent thread pushes and opens the PRs.
- Change A: the Charts page reads live saved-query results through the reader API with the global filters, as the other pages do. The 9 charts: idle_gap, trees, context_growth, heatmap, tool_mix, model_mix, flow, subagent_tree, shell_failures. Keep the chart components. Remove the export-file path. Show Charts in the menus again (commit a41324a hid it).
- Change B: Home shows which tools cause errors, and for the Bash tool a split by command (program and subcommand, such as `git push` or `pnpm test`).
- Also fix the Lighthouse failure `label-content-name-mismatch` on the Home project rank rows (`a.home-rank-row`).
- Each new query must stay under 1 GiB peak memory on a database with 1.8 million parts rows. Never join the full text of all tool results.
- Rules: invented data only in tests, fixtures, docs and screenshots. Heavy steps under the shared lock. Test installs only through `.env.demo` (`intellagents-charts`).
