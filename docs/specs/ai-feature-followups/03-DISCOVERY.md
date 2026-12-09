# Discovery: AI feature follow-ups

Date: 2026-12-08. Code: `origin/main` at 7fec10e. Discovery read the code only. No step read the data of a real install.

Search method: `rg`, `git grep` and reads of the cited lines. The TypeScript LSP was not used in discovery. Phase 4 hovers each symbol before an edit.

## Answers of the owner

| Decision area       | Choice                                                                                                                                                    | Source     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Hook analysis start | On demand only. Remove the 10-minute hook job and the per-project hook switch. An Analyze button on each hook. A Settings list of hooks with no analysis. | Question 1 |
| One hook            | Same agent, event, command and script content. Matchers and plugin copies share one analysis.                                                             | Question 2 |
| AI call log         | Facts only, 90 days. No prompt and no reply text.                                                                                                         | Question 3 |
| Session summaries   | Only when a person asks. The job writes titles only.                                                                                                      | Addendum 5 |
| Session titles      | Only for a session with no title, and only once.                                                                                                          | Addendum 4 |
| AI work             | One queue. A page shows the waiting calls, the running calls and the history.                                                                             | Addendum 4 |
| Project page        | A page for each project: stats, sessions, settings form, summary.                                                                                         | Addendum 2 |
| Hooks list          | Easier to read, with modern web UI practice.                                                                                                              | Addendum 3 |

## Current state

### Model calls

- 3 places call `chat()` from `@tanstack/ai` 1.8.0 (`app/package.json:31`):
  - Ask: `app/server/chat.ts:176`. One run can make several model requests (`chat.ts:192`).
  - Titles, summaries and project summaries: `structuredCall` (`app/server/ai-jobs.ts:216-242`).
  - Hook analysis: `runHookModel` (`app/server/hooks.ts:121-137`).
- No code reads token usage. No table records AI calls. `ai.stream_runs` has one row for each Ask run, with no provider, tokens or error (`stack/sql/097-ask-streams.sql:2-5`).
- `ChatMiddleware` has `onStart`, `onUsage`, `onFinish`, `onAbort` and `onError`. Exactly one terminal hook runs for each run (`@tanstack/ai` `dist/esm/activities/chat/middleware/types.d.ts:635-731`). `FinishInfo` holds `duration` and `usage?: TokenUsage` (`:453-462`). `TokenUsage` holds `promptTokens`, `completionTokens`, `totalTokens` and `cost?` (`@tanstack/ai-event-client` `dist/esm/index.d.ts:203-232`).
- Ask passes middleware today (`chat.ts:170-175`, `app/server/tools.ts:106-112`). The job and hook calls pass none.
- Error text from an adapter can hold model text (`hooks.ts:118-119`). The jobs log only error codes (`ai-jobs.ts:411`).

### Concurrency today

- The title and summary job runs 2 calls at once (`ai-jobs.ts:59`, `:390`). The hook route and the hook job run 2 at once (`hooks.ts:41`). Ask calls do not wait. Nothing limits the total.

### Provider and model test

- The only test is `GET {base}/v1/models` before a provider save (`app/server/providers.ts:299-323`, `app/server/models.ts:72-82`). No test sends a prompt.
- The feature model pickers are in `AiFeatures` (`app/src/views/settings/AiSettings.tsx:520-570`). `PUT /api/ai/features` checks only that the provider exists (`providers.ts:396-405`).

### AI jobs

- `explorer/lib/app.mjs:541` runs `runAiJobs` every 10 minutes when the agent password is set.
- `CANDIDATES_SQL` (`ai-jobs.ts:183-198`) picks top-level sessions with a line in the last 7 days and none in the last 30 minutes, 30 at most.
  - A title only when mode `missing` and no title from any source, or mode `all`. A summary when mode `on`.
  - Each kind only once: the attempt note `job-title-<id>` or `job-summary-<id>` (`app/shared/ai-jobs.ts:111-115`).
- One call writes the title and the summary (`NOTES_SYSTEM_PROMPT`, `ai-jobs.ts:92-96`).
- `runHookAnalysis` (`ai-jobs.ts:439-462`) analyzes up to 30 versions with no row in `ai.hook_analyses`, in projects where `hook_analysis` is on. The default is off (`app/shared/ai-jobs.ts:53-58`).
- Project summaries are not in the job. "Write summary" calls `POST /api/ai/projects/<p>/summary` (`ai-jobs.ts:581-609`).

### Hooks

- IDs in `bin/idb`: `hook_id = hash(agent, event, matcher, handler)` (`:1477`). `version_id = hash(hook_id, script sha256, script status)` (`:1479`).
- `idb.hooks` holds agent, event, matcher, command, script_sha256 and script_status for each version (`stack/sql/099-hooks.sql:10-15`). `script_sha256` is empty unless the status is `stored` (`bin/idb:1304`, `:1351`).
- `ai.hook_analyses` has one row for each `version_id` (`stack/sql/098-hook-analyses.sql:6-11`).
- The session Hooks tab makes one card for each run group and one card for each applying version that did not run (`app/src/views/session/hooks/hooks-model.ts:202-279`). `hooks-model.test.ts:150` records "one card per version". So one script under 3 matchers can make 3 cards. Runs with no command split by tool name (`queries/session_hook_runs.sql:29`).
- A card with no analysis shows text and no button (`SessionHooks.tsx:173-178`). The server accepts a first analysis (`hooks.ts:370-381`), but it refuses a hook in a project where `hook_analysis` is off (`hooks.ts:430-433`, 403).
- There is no hooks page other than the session tab (`app/src/router.tsx:60-212`).

### Summaries

- Session summary: 1 or 2 sentences. `cleanSummary` removes line breaks and keeps 2 sentences and 400 characters (`ai-jobs.ts:107`, `:122-126`). Project summary: 5 sentences and 1200 characters (`:572`).
- `SessionSummary` renders `ClampedMarkdown` with 5 lines (`app/src/views/session/SessionSummary.tsx:10`, `:60`). With no summary, it shows "Ask for a summary", which opens Ask.
- The reader turns each raw HTML node into text (`app/src/shell/markdown/safe-markdown.ts:77-88`). Ask keeps sanitized raw HTML (`app/src/ask/components/MarkdownText.tsx:19-37`).
- The sanitize default of `hast-util-sanitize` allows `details`, `summary` and `open` (`lib/schema.js:117`, `:130`, `:159`, `:196` in `app/node_modules`).
- The project summary is plain text in a `<p>` (`app/src/views/projects/ProjectSummary.tsx:72-78`).

### Pages and access

- TanStack Router with code routes (`app/src/router.tsx:234-252`). Nav items: `app/src/shell/nav.ts:32-45`.
- The server sends `index.html` only for a path with no file extension (`explorer/lib/app.mjs:398`). A path such as `/projects/next.js` gets 404 on a direct load.
- No route returns one project. The Projects page uses `GET /api/ai/projects` (`app/server/rest.ts:61-67`). The edit dialog shows `SettingsForm`, `ProjectAiSettings` and `ProjectSummary` (`app/src/views/projects/ProjectsPage.tsx:138-146`).
- 33 saved queries take `{project:String}`, for example `overview_totals`, `overview_daily` and `sessions_list`. A page can pass its own value (`app/src/data/client.ts:204-205`).
- Owner rule: `isInstallOwner` (`app/server/account.ts:29`). The UI has no owner flag. Each route returns `canChange`.
- Hidden projects: row filters for `reader` and `agent` in `stack/clickhouse/users.d/idb.xml:70-102`. `app/server/sql-guard.ts:78-86` says that each new table with project data needs a filter for both users and a case in `tests/test_hidden_projects.py`, and that Ask must not write settings tables.

## Behavior changes

The table in `04-SPEC.md` lists each change. Consumers per change:

- `ai_summaries` and `hook_analysis` (removed from the contract): `app/shared/ai-jobs.ts` (15 uses), `app/server/ai-jobs.ts` (10), `app/server/projects.ts` (11), `app/server/hooks.ts` (6), `ProjectAiSettings.tsx` (13), `SessionHooks.tsx` (4), `stack/sql/101-ai-jobs.sql` (comments), `README.md:159`, `docs/setup.md:85,89`.
- Hook analysis by key: `queries/hook_inventory.sql:17-20,37-46`, `hooks-model.ts:56-144`, `SessionHooks.tsx:71-112`, `hooks.ts:185-436`.
- Summary text: `SessionSummary.tsx`, `ProjectSummary.tsx`, `ProjectsList.tsx:220` (2-line clamp), the sessions list snippet (`session-result.css:143-176`), and Ask, which can read `ai.notes`.

## Risks

- An Ask reply holds several model requests. The call log records one row for the reply, with the totals.
- An adapter that does not report usage leaves the token columns empty. The OpenAI chat-completions adapter can omit usage for a third-party server.
- The queue lives in memory. A server restart drops the waiting calls. The Settings checks find the remaining work again.
- Two scripts with the same command and a status other than `stored` share one hook key. The model cannot read those scripts, so the analysis is the same.
- A run group can match two keys when a global copy and a project copy of a hook have different scripts. The session tab then shows the run group on the card of the copy that applies to the session folder.
- A long summary prompt can make longer text than the owner wants. The eval checks the length.
- `ai.hook_analyses` has no row filter (`stack/clickhouse/users.d/idb.xml:73`). An analysis text can name the folder of a project that the owner hides later. This happens today when 2 projects share one version. The key join extends it to more copies of a hook.
- Round 2 probe: `onUsage` runs once for each finished or failed model request, on the agent loop and on structured output (`@tanstack/ai` `dist/esm/activities/chat/index.js:907`, `:932`, `:2445`, `:2497`).
- M1 probe (`app/server/ai-calls.test.ts`, "the probe"): `onFinish` runs for a `chat()` call with `outputSchema`. The order with `@tanstack/ai` 1.8.0 and the OpenAI chat completions adapter: `onStart`, `onUsage` (total 5), `onFinish` (usage total 5). So the recorder takes the status of a structured call from `onFinish`, as for an Ask reply.

## Technical approach

See `04-SPEC.md`.
