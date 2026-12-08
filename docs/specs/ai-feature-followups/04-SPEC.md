# ai-feature-followups

> TLDR: Every AI call of the app goes through one queue and gets one row in a new call log (`ai.calls`, 90 days, facts only). A page shows the waiting calls, the running calls and the history. Each AI feature gets a Test button. Hook analysis and session summaries run only when an owner asks. One analysis serves each hook (same agent, event, command and script). The session Hooks tab shows each hook once, in collapsible groups by event and source. Summaries become short plain-English Markdown with bullets, and a stale summary offers a refresh. Settings finds the projects with no summary and the hooks with no analysis, and runs them on request. Each project gets its own page. The last milestone ports the work to the owner's private copy of the app. Each milestone is one PR, and a revert of the PR undoes it. Routing: full `superspec`, signal 1 (a new table in `stack/sql/`). Branch: `feat/ai-feature-followups` for the spec, one branch for each milestone.

## Terms

| Term         | Meaning                                                                                                                                                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI call      | One `chat()` run that an app feature starts. An Ask reply is one AI call, also when it makes several model requests.                                                                                                                                            |
| AI feature   | `AiFeature` in `app/shared/providers.ts`: Ask, session titles and summaries, hook analysis, project summaries.                                                                                                                                                  |
| Trigger      | What started a call: `user` (a click on one item), `batch` (a Settings batch), `job` (the 10-minute title job), `test` (a Test button), `ask` (an Ask reply).                                                                                                   |
| Work item    | One unit in the call queue: the database reads, the model call and the write of one subject.                                                                                                                                                                    |
| Call queue   | The list of waiting and running work items in the app server memory.                                                                                                                                                                                            |
| Hook key     | `idb_hook_key(agent, event, handler_type, command, handler, script_status, script_sha256)`: each handler field except `if`, sorted by name, in one JSON array. one value for each hook that behaves the same. The matcher and the `if` rule are not in the key. |
| Trigger rule | A matcher (a tool-name pattern) and the `if` rule of its handler (permission-rule syntax, for example `Bash(git push*)`). One key can have several trigger rules.                                                                                               |
| Owner        | An account for which `isInstallOwner` (`app/server/account.ts:29`) is true.                                                                                                                                                                                     |

## Goal / Non-goals

**Goal:** the owner can test each AI feature, see each AI call, start each costly AI task by hand, read short plain summaries, and see each hook and each project in one clear place.

**Non-goals:**

- Prompt or reply text in the call log. The owner chose facts only.
- A queue that survives a restart. The Settings checks find the remaining work again.
- Cost in money from a price table. The log keeps the cost only when the provider reports it.
- A change to how the collector computes `hook_id` and `version_id`.
- A new input for the session summary. It keeps the first 3 prompts and the last answer (`NOTE_INPUT`).
- Hook analysis output fields. Only the place where the text shows changes.

## Milestones

Each milestone is one PR on this repository, except M7. M2 to M6 need M1. M5 needs M4. M6 needs M5. M7 needs M1 to M6.

### M1: AI call queue and call log

**Scope:**

1. `stack/sql/102-ai-calls.sql`: `CREATE TABLE IF NOT EXISTS ai.calls` with `call_id`, `feature`, `trigger`, `status` (`done`, `failed`, `timeout`, `stopped`), `provider`, `model`, `subject_kind` (`session`, `project`, `hook`, `thread`, `none`), `subject_id`, `project`, `account`, `queued_at`, `started_at`, `finished_at`, `prompt_tokens`, `completion_tokens`, `total_tokens` (`Nullable(UInt32)`), `cost` (`Nullable(Float64)`), `error_code`, `error`. `MergeTree`, `PARTITION BY toYYYYMM(started_at)`, `ORDER BY (started_at, call_id)`, TTL 90 days.
   - `project` by subject kind: `session` the session's project, `project` the project, `hook` and `thread` and `none` empty.
2. Access to `ai.calls`:
   - Row filters for `reader` and `agent` in `stack/clickhouse/users.d/idb.xml`: the `project` check of `ai.project_summaries`, and `subject_kind != 'session' OR subject_id NOT IN (SELECT session_id FROM idb.hidden_sessions)`. A case in `tests/test_hidden_projects.py`.
   - SQL from Ask and from the SQL page cannot read or change `ai.calls`: add `calls` to the private thread table lists (`app/server/sql-guard.ts:67-71`, `:103-104`, `explorer/lib/app.mjs:107-109`), because the rows name accounts and Ask threads.
   - The texts that list the private tables name `ai.calls` too: the Ask prompt (`app/server/prompt.ts:186`) and the refusal texts (`sql-guard.ts:104`, `app.mjs:109`).
   - Add `ai.calls` to `AiTable` (`app/server/constants.ts`).
   - Session delete removes the `ai.calls` rows of the session and of its Ask threads (`deleteStatements`, `app/server/session-delete.ts:315-369`). The `curator` user has `ALTER DELETE ON ai.*`.
3. `app/server/ai-calls.ts`:
   - `AiCallQueue.run(request, work)`: the work item waits for a slot. At most 2 work items run at once. `user` items wait in front of `batch` and `job` items. First in, first out inside each group.
   - A work item is the whole unit: the reads, the model call and the write. The functions inside a work item never call the queue again. Each timer (the 120 s job limit, the 30 s test limit) starts when the work item starts to run, not when it joins the queue.
   - `AiCallQueue.track(request, work)`: for Ask and for the Test button. The work runs at once, shows as running, and gets a row. It never waits, and it does not use one of the 2 slots.
   - Each work item has a key: its kind of work (`session-title`, `session-summary`, `hook-analysis`, `project-summary`) and its subject. A new request with the key of a waiting or running item gets the result of that item, and no new item starts. So 2 clicks make 1 call. A click (`user`) that joins a waiting `batch` or `job` item moves that item to the end of the `user` group.
   - `work` gets a recorder middleware for its `chat()` call. The recorder adds up the `onUsage` values of each model request (`onFinish` holds only the last request, `@tanstack/ai` `activities/chat/index.js:497-501`, `:710`, `:961`), and takes the status from `onFinish`, `onAbort` or `onError`. A work item that fails before its `chat()` call gets a row with `failed` and its error code.
   - The queue inserts one row as the `agent` user when a work item ends. An insert failure goes to the server log and does not fail the work item.
   - `error` holds plain text of this app: the provider HTTP status, the error code, or a fixed text such as "The reply did not match the required format." It never holds the adapter message, because that message can hold model text.
   - A work item that ends with no model call and no error writes no row: a stored analysis, a provider that the job stopped, or a subject with no input.
   - **Stop.** Each item has an `AbortController` that the queue owns and gives to `work`. The work passes it to `chat()` (`abortController`), as `chat.ts:193`, `ai-jobs.ts:234` and `hooks.ts:136` do today with their own controllers. The time limits abort the same controller. Ask registers the controller of its run (`reserveRun`, `chat.ts:126`).
     - `AiCallQueue.stop(ids)`: a waiting item leaves the queue and makes no model call. A running item aborts its `chat()` call. Each stopped item gets a row with status `stopped`.
     - A stopped item writes no analysis, no note, no summary and no attempt note. So the title job tries the session again in its next run. Today `hooks.ts:328-331` turns an abort into a `failed` row: the stop must skip that write, so the old analysis stays.
     - A stop is not a provider failure. The job keeps calling that provider (`ai-jobs.ts:251-252`, `:409-413` must not count a stop as `timeout`).
     - The caller gets the error `stopped` (HTTP 409, "An owner stopped this AI call."). The key leaves the running maps. A stopped Ask reply shows its existing text "The reply was stopped." (`chat.ts:243`).
     - Each batch request gets a `batchId`. `stop` also takes a `batchId`, and with no IDs it stops every waiting and running item.
4. Each model call runs in a work item: Ask (`chat.ts`, `track`), the title job (`job`, one item for each session), project summaries, session summaries and hook analysis (one item for each subject). The job results keep their current rules.
5. Owner-only routes: `GET /api/ai/calls` (history, newest first, 100 rows, filters `feature`, `status`, `project`, cursor `before`, read as `reader`), `GET /api/ai/calls/live` (running and waiting items, with the hidden-project rule applied to each subject), `POST /api/ai/calls/stop` (`{callIds?, batchId?}`, none: stop all, with the same-origin check of the other POST routes).
6. Page `/ai-calls` ("AI calls", nav group Workspace):
   - "Running now": each item with its feature, subject and elapsed time.
   - "Waiting": each item with its position.
   - A "Stop" button on each running and waiting item. "Stop all" above the lists asks "Stop all N AI calls?" before it stops them.
   - History table: time, feature, trigger, subject link, model, duration, tokens, status, error. Filters for feature and status.
   - The live lists refresh every 2 s while the page is open.
   - Another account sees "Only an owner can see AI calls."

**Success criteria:** "Stop" on a waiting item makes no model call, and "Stop" on a running item aborts its call. Both write a `stopped` row and no result. Each of the 5 triggers writes one row with the right feature, subject and status. A third work item waits until one of 2 running items ends. A `user` item starts before a waiting `job` item. A second request with the key of a waiting item makes no new call. Ask and Test never wait. A job item that waits more than 120 s does not time out. An Ask reply with 2 model requests stores the sum of both. SQL from Ask and from the SQL page cannot read `ai.calls`. A hidden project's rows do not show.

**Validation:** `pnpm -C app test server/ai-calls.test.ts server/sql-guard.test.ts server/session-delete.test.ts`, `node --test explorer/` (the SQL page case), `python3 -m unittest discover -s tests -p test_hidden_projects.py` (it starts its own ClickHouse in Docker. A skip does not count as a pass), and the gates in `05-EXEC.md`.

### M2: Test button for each AI feature

**Scope:**

1. `POST /api/ai/features/test`, owner only. Body: `{feature, choice}`, so the owner can test a model before the save.
2. The server resolves the choice and runs the test with `track` (trigger `test`) and a 30 s limit.
   - Ask: the `chat()` path of Ask (`chat.ts:176-193`: streaming and the adapter), with the default chat settings (`app/shared/chat-settings.ts`), because each account keeps its own settings in its browser. One test tool. The prompt asks the model to call the tool once and then answer OK. The test passes when the tool call and the final text both arrive.
   - The other features: `chat()` with the schema `{reply: string}`, as those features use structured output.
3. Answer: `{ok: true, reply, durationMs, model, usage}` or `{ok: false, error, fix}`, with HTTP 200 for both. The reply is cut to 80 characters.
4. UI: a "Test" button next to each feature model picker (`AiSettings.tsx`). It shows "The model answered in 1.2 s." or the error and its fix, in `role="status"` or `role="alert"`.

**Success criteria:** a working model gives `ok: true`. A wrong model ID, a wrong key, a timeout, a model with no structured output, and an Ask model with no tool support each give `ok: false` with a plain fix. Each test writes one `ai.calls` row with trigger `test`.

**Validation:** `pnpm -C app test server/providers.test.ts` and the gates.

### M3: One analysis for each hook, on demand, and a clear Hooks tab

**Scope:**

1. `stack/sql/103-hook-keys.sql`: `CREATE OR REPLACE FUNCTION idb_hook_key AS (agent, event, handler_type, command, handler, script_status, script_sha256)`. It hashes one JSON array: the columns and each handler field except `if`, sorted by name. So 2 handlers with other `args`, `url`, header names, `prompt` or `model` get 2 keys, and the field list has one text form (commit security review, 2026-12-08).
2. Analysis by key, with no change to `ai.hook_analyses`:
   - The analysis of a key is the newest row (`updated_at`) of any version with that key.
   - An analysis writes its row for the version that the owner chose.
   - The model gets the facts of the whole key, not of one version. `readFacts` (`hooks.ts:203-269`) reads only the versions of the key that have an active source that `reader` can see: each distinct trigger rule (the matcher and the handler `if` rule) and the active sources of those versions. A version that only a hidden project uses, or a version with no active source, adds nothing. The handler comes from the version that the owner chose, without its `if` rule. `HookFacts.matcher` becomes `triggers: {matcher, if}[]`, and the prompt lists each trigger rule. The eval case builder (`app/server/evals/hook-analysis-checks.ts:26-51`) changes with the type. Today the model gets one version, so a copy for `git push` gets an analysis that does not name `git commit` or Edit.
   - `queries/hook_inventory.sql` returns `hook_key` and joins the analysis by key. It keeps its source reads as `reader`.
   - `POST /api/ai/hooks/analyze` keeps its body (`versionIds`, `force`). The server maps each version to its key. With no `force` and a `done` row for the key, it returns that row and calls no model. The running map uses the key, so two clicks on two copies make one call.
3. On demand, owner only:
   - `POST /api/ai/hooks/analyze` needs an owner. Another account gets 403 "Only an owner can start a hook analysis." Every account can still read the stored analyses.
   - Replace the 403 `HOOK_ANALYSIS_OFF` with one rule: the version needs an active source that `reader` can see. A hidden project's hook stays refused.
   - Remove the job: `runHookAnalysis`, `HOOK_VERSIONS_SQL`, `HOOK_VERSIONS_PER_RUN` and the job entry (`ai-jobs.ts:47-48`, `:423-462`, `:496`).
   - Remove the switch rule: `hookSourceRule`, `SOURCE_ON_SQL`, `sourceRuleParams`, `HookSourceRule`, `versionsInRule`, `HOOK_ANALYSIS_OFF` (`hooks.ts:45-83`, `:203-219`, `:306`, `:387-394`), `HookAnalysisOff` and `analysisOn` (`SessionHooks.tsx:378-460`).
   - `hook_analysis` stays in the contract (`app/shared/ai-jobs.ts`) and in the store (`app/server/projects.ts`), with no change. So `aiOf`, `configured`, `remove` and the stored values keep their behavior. Only its control in `ProjectAiSettings.tsx:168-180` and its readers in `hooks.ts` and `ai-jobs.ts` go away.
   - The model now gets the facts of every active source that `reader` can see: source paths, folders and expanded commands (`readFacts`, `hooks.ts:203-269`). Today it gets only the sources of projects with the switch on.
4. Settings, card "Hook analysis" (`HookAnalysisSettings.tsx`):
   - "N hooks have no analysis", the first 10 (name, source, event, agent), and "Analyze N hooks".
   - One line above the button says what goes to the model: "Analyze sends each hook's command, file paths and folder names to <provider>. Script text goes too only when 'Send script text' is on." The Hooks tab shows the same line in small text beside "Analyze all", and the Analyze button on a card has it as its tooltip. No analysis runs without this click.
   - Both routes below answer 403 to an account that is not an owner.
   - `GET /api/ai/hooks/pending`: each hook key with an active source in `idb.hook_sources` read as `reader`, and no `done` analysis. So a hook that only hidden projects use does not show.
   - `POST /api/ai/hooks/analyze-all`: the same list, one `batch` work item for each key. It answers at once with its `batchId`. The card shows the progress from `/api/ai/calls/live`, and a "Stop" button while the batch has items.
5. Session Hooks tab:
   - **One card for each hook key in the session.** The card lists all matchers, all tool names and all sources of the key.
   - **Runs with no command:** Claude Code records some runs with a tool name and no command (`queries/session_hook_runs.sql:29`). Such a run joins the card of the one key whose matchers match the event and the tool. With 0 or 2 or more matching keys, the runs of each event go to one card "Runs that name no command" for that event, which lists the tools. Neither case makes one card for each tool.
   - **Groups.** Level 1: one collapsible `<details>` section for each event that has a hook in the session, in run order: SessionStart, UserPromptSubmit, PreToolUse, PermissionRequest, PostToolUse, PostToolUseFailure, Notification, SubagentStart, SubagentStop, Stop, PreCompact, SessionEnd, then other events by name. An event with no hook does not show. A section is open when a hook in it has a recorded run, or when the agent records no runs (Codex), else closed. Its `<summary>` shows the event, one plain line about when the event runs, the hook count, and the run and failure counts. Level 2: one collapsible group for each source inside the event, with its hook count. An event with one group shows its cards with no level 2. One "Expand all" toggle at the top, with `aria-expanded` (accordion guide).
   - **The group of a card.** A card belongs to the group of its first source in this order: plugins by name, "Your settings", "Project settings", "Local project settings", "Managed policy", "System settings" (the 6 kinds of `HookSourceKind`, `app/shared/hook-analysis.ts:19-31`, with the names of `SessionHooks.tsx:41-48`). The card lists its other sources. A run of a source in another folder (`hooks-model.ts:215-221`) keeps its key, its analysis and its Analyze button, goes to the group of that source, and shows the note "Configured in another folder." Only 2 kinds of card go to the last group of the event, "Other runs": runs that name no command and match no single key, and a run that matches no source in the configuration. No card shows in 2 groups.
   - **A run group that matches 2 or more keys** (for example the same command in user settings, status `unresolved`, and in project settings, status `stored`): the keys that share the run group show as one card, as today (`hooks-model.ts:213-226`). The card goes to the group of the key whose source comes first in the group order, lists the sources of each key, and shows the newest `done` analysis of those keys. No key of the card gets a second card or a "No recorded run" status. Its runs count once, also in the event counts and the page counts.
   - **Page items that stay:** the summary tiles (`SessionHooks.tsx:500-516`), the note "The list shows the current hook config, not the config at the time of the session." (`:519`), and the empty-state text (`:527-529`).
   - **Flags:** the "Looks unexpected" and "Looks unused" badges (`SessionHooks.tsx:281-291`) stay in the card header. An event section that holds a flagged hook starts open.
   - **Source once.** Inside a group, the card does not repeat the group's source badge. A card outside a group shows its source badge.
   - **Order inside a group:** failed first, then hooks with recorded runs, then the rest.
   - **Source first.** The card names its source in plain words: "Plugin security-guidance" (the marketplace as small secondary text), "Your settings", "Project settings" or "Local project settings". A key with sources of 2 kinds lists each one.
   - **Text sizes.** One scale: the hook name (a heading element) is the largest text of the card, the purpose is body text, and labels, paths and counts are small muted text. Commands and paths use the monospace font at the small size.
   - **Card layout**, from the Modern Web Guidance guides `card`, `accordion`, `content-first-noise-reduction` and `single-line-overflow`:
     - `<article>` root. Header: the source, the hook name, a status chip (Failed, Ran, No recorded run), and the runs, failures and average time of this session.
     - The tool names that the hook matched, as small chips.
     - First line of content: the analysis purpose in one sentence. With no analysis: "Not analyzed yet." and, for an owner, an "Analyze" button.
     - `<details>` "What it does": what it runs, what that does, and each signal.
     - `<details>` "Technical details": the command, the matcher rules, each source file and its source note, the script path and its size, the stored script viewer (`ScriptView`, `SessionHooks.tsx:114-146`), the run count of all sessions, the exit codes (`:314`), and "Script text sent: yes/no" (`:216-217`). Long paths wrap inside it.
     - Footer: the model and date of the analysis, "Go to the last run" and "Go to the last failure" (`SessionHooks.tsx:346-351`), and "Analyze again" for an owner.
     - Each item of today's card stays. Only the "Turn on hook analysis" notice goes (`SessionHooks.tsx:382-413`, `:521-522`), because the switch goes.
     - The run rule note of the agent stays (`hooks-model.ts:293`, `:300-303`): Codex records no runs, and Claude Code records a run only when the hook writes output or fails.
   - Before the UI code, a static mockup with invented hooks goes to the owner for review (`05-EXEC.md` M3 step 0).
   - The Analyze button posts without `force`. "Analyze again" posts with `force`.
6. Text that names the removed job or switch: `README.md:159-160`, `docs/setup.md:85-91`, `AiSettings.tsx:54`, `HookAnalysisSettings.tsx:67`, `SessionHooks.tsx:68,176`, `hooks.css:49`, `stack/sql/101-ai-jobs.sql` comments, `app/shared/providers.ts:39`.

**Success criteria:** one script under 3 matchers, 2 plugin copies and 2 tools shows as one card and has one analysis. Runs with no command make no card for each tool. A new script content makes a new key. No analysis runs with no click. A non-owner gets 403 from analyze. A hidden project's hook gets 403 and does not show in the pending list. The Settings batch analyzes each key once.

**Validation:** `pnpm -C app test server/hooks.test.ts src/views/session/hooks/hooks-model.test.ts server/ai-jobs.test.ts`, `python3 -m unittest tests.test_stack`, one live run of `pnpm -C app eval:hooks` with the "Hook analysis" model before the PR leaves draft (§Evals), and the gates.

### M4: Session summaries on demand, and a plain Markdown style

**Scope:**

1. The job writes titles only:
   - `CANDIDATES_SQL` keeps the title rule and drops `want_summary`. Title mode `all` stays as an owner choice.
   - A title-only prompt and schema. The title rules do not change.
   - `ai_summaries` stays in the contract and the store with no change, as `hook_analysis` does in M3. Only its control in `ProjectAiSettings.tsx` and its reader in the job go away.
   - Text that names automatic summaries: `AiSettings.tsx:60`, `ProjectAiSettings.tsx:125`, `README.md`, `docs/setup.md`.
2. `POST /api/ai/sessions/<id>/summary`, owner only. It runs one `user` work item and answers with the note.
   - The model: the project model (`ai_model`), else the feature model. With none: 409 with the text that names Settings.
   - Success: it inserts the note `job-summary-<id>` with a new `created_at` and a new `updated_at`, so the newest summary shows (`app/src/data/notes.ts:31-37` `newestSummary`, `app/server/store.ts:276-279`).
   - Failure: it writes no note. The old summary stays. The answer holds the plain error.
   - No input (no useful prompt and no answer, or a hidden session that `reader` cannot see): 404 "This session has no text to summarize." It calls no model and writes nothing.
3. `SessionSummary`:
   - `GET /api/ai/features/available?project=<project>` answers `{sessionSummary: boolean}` to each signed-in account: true when the account is an owner and the project has a summary model (its own `ai_model`, else the feature model, `notesModel` in `app/shared/ai-jobs.ts`). It holds no model name.
   - No summary and `sessionSummary` true: "Write summary" calls the summary route. It does not open Ask. The button shows "Writing the summary…" while the work item waits or runs.
   - No summary and `sessionSummary` false: "Ask for a summary" opens Ask, as today.
   - With a summary: `ClampedMarkdown` renders it with `html="disclosure"` and a 12-line clamp (`SUMMARY_LINES` from 5 to 12), with "Written <time> by <model>". The clamp stays because Ask can also save a summary note of any length (`app/server/prompt.ts:94`, `app/shared/ask-tools.ts:24`).
   - The session's last activity is newer than the summary: a notice "The session has new activity since this summary." and, for an owner, "Refresh summary".
   - Not stale: a small "Summarize again" text button for an owner.
   - "Ask about this session" stays in the header.
4. Prompts: one shared rule block `SUMMARY_STYLE` in `app/server/ai-jobs.ts`:
   - ASD-STE100: short sentences, active voice, simple tenses, no semicolons, one word for one thing, no jargon. Explain a needed term in a short clause.
   - GitHub Markdown. First, one plain sentence that says the result. Then up to 6 bullets with the key points. A small session can use 1 or 2 bullets. Sub-bullets only when a point needs them.
   - At most one `<details>` block, with an emoji at the start of its `<summary>`, for detail that most readers can skip.
   - No headings, no tables, no code blocks longer than 1 line, no names of people.
   - Session summary: 120 words or fewer. Project summary: 180 words or fewer.
5. `cleanMarkdown(text, maxChars)` replaces `cleanSummary` for summaries: it trims, keeps line breaks, joins 3 or more empty lines, and cuts at a line end. Session: 1500 characters. Project: 2500 characters.
6. Render: `Markdown` and `ClampedMarkdown` get the prop `html="disclosure"`. It keeps only `<details>`, `<details open>`, `</details>` and `<summary>…</summary>` as HTML, runs `rehype-raw`, then the same sanitize and harden steps. Transcripts keep the default: all raw HTML shows as text. `.t-markdown details` gets styles.
7. Snippets: the 2 summary snippet functions remove each `<details>…</details>` block: `idb_summary_text` (plain `snippet`) and `idb_summary_md` (`snippet_md`, which the Sessions list and Home render, `queries/session_cards.sql:215-220`). `idb_markdown_text` and `idb_snippet_md` do not change, so prompt and reply snippets stay the same. New cases: `SUMMARY_TEXT_CASES` and a new `SUMMARY_MD_CASES` in `TEXT_FUNCTION_CASES` (`scripts/stack.py:205-248`), which migrate and `tests/test_stack.py` check.
8. The project summary input takes each session summary as `idb_summary_text` cut to 400 characters (`ai-jobs.ts:520-521`), so the longer summaries do not grow the prompt.

**Success criteria:** no job call writes a summary. "Write summary" writes one summary. A failed refresh keeps the old summary. A summary with a `<details>` block renders it as a disclosure. The same HTML in a transcript renders as text. The eval passes.

**Validation:** `pnpm -C app test server/ai-jobs.test.ts src/views/session src/shell/markdown`, `python3 -m unittest tests.test_stack`, the eval, and the gates.

### M5: Project summary check in Settings

**Scope:**

1. `GET /api/ai/projects/summaries/status`, owner only, read as `reader`: the projects with sessions and no summary, and the projects whose newest session line is newer than the newest summary. Hidden projects do not show.
2. `POST /api/ai/projects/summaries`, owner only, body `{projects}`: one `batch` work item for each project. It answers at once with its `batchId`. The card shows a "Stop" button while the batch has items. A failed or stopped item keeps the old summary.
3. Settings card "Project summaries": "3 projects have no summary. 2 summaries are older than the newest session." A checkbox list and "Summarize N projects". Progress from `/api/ai/calls/live`.
4. Moved to M4: `ProjectSummary` renders Markdown with `html="disclosure"`. The Projects list row shows the summary as one plain line (`summaryLine`), with a 2-line clamp. M4 changes the project summary prompt to Markdown, so the render ships with it.

**Success criteria:** the status lists a project with no summary and a project with a summary older than its newest line. It does not list a hidden project. The batch writes one summary for each chosen project.

**Validation:** `pnpm -C app test server/ai-jobs.test.ts` and the gates.

### M6: Project page

**Scope:**

1. Route `/project?name=<project>` (a search parameter, so a name with a dot needs no server rule).
2. The page reads its project from `GET /api/ai/projects`. A name that is not in the list, or an item with `hidden: true`, shows `NotFoundView`. The API returns hidden projects (`projects.ts:399-408`), so the page checks `hidden` itself.
3. Sections, top to bottom:
   - Header: the alias or name, and the repository link.
   - Stat tiles from `overview_totals`: sessions, prompts, tool calls, fresh tokens, and the first and last activity.
   - Activity by day from `overview_daily`.
   - The 10 newest sessions from `sessions_list`, and a link to Sessions with the project filter.
   - The project summary (`ProjectSummary`).
   - The settings form: `SettingsForm` and `ProjectAiSettings` in the page, not in a dialog.
   - For an owner: the 20 newest AI calls of the project (`GET /api/ai/calls?project=`).
4. Each saved query gets every parameter that it declares: `project`, `group: 'project'` where declared, the range from 2000-01-01 to tomorrow, and `''` for each other filter. The page reads no URL filter, and `ignoresFilters` (`app/src/shell/nav.ts:88-95`) includes the page.
5. The Projects list: the project name links to the page. "Edit" keeps its dialog, as today. The Settings "Projects" card keeps its dialog.

**Success criteria:** each section shows data for the chosen project only, for all time. A URL filter (host, agent, range) does not change the page. A hidden project shows `NotFoundView`. The filter bar does not show on the page.

**Validation:** `pnpm -C app test` (a page test with a URL filter set) and the gates.

### M7: Port to the private copy

**Scope:**

1. The owner also runs a private copy of this app. It does not have milestone M5 of `settings-onboarding` (the AI jobs) yet. Port that milestone first, then M1 to M6, one PR for each, in order.
2. Change the collector names where the copies differ.
3. Each port PR stays a draft until the owner says to merge, because a merge there starts a release on the owner's server.

**Success criteria:** the checks of the private copy pass on each PR.

**Validation:** the same gate commands in the private copy.

## Pre-Implementation Verification

| Claim                                                                                                     | Probe                                                                                             |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `ChatMiddleware` has `onUsage`, `onFinish`, `onAbort`, `onError`                                          | `@tanstack/ai` 1.8.0 `dist/esm/activities/chat/middleware/types.d.ts:635-731`                     |
| `onFinish` holds only the last request. `onUsage` runs for each request and on the structured output path | `dist/esm/activities/chat/index.js:497-501`, `:710`, `:932`, `:961`, `:2497` (Advisor B, round 1) |
| `TokenUsage` has `promptTokens`, `completionTokens`, `totalTokens`, `cost?`                               | `@tanstack/ai-event-client` `dist/esm/index.d.ts:203-232`                                         |
| The sanitize default allows `details`, `summary`, `open`                                                  | `hast-util-sanitize` `lib/schema.js:117,130,159,196`                                              |
| `idb_hook_key` is valid ClickHouse SQL                                                                    | `clickhouse local` 26.3 with constants only (Advisor A, round 1)                                  |
| `idb.hooks` has every input of `idb_hook_key`                                                             | `stack/sql/099-hooks.sql:10-15`                                                                   |
| The title job writes each title once and only with no title in mode `missing`                             | `ai-jobs.ts:183-198`, `app/shared/ai-jobs.ts:111-115`                                             |
| The `agent` user can insert into `ai.*` and cannot create functions                                       | `stack/clickhouse/users.d/idb.xml` agent grants (Advisor A, round 1)                              |

## Behavior changes

| #   | Behavior and input                               | Today (file:line) → after                                                                                                                                                            | Consumers                                               | Data in flight                                                           | Reach                            | Proof                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Each AI call                                     | No record → one `ai.calls` row                                                                                                                                                       | AI calls page, M6 page                                  | None: new table                                                          | All installs                     | M1: ai-calls.test.ts "records each trigger"                                                                                                                                                                                                                                                    |
| 2   | Background work at the same time                 | Each job 2, hook route 2, no total (`ai-jobs.ts:59`, `hooks.ts:41`) → 2 work items in total                                                                                          | Jobs, hook routes, summary routes                       | Calls in progress at deploy finish in the old process                    | All installs                     | M1: "third item waits", "user item goes first", "a long wait does not time out"                                                                                                                                                                                                                |
| 3   | Ask reply                                        | Not listed → listed as running, no wait                                                                                                                                              | AI calls page                                           | None                                                                     | All installs                     | M1: "Ask does not wait", "sums the usage of each request"                                                                                                                                                                                                                                      |
| 4   | SQL read of `ai.calls`                           | n/a → refused                                                                                                                                                                        | Ask, SQL page                                           | None                                                                     | All installs                     | M1: sql-guard.test.ts case (Ask) and explorer/tests/api.mjs case (SQL page, `app.mjs:106-109`)                                                                                                                                                                                                 |
| 5   | Feature test                                     | None → `POST /api/ai/features/test`                                                                                                                                                  | Settings                                                | None                                                                     | Owners                           | M2: providers.test.ts cases                                                                                                                                                                                                                                                                    |
| 6   | Hook analysis job                                | Runs every 10 min where on (`ai-jobs.ts:439-462`) → never                                                                                                                            | Owners with the switch on                               | Versions not analyzed stay so until a click                              | Installs with `hook_analysis` on | M3: edit of ai-jobs.test.ts:420-500 to "runAiJobs calls no hook model"                                                                                                                                                                                                                         |
| 7   | Who can start a hook analysis                    | Any signed-in account, in projects with the switch on (`hooks.ts:428-433`) → an owner, for each hook with an active source that `reader` can see                                     | Hooks tab                                               | None                                                                     | Installs with other accounts     | M3: edit of hooks.test.ts:450-470 and ai-jobs.test.ts:640-680. The hidden-project 403 case (`ai-jobs.test.ts:612`) stays, and a non-owner 403 case is added                                                                                                                                    |
| 7a  | Hook facts sent to the model                     | One version: its matcher, and its sources in projects with the switch on (`hooks.ts:203-219`) → every version of the key: each matcher, and each active source that `reader` can see | Provider of the hook model                              | Old analyses of one version show for the whole key until "Analyze again" | All installs                     | M3: edit of ai-jobs.test.ts:561, and hooks.test.ts cases "the facts list every visible trigger rule of the key", "a hidden-only version adds no trigger rule", "an inactive version adds no trigger rule" and "2 handlers with other args get 2 keys". The `hooks` eval                        |
| 8   | Analysis of a version whose key has a done row   | New model call → stored row, no call                                                                                                                                                 | Hooks tab                                               | Old rows join by key at read time                                        | All installs                     | M3: hooks.test.ts "reuses the analysis of the key"                                                                                                                                                                                                                                             |
| 9   | Hooks tab cards                                  | One per run group, per tool with no command, and per version (`hooks-model.ts:202-279`) → one per key, in event and source groups                                                    | Hooks tab                                               | None: computed at read                                                   | All installs                     | M3: edit of hooks-model.test.ts:150 "one card per version", new case "no card per tool"                                                                                                                                                                                                        |
| 9c  | Run group that matches 2 hook keys               | One card lists both versions (`hooks-model.ts:213-226`) → one card lists both keys, and its runs count once                                                                          | Hooks tab                                               | None                                                                     | All installs                     | M3: hooks-model.test.ts case "a run group that matches 2 keys makes 1 card and counts once"                                                                                                                                                                                                    |
| 9a  | "Turn on hook analysis" notice                   | Shows when the project switch is off (`SessionHooks.tsx:382-413`, `:521-522`) → removed                                                                                              | Hooks tab                                               | None                                                                     | All installs                     | No test: a removed notice. Manual check                                                                                                                                                                                                                                                        |
| 9b  | Run of a source in another folder                | Own card with the other folder's analysis (`hooks-model.ts:215-221`) → card in the group of its source, with the note "Configured in another folder."                                | Hooks tab                                               | None                                                                     | All installs                     | M3: hooks-model.test.ts case "another folder keeps its key"                                                                                                                                                                                                                                    |
| 10  | Hook with no analysis                            | Text only (`SessionHooks.tsx:173-178`) → Analyze button for an owner                                                                                                                 | Hooks tab                                               | None                                                                     | All installs                     | No test: a button. Manual check in the dev server                                                                                                                                                                                                                                              |
| 11  | Hooks with no analysis                           | No list → Settings list and batch                                                                                                                                                    | Settings                                                | None                                                                     | Owners                           | M3: hooks.test.ts "pending lists each visible key once"                                                                                                                                                                                                                                        |
| 12a | Title job prompt                                 | `NOTES_SYSTEM_PROMPT` asks for a title and a summary (`ai-jobs.ts:92-96`) → a title-only prompt with the same title rules, copied word for word                                      | Session titles                                          | None                                                                     | Installs with titles on          | M4: ai-jobs.test.ts title job case. No eval: the title rules do not change                                                                                                                                                                                                                     |
| 12  | Session summary by the job                       | Written where `ai_summaries` is on (`ai-jobs.ts:183-198`) → never                                                                                                                    | Session page, sessions list                             | Old job summaries stay                                                   | Installs with summaries on       | M4: edit of ai-jobs.test.ts:376                                                                                                                                                                                                                                                                |
| 13  | Project AI settings screen                       | Shows the summary and hook switches (`ProjectAiSettings.tsx:125`, `:168-180`) → no such controls. The contract and the store do not change                                           | Projects dialog, Settings                               | Stored values stay                                                       | All installs                     | No test: a removed control. Manual check                                                                                                                                                                                                                                                       |
| 14  | Session summary on request                       | None → `POST /api/ai/sessions/<id>/summary`, owner only. Failure keeps the old note                                                                                                  | Session page                                            | None                                                                     | Owners                           | M4: ai-jobs.test.ts "writes one summary on request", "a failure keeps the old summary"                                                                                                                                                                                                         |
| 15  | Summary button with a summary model and an owner | Opens Ask (`SessionSummary.tsx:28-46`) → writes the summary                                                                                                                          | Session page                                            | None                                                                     | Owners                           | M4: SessionSummary test "uses the summary route when available"                                                                                                                                                                                                                                |
| 16  | Summary button for another account               | Opens Ask → opens Ask (no change)                                                                                                                                                    | Session page                                            | None                                                                     | Other accounts                   | M4: SessionSummary test "falls back to Ask"                                                                                                                                                                                                                                                    |
| 17a | Summary display                                  | 5-line clamp and "Saved <time>" (`SessionSummary.tsx:10`, `:60`) → 12-line clamp and "Written <time> by <model>"                                                                     | Session page                                            | Stored summaries, also from Ask, show up to 12 lines before "Read more"  | All installs                     | No test: layout and label. Manual check                                                                                                                                                                                                                                                        |
| 17  | Summary older than the newest activity           | No sign → notice, and "Refresh summary" for an owner                                                                                                                                 | Session page                                            | None                                                                     | All installs                     | M4: SessionSummary test "shows refresh when stale"                                                                                                                                                                                                                                             |
| 18  | Summary text shape                               | 1 line, 2 sentences, 400 chars; project 5 sentences, 1200 chars (`ai-jobs.ts:122-126`, `:572`) → Markdown bullets, 1500 and 2500 chars                                               | Session page, Projects list, sessions list snippet, Ask | Old summaries render the same                                            | All installs                     | M4: edit of ai-jobs.test.ts:53-66, and the eval                                                                                                                                                                                                                                                |
| 19  | `<details>` in a summary                         | Text (`safe-markdown.ts:77-88`) → disclosure in summaries only                                                                                                                       | Session page, project summary                           | None                                                                     | All installs                     | M4: markdown test "summary keeps details, transcript does not"                                                                                                                                                                                                                                 |
| 20  | A `<details>` block in a summary snippet         | Shows as text → removed by `idb_summary_text` and `idb_summary_md`                                                                                                                   | Sessions list, Home                                     | None                                                                     | All installs                     | M4: new `SUMMARY_TEXT_CASES` and `SUMMARY_MD_CASES` cases in scripts/stack.py                                                                                                                                                                                                                  |
| 20a | Session summaries in the project summary input   | Full text (`ai-jobs.ts:520-521`) → plain text cut to 400 chars                                                                                                                       | Project summary prompt                                  | None                                                                     | All installs                     | M4: ai-jobs.test.ts input case                                                                                                                                                                                                                                                                 |
| 20b | Session delete                                   | Removes `ai.*` rows of the session → also its `ai.calls` rows                                                                                                                        | Session delete                                          | None                                                                     | All installs                     | M1: session-delete test case                                                                                                                                                                                                                                                                   |
| 20c | Stop an AI call                                  | No way to stop a job, hook or summary call. Ask stops only its own reply → an owner can stop each waiting or running call, a batch, or all calls                                     | AI calls page, Settings, Hooks tab, Ask                 | A stopped call writes no result                                          | Owners                           | M1: ai-calls.test.ts cases "stop of a waiting item makes no call", "stop of a running item aborts chat()", "a stopped title item writes no attempt note", "a stopped hook item writes no ai.hook_analyses row and keeps the old analysis", "a stop does not stop the provider for the job run" |
| 21  | Project summary display                          | Plain `<p>` (`ProjectSummary.tsx:72-78`) → Markdown                                                                                                                                  | Projects list, dialog, page                             | Old plain summaries render the same                                      | All installs                     | M4: projects-model.test.ts `summaryLine` case. Render: manual check                                                                                                                                                                                                                            |
| 22  | Projects that need a summary                     | None → status and batch                                                                                                                                                              | Settings                                                | None                                                                     | Owners                           | M5: ai-jobs.test.ts status cases                                                                                                                                                                                                                                                               |
| 23  | Project page                                     | None → `/project?name=` with fixed parameters                                                                                                                                        | Projects list                                           | None                                                                     | All installs                     | M6: `project-page-model.test.ts`: `projectPageParams` takes no filter input                                                                                                                                                                                                                    |
| 24  | Projects list name                               | Text → link to the project page                                                                                                                                                      | Projects list                                           | None                                                                     | All installs                     | No test: a link. Manual check                                                                                                                                                                                                                                                                  |

## DO NOT CHANGE

- `hook_id` and `version_id` in `bin/idb` (`:1477-1479`). The analyses and the sources depend on them.
- The `ai.hook_analyses` schema and its order key. Old rows must keep their meaning.
- The `send_script_text` setting and its owner rule (`hooks.ts:313`).
- The existing hidden-project filters. M1 only adds one.
- The title rule: once for each session, only with no title in mode `missing` (`ai-jobs.ts:183-198`).
- Ask streaming. Ask never waits in the queue.
- `redactText` on each job input (`ai-jobs.ts:395-396`).
- The provider test before a save (`providers.ts:299-323`).
- `hook_analysis` and `ai_summaries` in the contract and in `app/server/projects.ts`, and their stored values.

## Evals

**Yes.** The premise of M4 is a claim about model output: the new prompt gives short plain Markdown with bullets.

- Scenario `summaries`: 4 invented sessions (small, medium, long with tool failures, a session with a secret-like string that redaction removes) and 2 invented projects, as fixtures in `app/server/evals/fixtures/`.
- Checks on each output: within 120 or 180 words, a first plain sentence, 1 to 6 top-level bullets, at most one `<details>` with an emoji in `<summary>`, no semicolons, no headings, no tables, an average sentence length of 20 words or fewer, and none of a short list of jargon words.
- Pass: every check passes on all 6 fixtures.
- The runner calls the model with the fixtures only. It reads and writes no install.
- Run strategy (owner, 2026-12-08): write the eval in M4. Run it live once, with the model of the "Session titles and summaries" feature, as the last check before the M4 PR leaves draft.
- Spec files record PASS or FAIL only.

**Yes, for M3 too.** The premise of row 7a is a claim about model output: with every trigger rule in the input, the analysis names each one.

- Scenario: the existing `hooks` eval (`pnpm -C app eval:hooks`, 11 cases with one trigger rule each) gets 1 new invented case: one script with 3 trigger rules: matcher `Bash` with `if` `Bash(git push*)`, matcher `Bash` with `if` `Bash(git commit*)`, and matcher `Edit|Write`.
- Check: a new field `HookEvalCase.expect.mentions` (`app/server/evals/hook-analysis-checks.ts:12`) holds one pattern for each trigger rule, and each pattern matches the purpose or the "what it does" text. The 11 existing cases keep passing.
- Run strategy: the same as M4 (one live run as the last check before the M3 PR leaves draft), with the model of the "Hook analysis" feature. The owner can change this.

## Rollback

- Each milestone is one PR. A revert undoes it.
- `ai.calls` and `idb_hook_key` stay after a revert. After a revert of M1, SQL can read the `ai.calls` rows again until their 90-day TTL, because the guard entries go too. Run `DROP TABLE ai.calls` by hand to remove them.
- The contract and the store keep `hook_analysis` and `ai_summaries` with no change, so a revert of M3 or M4 restores the old switches with the stored values.
- Summaries written in the new style stay. The old renderer shows the `<details>` tags as text.
