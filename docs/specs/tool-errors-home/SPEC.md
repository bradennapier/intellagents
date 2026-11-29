# tool-errors-home

> TLDR — Two changes on one branch and one PR. (A) The Charts page stops reading build-time export files. It reads 9 hidden saved queries through `/api/query` with the global filters, so every install shows it, and Charts returns to the menus. (B) Home gets a "Tool errors" card: tool errors by tool, with a "Split" control that shows the real shell failures by command (program and subcommand). The Home project rank rows get an accessible name that contains their visible text. No schema change and no server change. Rollback: revert the branch commits.
> Routing: mini (signal 6: deletes the shared export-file path; signal 9: more than 3 files in 2 packages, `app/` and `queries/`). One branch, one PR, so signal 4 does not apply. Ticket: none. Branch: `feat/charts-and-tool-errors`.

## Goal / Non-goals

Goal:

- Each of the 9 Charts datasets (idle_gap, trees, context_growth, heatmap, tool_mix, model_mix, flow, subagent_tree, shell_failures) comes from a live saved query that declares every filter param, as the other pages do.
- Charts shows in the rail and the phone "More" sheet in every build. The phone top bar shows the filters on Charts.
- Home shows which tools cause errors, and on request the real shell failures split by `head` (program and subcommand, for example `git push`).
- `a.home-rank-row` passes Lighthouse `label-content-name-mismatch`.
- Each new query peaks under 1 GiB on a large install (about 1.8 million `idb.parts` rows) for 30 days, 90 days and all time.

Non-goals (owner direction 2026-11-29: do not over-engineer):

- No schema change (`stack/sql/` stays). No change to `explorer/lib/` (reader API).
- No new chart forms. The chart components keep their marks, scales, palettes and interactions. Their data input and their scope texts change.
- The export-only analysis of the shell failures card does not come back: worktree-block retry pairs, path classes, exit attribution, the coarse baseline and measured fix estimates.
- The Home query gate keeps its rules. Its known gaps of today (every slot starts at once after a filter change or on a revisit with stale cache) go to the report as a follow-up.

## Evidence

Today (file:line):

- The page reads export files only: `gallery/export-files.ts:6-19`, `gallery/data.ts:138` `loadGalleryData`, `gallery/shellFailuresData.ts` `loadShellFailures`, route loader `router.tsx:138`. With no files the page shows "No chart data yet" (`GalleryPage.tsx:118`). The export script is not in this repo (`shell-failures.md:24`).
- Menus hide Charts with no export files: `shell/nav.ts:16` imports `hasExportFiles`, `nav.ts:63` `RAIL_ITEMS`, used by `NavList.tsx:53` and `MORE_ITEMS` (`nav.ts:66`), test `tabs.test.ts:33`.
- Charts ignores the global filters on the phone: `nav.ts:101-116`. The page has its own Origin control (`GalleryPage.tsx:151`, `ORIGIN_OPTIONS` from `charts/sessions.ts:5`, its only user). The filter bar has an Origin control too (`shell/FilterBar.tsx:98`).
- Other pages read saved queries with `useSavedQuery` (`data/client.ts:272`). The query key holds the projected params (`client.ts:230`), so cards with the same query and params share one result while it is fresh (60 s, `client.ts:132`).
- Home gates its runs with `QueryQueue` (`views/home/query-queue.ts:35`): at most `HOME_QUERY_LIMIT = 5` (`:28`), in `HomeSlot` order (`:8`, `:22`). A slot that never reports counts as waiting (`:58`). No test covers the queue.
- Memory: the reader profile sets no `max_memory_usage` (`stack/clickhouse/users.d/idb.xml:10-18`). The ceiling is the server total, 25% of RAM (`config.d/idb.xml:5`). A known small install has about 1.12 GiB (`explorer/lib/media.mjs:22`).
- Home "Top tools" reads `tools` with `{ group: 'tool' }` (`HomePage.tsx:218`). Its "Chart shows" select offers errors, but the default is calls (`HomePage.tsx:82`). The Home "Show" control offers "Tool errors" by model, agent and project (`usage-model.ts:77`), not by tool. Tool errors exist for Claude Code only (`queries/README.md` "Known limits").
- `idb.shell_commands` (`stack/sql/091-shell.sql:40`) gives `head`, `program`, `failed`, `exit_code` and `cmd_index` per command. `failed` includes grep, rg and diff exit 1 and refused or blocked Claude calls (`:51-53`). A Claude failure whose result does not start with "Exit code N" has a null `exit_code`. A chain of commands counts under its main program (`:36-37`). The view joins every tool result before the date filter but keeps small values only, never output text (`:72-81`), so its cost follows the whole history.
- Rank row: the three visible spans have no whitespace between them (`UsageCards.tsx:645-650`), so axe-core reads "storefront1.2M45%". The `aria-label` (`:667`) also puts the unit between value and share. Round-1 advisors reproduced the failure with axe-core 4.14: a label that starts with the visible text passes only with a space between the spans.
- `/api/query` returns 64-bit integers as JSON numbers (`explorer/lib/clickhouse.mjs:33`) and cuts a result at 10,000 rows (`explorer/lib/app.mjs:12`).
- `ToolMixCard.tsx:92` calls `formatWeek(fullWeeks[0] ?? '')`, which throws `RangeError` on a one-week range. `ChartCard` has no error boundary, so the route error view replaces the page.
- `charts/sessions.ts:31-35`: the project ranking runs over both origins today.

Measured on a large install (about 1.8 million parts rows) with the final query text: read-only client, peak `memory_usage` from `system.query_log`. `shell_failures` ran with the current view body (`091-shell.sql:40-90`) inlined, because that install runs an older view. The raw output stays outside the repository, because it comes from a private install.

| Query                  | 30 days, interactive | All time, all origins | All time, interactive |
| ---------------------- | -------------------- | --------------------- | --------------------- |
| `chart_idle_gap`       | 255 MiB              | 150 MiB               | 255 MiB               |
| `chart_heatmap`        | 152 MiB              | 142 MiB               | 153 MiB               |
| `chart_model_mix`      | 249 MiB              | 150 MiB               | 255 MiB               |
| `chart_tool_mix`       | 153 MiB              | 188 MiB               | 221 MiB               |
| `chart_flow`           | 143 MiB              | 134 MiB               | 161 MiB               |
| `chart_trees`          | 160 MiB              | 160 MiB               | 160 MiB               |
| `chart_context_growth` | 165 MiB              | 157 MiB               | 173 MiB               |
| `chart_subagent_tree`  | 468 MiB              | 472 MiB               | 492 MiB               |
| `shell_failures`       | 516 MiB, 3 s         | 506 MiB, 5.7 s        | 521 MiB, 5.9 s        |

- Every draft runs with exit 0 on the demo database with the `idb doctor` placeholders plus ` LIMIT 1`, and with real filters. No draft returns a Nullable column.
- Charts gate with a limit of 3: the 3 largest chart queries are 521 + 492 + 255 = 1,268 MiB on the large install, worst case. Home adds `shell_failures` only on the "Shell commands" choice.
- On the large install, "Other" holds more than half of the real Claude Code failures. The card shows "Other" with its commands and example lines.

## Plan

- [x] 1. **Saved queries.** Add `queries/chart_{idle_gap,heatmap,model_mix,tool_mix,flow,trees,context_growth,subagent_tree}.sql` and `queries/shell_failures.sql` (all `@hidden`, with `@title`, `@description`, a `Detail:` line and every filter param) from the drafts. Add their rows to the `queries/README.md` table. Add `app/server/shell-failure-causes.test.ts`: it runs the rules between `-- cause rules: start` and `-- cause rules: end` on the real reader with invented literal inputs, one case per rule (including TS2339 as "Type or build error" and a refused Claude call with no exit code as "No exit code: blocked or stopped").
      Check: the test passes on the demo database. Each file runs on the demo database with the doctor placeholders and with filters.
- [x] 2. **Home "Tool errors" card and the rank-row name.** In `HomePage.tsx`, a `ToolErrorsCard` after "Top tools" with a "Split" segmented control: "By tool" (default) and "Shell commands", stored as the Home URL key `errors` (`views/home/search.ts`, options-style const `HomeErrors`).
  - "By tool": the `tools` rows with errors above 0, ranked by errors. Same slot, params and options as Top tools (no `enabled` switch), so no new run and no conflicting slot report.
  - "Shell commands": `shell_failures` rows of the groups "Claude errors" and "Codex", one row per `head` (failures summed, runs taken once per head). New `HomeSlot.ShellErrors`, last, enabled only on this choice. `shellErrorRows` in `home-model.ts` builds the rows and the left-out counts. `home-model.test.ts` covers it (a head with 5 cause rows and 18 runs gives 18 runs).
  - Notes: "By tool" counts Claude Code only. "Shell commands" counts Codex too, leaves out N searches with no match and M Claude Code calls with no exit code, and counts a chain under its main program.
  - Each view has a table twin. A bar pick opens "Why". The card links to Charts.
  - `usage-model.ts` `rankRowLabel`: the visible text first, then the value with its unit and the share, then "Open its sessions.". `UsageCards.tsx:645-667`: `{' '}` between the three spans. `usage-model.test.ts` checks that the label starts with the visible text.
    Check: the two tests; demo Home in both choices at 1440 px and 375 px; Lighthouse on Home has no `label-content-name-mismatch`.
- [x] 3. **Live data for the Charts page, menus and filters.**
  - `query-queue.ts`: `QueryQueue` takes its slot order and limit (Home passes `HomeSlot` order and 5, unchanged). `query-queue.test.ts` records the rule.
  - `gallery/data.ts`: query names, `ChartSlot` order, shapes, row parsing from `QueryResult.rows`, and `useChartRows`. `gallery/shellFailuresData.ts`: builds the card data from the rows (totals, causes, commands, examples, the 5 causes with the most real failures with a fixed action, "Other" with no action). It rejects a `grp` that is not a `FailureGroup` value. `shellFailuresData.test.ts` covers it.
  - `GalleryPage.tsx`: `ViewHeader` with the filter sentence and controls. The own Origin control and `ORIGIN_OPTIONS` go. A `QueryQueue` with `ChartSlot` order and limit 3. Each chart has a `LiveChart` wrapper: it calls `useChartRows` for every dataset of its card (Context growth also needs the trees rows) and renders the card inside an error boundary keyed by the filter state, or a loading, error, missing-query or "No data for these filters" card. The summary tiles use in-range rows.
  - `ShellFailuresCard.tsx`: the new data shape. The export-only tables and the worktree-block disclosure go.
  - `router.tsx`: no loader. `nav.ts`: `RAIL_ITEMS` goes, `/charts` leaves `ignoresFilters` and `filtersOffNote`. `NavList.tsx` and `tabs.test.ts` follow. Delete `gallery/export-files.ts`.
    Check: typecheck; `query-queue.test.ts`, `shellFailuresData.test.ts`, `tabs.test.ts`; demo `/charts` draws all 9 charts with no console error, and a filter change refetches.
- [x] 4. **Card texts and edge cases.** Replace the fixed scope texts ("90 days", "interactive", "export", "time zone of the export") with texts that hold under any filter. Guard `ToolMixCard` against `formatWeek('')` and the cards against `NaN` with one harness or few rows. When no tool group reaches the 1,000-call bar, the Tool mix takeaway drops the "fails most often" clause and keeps the share sentence (`ToolMixCard.tsx:86-90`). Replace the "Interactive session trees" tile, which the server-side origin filter makes 100% or 0%. Rewrite `shell-failures.md`.
      Check: demo `/charts` with `harness=codex`, `harness=claude-code`, a project filter, "24 hours", "7 days" and "All time": no `NaN`, no error card, no console error, and the Tool mix takeaway matches the chart.
- [x] 5. **Full checks, UI review, spec copy.** Rebuild the demo under the lock. Chrome DevTools at 1440 px and 375 px on Home and Charts, `lighthouse_audit` on both, no native `title` or SVG `<title>` tooltip in the new or changed UI. Run the Validation block. Copy this spec to `docs/specs/tool-errors-home/` with no local path, no host name and no data from the owner's install, and commit it with `git add -f`.

## Behavior changes

| #   | Behavior and input       | Today → after                                                                                                                                                                                                                             | Consumers                                     | Data in flight                                                                                                      | Proof                                                                   |
| --- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | Charts data source       | Build-time JSON (`data.ts:138`) → 9 live saved queries with the global filters                                                                                                                                                            | Charts cards                                  | A private checkout with `app/src/gallery/data/*.json` stops reading them. `app/.gitignore` keeps the folder ignored | Step 3 demo; step 4 filter checks                                       |
| 2   | Load on `/charts`        | 0 queries → 9 per visit and per filter change, at most 3 at one time on first load, plus `filter_values`                                                                                                                                  | Database                                      | none                                                                                                                | Step 3 demo network list                                                |
| 3   | Charts states            | "No chart data yet" (`GalleryPage.tsx:118`) → per chart: loading, error, missing query, or "No data for these filters". A render error stays inside its card                                                                              | Charts readers                                | none                                                                                                                | Step 3/4 demo. No test: markup                                          |
| 4   | Menus and phone top bar  | Charts hidden with no export files (`nav.ts:63`); no filters on the phone (`nav.ts:104`) → shown, with filters                                                                                                                            | `NavList`, `TabBar`, `AppShell`               | none                                                                                                                | `tabs.test.ts`                                                          |
| 5   | Charts origin control    | Own control (`GalleryPage.tsx:151`) → the filter bar. `?origin=` URLs keep working                                                                                                                                                        | Charts readers                                | none                                                                                                                | Step 3 demo                                                             |
| 6   | Chart window and texts   | Fixed 90 days, export time zone → the filter range, browser time zone; first and last week can be partial; tree cards show whole-tree totals of trees active in the range; project colors follow the filtered trees (`sessions.ts:31-35`) | Card texts                                    | none                                                                                                                | Step 4 demo. No test: copy and one ClickHouse call (`toMonday(ts, tz)`) |
| 7   | Shell failures card      | Export analysis → live causes, commands, example lines, 5 causes with actions                                                                                                                                                             | Charts readers                                | none                                                                                                                | Cause-rule test; `shellFailuresData.test.ts`                            |
| 8   | Home tool errors         | Errors by tool only through the Top tools select → "Tool errors" card; "Shell commands" on request                                                                                                                                        | Home readers                                  | none                                                                                                                | `home-model.test.ts`; demo                                              |
| 9   | Home load                | 9 slots → 10. `ShellErrors` runs only on "Shell commands": about 0.5 GiB and 3 to 6 s on the large install, for any range                                                                                                                 | Database                                      | none                                                                                                                | Step 2 demo                                                             |
| 10  | Rank row accessible name | Unit between value and share, no spaces between spans (`UsageCards.tsx:645-667`) → visible text first, with spaces                                                                                                                        | Screen readers, Lighthouse                    | none                                                                                                                | `usage-model.test.ts`; Lighthouse                                       |
| 11  | Saved query catalog      | 9 new `@hidden` queries                                                                                                                                                                                                                   | `/api/queries`, `idb doctor`, Ask query tools | none                                                                                                                | Step 1 demo runs                                                        |

## DO NOT CHANGE

- `stack/sql/**` and `explorer/lib/**`.
- `app/src/data/client.ts`: the shared cache key.
- `queries/tools.sql`, `compare_shell.sql`, `shell_programs.sql`, `explain_slice.sql`.
- `HOME_QUERY_LIMIT = 5`, the order of the existing `HomeSlot` values, and the Home gate rules.
- Marks, scales, palettes and interactions in `gallery/charts/*` and `gallery/components/*`.
- `gallery/format.ts` and `data/format.ts` code (TSDoc only).
- `gallery/search.ts` `FailureGroup` values: they equal the `grp` literals of `shell_failures.sql`.
- `app/.gitignore` line `src/gallery/data/`.

## Validation

```sh
python3 -m unittest discover -s tests
pnpm -C app typecheck
pnpm -C app test            # needs a running install for the SQL tests
pnpm -C app build
node --test explorer/
pnpm fmt:check
```

## Evals

No. No prompt and no model behavior changes.

## Rollback

Revert the branch commits.

## Decision Log

- 2026-11-28 — Routing: mini, signals 6 and 9. One branch and one PR: both changes share `query-queue.ts`, `shell_failures.sql` and the README query table.
- 2026-11-28 — One saved query per chart dataset: each is small (largest 521 MiB), and each card loads on its own.
- 2026-11-28 — Shell failure causes: ordered generic rules on exit codes, programs, command heads and the failed output only. No rule text comes from private data.
- 2026-11-28 — Port rule (owner, through the parent thread): use names that both copies share. The final report gets "Port notes". Spec copy rule: commit a public copy in `docs/specs/tool-errors-home/` with `git add -f`.
- 2026-11-28 to 2026-11-29 — Advisor rounds 1 to 4: REJECT. Fixed findings: rank-row spaces; memory facts; typecheck order; nullable columns; cause rule order and a SQL rule test; per-command Codex output; runs once per head; on-demand Home split; error boundary per chart; titles with `idb_useful_prompt`; measurements logged outside the repository.
- 2026-11-29 — Owner direction: do not over-engineer, and gate reviews on P0 and P1 findings only. The round-3 and round-4 gate redesign ("alone" slots, a queue reset on filter change, a pending rule for stale cache, the Home previous-period change) is out of scope: it fixes Home gate gaps that exist today. The report lists them as a follow-up. The row-cap note and the refetch dimming are out too.
- 2026-11-29 — Advisor round 5 (P0/P1 gate): REJECT on one P1: the Tool mix takeaway reads "No tool calls in the period." when no group reaches 1,000 calls. The advisor named the fix as one Step 4 item and found everything else correct. Added that item verbatim, plus 4 small P2 items (boundary key, Context growth datasets, "By tool" slot options, the origin tile). No design change, so no new round (owner direction: no over-engineering).
- 2026-11-29 — Steps 1, 2 and 4: fresh reviews PASS (no P0, no P1). Step 2 review P2 fixed: the "By tool" table lists tools by errors. Commits 5247230, f5aa95c, 22aaaa5.
- 2026-11-29 — Step 3: review FAIL on one P1 (row checks ran above the chart error boundary). Fixed in 75ae927 (a Draw child inside the boundary, a data-time boundary key, cached checked rows, a failed tile mark). Fresh re-review PASS. Commit f75757a.
- 2026-11-29 — Lighthouse on demo Home: the rank rows pass `label-content-name-mismatch`. The top-bar search button failed the same audit (its label left out "Ctrl K"). Fixed in b29ff5d by one label change (owner rule: fix each failing audit).
- 2026-11-29 — Step 5: demo checks at 1440 px and 375 px on Home and Charts; filters (one agent, a project, a model, 24 hours, 7 days, all time) show no `NaN` and no error card. Lighthouse after 5c65556: Charts 100 in accessibility, best practices and agentic browsing on desktop and mobile; Home 100 in the same, with a layout shift of 0.048 (good range). `is-crawlable` fails on purpose (the app blocks indexing). The Charts layout shift (0.15 to 0.16) is fixed by a minimum height on loading chart cards.
- 2026-11-29 — Checks: Python 130 tests OK (1 skipped); typecheck OK; app tests 104 files and 1,799 tests pass; app build OK; explorer 108 tests, 106 pass, the 2 known passkey browser tests fail; format check OK on 36 changed files.
- 2026-11-29 — Known gaps left as they are (out of scope, shared code): native `title` attributes in `ResultTable` clipped cells, agent marks and session links on every page; the Home gate starts every slot at once after a filter change or a revisit with stale cache.
