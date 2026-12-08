# Execution plan

Each milestone is one branch and one pull request on this repository, except M7. Order: M1, M2, M3, M4, M5, M6, M7.

## Gates

Each milestone passes these commands with exit code 0 before its pull request leaves draft. Each command exists in `app/package.json`, `package.json` or the check table of `CONTRIBUTING.md`.

| Gate         | Command                                             |
| ------------ | --------------------------------------------------- |
| Types        | `pnpm -C app typecheck`                             |
| App tests    | `pnpm -C app test`                                  |
| Server tests | `node --test explorer/` (after `pnpm -C app build`) |
| Build        | `pnpm -C app build`                                 |
| Python tests | `python3 -m unittest discover -s tests`             |
| Format       | `pnpm fmt:check` reports no file of the change      |

Before each PR leaves draft: a fresh-context behavior diff review (`04-SPEC.md` §Behavior changes) returns CLEAN, and `02-CHANGELOG.md` logs it.

## Task graph

| Task                               | Blocked by      | Read             | Model        |
| ---------------------------------- | --------------- | ---------------- | ------------ |
| M1: call queue and call log        | none            | `04-SPEC.md` §M1 | most capable |
| M2: Test button                    | M1              | §M2              | mid-tier     |
| M3: hook key, on demand, Hooks tab | M1              | §M3              | most capable |
| M4: summaries on request and style | M1              | §M4              | most capable |
| M5: project summary check          | M4              | §M5              | mid-tier     |
| M6: project page                   | M5              | §M6              | mid-tier     |
| M7: port to the private copy       | M1 to M6 merged | §M7              | most capable |

## Steps

### M1

1. Test first: does `onFinish` run for a `chat()` call with `outputSchema`? Record the answer in `03-DISCOVERY.md`.
2. Add `102-ai-calls.sql`, the row filters and the hidden-project test case. Add `ai.calls` to `AiTable`, to the Ask guard (`app/server/sql-guard.ts`) with a test, to the SQL page guard (`explorer/lib/app.mjs:106-109`) with an `explorer/tests/api.mjs` test, and to the private table texts. Add the `ai.calls` statement to session delete with a test.
3. Add `ai-calls.ts` (queue, middleware, insert) with its tests. Route the 3 call sites through it.
4. Add the 3 routes (history, live, stop) and the `/ai-calls` page with "Stop" and "Stop all".

### M2

1. Add the test route and its cases. 2. Add the Test buttons.

### M3

0. Make a static HTML mockup of the new Hooks tab with invented hooks and the app's tokens. Show its screenshot to the owner. Change the design until the owner agrees.
1. Add `idb_hook_key` and the key join in `hook_inventory.sql`.
2. Edit the characterization tests first. Then change the analyze route to keys. Remove the hook job and the switch rule in `hooks.ts`. Replace the switch 403 with the visibility rule (an active source that `reader` can see, else 403), and make analyze owner only (403 for other accounts). Remove the hook switch control in `ProjectAiSettings.tsx`. Keep `hook_analysis` and `JobSwitch` in `app/shared/ai-jobs.ts` and `app/server/projects.ts`.
3. Change `readFacts` to the visible versions of the key (`HookFacts.triggers`), with the hidden-only, inactive and args test cases, the prompt and the eval case builder. Add `expect.mentions` and the 3-trigger case to the `hooks` eval.
4. Add the pending route, the batch route and the Settings list.
5. Rebuild the Hooks tab: one card for each key, sections by event, the new card layout. Follow every rule of §M3 item 5, with the hooks-model tests of rows 9, 9b and 9c. Retrieve the 4 Modern Web Guidance guides before the UI code.
6. Before the PR leaves draft: run `pnpm -C app eval:hooks` live once with the "Hook analysis" model. Record PASS or FAIL in `02-CHANGELOG.md`.

### M4

1. Write the eval and its checks first.
2. Edit the characterization tests of `cleanSummary` and of the job. Then split the title and summary calls. Remove the summary switch control in `ProjectAiSettings.tsx` and the summary read of the job. Keep `ai_summaries` and `JobSwitch` in the contract and the store.
3. Add the summary route, the buttons and `cleanMarkdown`.
4. Add `html="disclosure"` and its test. Add the eval.

### M5

1. Add the status and batch routes. 2. Add the Settings card. 3. Render the project summary as Markdown.

### M6

1. Add the route and the page, with fixed query parameters. 2. Link the Projects list.

### M7

1. Port the AI jobs milestone. 2. Port M1 to M6, one PR each. Keep each PR a draft until the owner says to merge.
