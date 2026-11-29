# Execution plan — app-shots

| Order | Milestone                          | Branch                | Needs | Gate                                                                                            |
| ----- | ---------------------------------- | --------------------- | ----- | ----------------------------------------------------------------------------------------------- |
| 1     | M1 registry and tests              | feat/history-coverage | —     | Shape and fixture tests green. DB test red on the old `parts.sql`, with the 30 new types named. |
| 2     | M2 parts, media, checks            | feat/history-coverage | M1    | DB characterization tests green. Python, explorer and hook tests green.                         |
| 3     | M3 upgrade and demo data           | feat/history-coverage | M2    | `tests/test_stack.py` and the exactly-once DB test green. Upgrade check. Fresh demo check.      |
| 4     | M4 reader display of history parts | feat/history-coverage | M2    | App typecheck and tests green. Browser check. Lighthouse.                                       |
| —     | Behavior diff review of PR 1       | —                     | M1-M4 | CLEAN, logged. Then `git branch feat/history-coverage <sha>`.                                   |
| 5     | M5 app shot model                  | feat/app-shots        | PR 1  | App tests green.                                                                                |
| 6     | M6 card, labels, demo              | feat/app-shots        | M5    | All checks. Browser check. Lighthouse.                                                          |
| 7     | M7 store capture                   | feat/app-shots        | M6    | Python and app tests green. Browser check.                                                      |
| —     | Behavior diff review of PR 2       | —                     | M5-M7 | CLEAN, logged.                                                                                  |

## Test install

1. Write `.env.demo` with a unique `COMPOSE_PROJECT_NAME` and unique ports (mode 600).
2. Upgrade check: start the demo at `a41324a`. Ship an invented session file (one line of each new type) into it with the collector of `a41324a`, and check that those lines make no part. After M3, run `./intellagents demo --no-open` from the branch: its `migrate` fills the parts. Count with and without `FINAL`, then run `./intellagents backfill-history` (forced) and count again without `FINAL`. A second invented file holds only a `local_command` line and must become a session row.
   - When Docker has no free address pool, a compose override file outside the repo, passed through `COMPOSE_FILE`, gives the test network an explicit subnet. No repo file changes.
3. Fresh check: `./intellagents demo --remove`, then `./intellagents demo --no-open` on the branch head.
4. Each heavy step runs under the shared lock of the development computer.
5. At the end: `./intellagents demo --remove`, and close every browser page.

## Each review gate

A fresh reviewer gets the step diff and the path of `04-SPEC.md`. It returns CLEAN or a numbered list with `file:line`.
