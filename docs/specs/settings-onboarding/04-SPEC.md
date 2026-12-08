# Spec: settings and onboarding

Status: draft for review. Discovery and receipts: [03-DISCOVERY.md](03-DISCOVERY.md). Decisions: [02-CHANGELOG.md](02-CHANGELOG.md).

## Goal

A new owner gets a short setup dialog at the first sign-in. The dialog connects a model (optional), shows the projects that the collector found, and stores only the projects that the owner chooses. After setup, Settings controls the same things: model providers, AI features, project aliases, hidden projects and the ingest choice of each project.

## Terms

| Term           | Meaning                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Discover       | The collector reads the first lines and the size of each transcript file. It sends folder facts, not transcript lines. |
| Ingest         | The collector sends the transcript lines of a project to the database.                                                 |
| Provider       | One model service with one base address and one key, for example CLIProxyAPI or OpenRouter.                            |
| Model choice   | A pair: provider ID and model ID. OpenRouter model IDs contain `/`, so the two parts stay separate.                    |
| AI feature     | Work that calls a model: Ask, session titles, session summaries, hook analysis and project summaries.                  |
| Hidden project | A project that no page, query or Ask answer shows. Its data stays stored, and the collector still ingests it.          |

## Non-goals

- Running Claude Code, Codex or an ACP agent as the Ask backend. See "Later".
- Deleting the stored data of a project. Ingest off stops new lines only.
- Updating the collector on other computers.
- Per-account provider lists. Providers belong to the install, and only the owner changes them.

## Milestones

Each milestone is one pull request. M1, M3 and M6 have no dependency. M4 needs M2 and M3. M5 needs M2 and M3.

| Milestone | Result                                                                          | Estimated size    |
| --------- | ------------------------------------------------------------------------------- | ----------------- |
| M1        | Model and provider icons from `@lobehub/icons`, on every model and agent mark   | about 300 lines   |
| M2        | Several providers, CLIProxyAPI detection, a model for each AI feature           | about 1,200 lines |
| M3        | Project alias, hidden projects, owner check on project changes                  | about 600 lines   |
| M4        | Discovery, ingest choice, first sign-in setup dialog                            | about 1,500 lines |
| M5        | Background AI jobs: titles, summaries, hook analysis, project summaries         | about 900 lines   |
| M6        | Delete a session and all its data, and keep the collector from sending it again | about 800 lines   |

The sizes include tests. They are estimates, not limits.

### M1: model icons

1. Add `@lobehub/icons` to `app/package.json`. Import each brand from its own file, for example `@lobehub/icons/es/Grok/components/Mono`. That file imports only `react` and the brand's `style.mjs`.
   - Do not import `ModelIcon`, `ProviderIcon`, `modelMappings` or any `Avatar`. They pull every brand or `@lobehub/ui`.
   - Tell pnpm to accept the missing `@lobehub/ui` peer for this package only.
2. Keep `modelVendor()` (`app/src/shell/agents/model-vendor.ts`) as the one map from a model ID to a vendor. Map each vendor to its brand component. Remove the copied SVG paths in `vendor-icons.ts`.
3. Show the vendor icon of the model:
   - in `HarnessMark` for each harness whose model is known and is not the harness's own vendor, not only for Pi,
   - in the model rows of `AgentLine`,
   - at the 3 call sites that pass no model today (`AgentLine.tsx:90`, `:104`, `ProjectsList.tsx:151`).
4. Unknown vendor: keep the current fallback mark.

Check: a Pi session and a Claude Code session that used `x-ai/grok-4` through OpenRouter both show the Grok icon. The bundle grows by the imported brands only (compare `pnpm -C app build` output before and after).

### M2: providers and models for each feature

**Store.** A new SQLite table `providers` in the app-state volume (next to `grants.sqlite`): `id`, `kind`, `name`, `base_url`, `key`, `created_at`, `updated_at`.

- `kind` is `openai-compatible` or `anthropic-compatible`.
- The key never goes to ClickHouse, a log or the browser. The API returns `hasKey` and the last 4 characters only.
- The store encrypts the key with the key file that already encrypts connector grants (`app/server/connector-store.ts:40-46`).
- A provider can have no key (a local model server, or CLIProxyAPI with no `api-keys`). Today the server refuses a connection with no key (`app/server/models.ts:28-32`). M2 allows it for providers from the store.
- The connection from `./intellagents ask` (`ASK_BASE_URL` and the key file) shows as the provider `installer`. The UI cannot edit it. Its row says "Change it with `./intellagents ask`". The command keeps working.

**Presets.** The "Add provider" dialog offers these choices:

| Preset                                 | Kind                 | Base address                | Key                                              |
| -------------------------------------- | -------------------- | --------------------------- | ------------------------------------------------ |
| CLIProxyAPI (uses your subscriptions)  | openai-compatible    | Detected                    | Optional                                         |
| OpenRouter                             | openai-compatible    | `https://openrouter.ai/api` | Required, with a link to the OpenRouter key page |
| Anthropic                              | anthropic-compatible | `https://api.anthropic.com` | Required                                         |
| OpenAI                                 | openai-compatible    | `https://api.openai.com`    | Required                                         |
| Local model server (Ollama, LM Studio) | openai-compatible    | `http://localhost:11434`    | None                                             |
| Other                                  | Either kind          | Typed                       | Optional                                         |

- `localhost`, `127.0.0.1` and `[::1]` become `host.docker.internal`, as `./intellagents ask` does.
- **CLIProxyAPI detection:** the server calls `GET http://host.docker.internal:8317/v1/models`. A 200 answer shows "Found CLIProxyAPI with N models" and a one-click "Use it". A 401 answer asks for the key that its config sets in `api-keys`. No answer shows "Not found on port 8317" and a field for another address.
- **Test:** each save first calls `GET {base}/v1/models`. An `anthropic-compatible` provider sends `x-api-key` and `anthropic-version`. A failed test shows the status and a fix, and saves nothing.

**Models.** `GET /api/ai/models` lists the models of every provider. Each item gets `providerId` and `providerName`. The adapter rule stays: `anthropic-compatible` always uses the Anthropic adapter. For `openai-compatible`, a catalog row with `owned_by: anthropic` uses the Anthropic adapter, as today (CLIProxyAPI serves both formats).

**AI features card.** A new Settings card, owner only, sets one model choice for each feature:

| Feature                                           | Default                                          |
| ------------------------------------------------- | ------------------------------------------------ |
| Ask (the default for accounts with no own choice) | The first available model                        |
| Session titles and summaries                      | None: the feature stays off until a model is set |
| Hook analysis                                     | None                                             |
| Project summaries                                 | None                                             |

- `defaultModel` in the Ask preferences changes from a string to a model choice. A stored string becomes `{ provider: 'installer', model: <string> }`.
- Hook analysis uses its assigned model. It no longer takes the first catalog model.
- A model picker is a `<select>` with `appearance: base-select`, grouped by provider, with the M1 icon in each option. Firefox shows the same select as text.

Check: add CLIProxyAPI and OpenRouter, pick a Grok model for Ask and a Claude model for hook analysis, and see each call use its own provider. The browser network log holds no key and no base address.

### M3: project alias and hidden projects

**Columns.** `ai.projects` gets `alias String DEFAULT ''` and `hidden UInt8 DEFAULT 0` (`ALTER TABLE … ADD COLUMN IF NOT EXISTS`).

**Alias.**

- The Projects edit dialog gets an "Alias" field. The app shows the alias wherever it shows the project name: lists, filters, chips, titles and the Ask context. A tooltip keeps the real name.
- Filters and URLs keep the real name. An alias changes display only.

**Hide.**

- The `reader` and `agent` users get row filters in `stack/clickhouse/users.d/idb.xml`. Discovery test 4 proved this form on ClickHouse 26.11.5.8.
  - `idb.parts`, `idb.usage`, `idb.agents`: `project NOT IN (SELECT project FROM ai.projects FINAL WHERE hidden = 1 AND deleted = 0)`.
  - `idb.raw_lines` and the M4 table `idb.discovered`: the same condition on `idb_project_of(repo, cwd)`.
  - `idb.hook_sources`: the same condition on `idb_project_of('', folder)`.
  - Tables keyed by session: `idb.session_meta`, `idb.hook_runs`, `idb.media`, `idb.attachments`, `ai.notes` and `ai.tag_links` on `session_id`, `idb.links` on `root_id`, `idb.workflow_events` on `root_session_id`, and `otel.otel_logs` on `LogAttributes['session.id']`. The condition is `NOT IN (SELECT session_id FROM idb.hidden_sessions)`. `idb.hidden_sessions` is a `SQL SECURITY DEFINER` view, so the filtered `reader` still gets the session IDs of hidden projects.
  - The M5 table `ai.project_summaries`: on `project`.
  - No filter: `idb.hooks` (hook definitions, with no session or folder) and `idb.blobs` (file contents by hash only).
  - `reader` and `agent` lose `SELECT` on `idb.file_progress`. It shows file paths, and no app or server code reads it. The `ingest` user keeps it.
  - The `default` user (migrate and the materialized views) and the `ingest` user get no filter.
  - The builder lists every table and view in `idb`, `ai` and `otel` that holds project data, and the M3 test covers each one.
  - **Limit:** `ai.projects` is the source of the filters, so it has no filter. Ad-hoc SQL on `ai.projects` still shows the name and alias of a hidden project, but no session, folder or content.
- `ai.projects` is the source of every filter, so Ask must not change it. `app/server/sql-guard.ts` refuses each Ask statement that names `ai.projects` or `ai.project_summaries` and does more than read, with the method of `threadTables` (`app/server/sql-guard.ts:71`, `:184`). A REVOKE on `agent` does not work, because the server writes `ai.projects` as `agent` (`app/server/projects.ts:320`).
- `ProjectStore.put` merges the stored row before the insert, so an edit of one field keeps the other columns (`app/server/projects.ts:314-322` inserts the input only).
- Settings shows a "Projects" card. Each project has a "Hide" switch. Hidden projects collapse into one "N hidden projects" line, with the name only, so a screen recording of Settings shows no folder or repository.
- While a project is hidden, the app shell shows "N projects are hidden. Show them" with a link to Settings.
- A direct link to a session of a hidden project shows "This session belongs to a hidden project."

**Owner check.** `PUT` and `DELETE /api/ai/projects/<project>` answer 403 when the account is not the owner. This fixes the gap at `app/server/rest.ts:66-76`.

Check: hide a project, then search for one of its prompts on the Search page, on the SQL page and in Ask. No result shows. Reads through the `idb.<name>_mv` tables, `merge('idb', …)` and the views also show no row. Unhide it, and the same searches find it without a restart.

### M4: discovery, ingest choice and setup

**Collector, discover.** Each sweep sends one row per folder and harness to a new table `idb.discovered`: `host`, `harness`, `cwd`, `repo`, `files`, `bytes`, `first_ts`, `last_ts`, `scanned_at` (`ReplacingMergeTree(scanned_at)`, ordered by `host, harness, cwd`).

- Each sweep checks the size and time of all transcript files, not only the files of the last 14 days. Each new row replaces the totals, so the totals must cover all files.
- The collector reads the first lines of a file only once, to get `cwd`. It keeps `cwd` for each file in its local state.
- A row in `idb.discovery_scans` (`host`, `started_at`, `done_at`, `files_total`, `files_seen`) gives the progress of each computer's scan.
- The `ingest` user gets `INSERT` on `idb.discovered` and `idb.discovery_scans`.

**Ingest choice.** `ai.projects` gets `ingest Enum8('inherit' = 0, 'on' = 1, 'off' = 2)`.

- The row `*` holds the switch "Ingest all discovered projects and sessions". It is always `on` or `off`, never `inherit`. A project row with `inherit` follows it. `on` and `off` override it.
- A `SQL SECURITY DEFINER` view `idb.ingest_rules` gives `host`, `cwd`, `repo`, `project` and the resolved `ingest` for each discovered folder. It uses `idb_project_of`, so the collector does not copy the project rule. The `ingest` user gets `SELECT` on it. `reader` and `agent` lose `SELECT` on it, because it shows the folders of hidden projects.
- Each sweep runs in this order: discover, send the discovery rows, read this host's rules, then ship. A new folder therefore gets its rule in the same sweep.
- The collector ships by the rules:
  - It sends the lines of a file only when the file's folder resolves to `on`.
  - The same rule covers the other items of a sweep (`bin/idb:2266-2283`). Session metadata (T3 Code, Claude Desktop, Antigravity) and media follow the folder of their session. A T3 Code link row follows its child session. Hook sources follow their `folder`.
  - Hook sources with no folder (user, managed and plugin hooks, `bin/idb:1093-1129`) ship when at least one folder on the computer resolves to `on`.
  - A hook version row ships only when at least one of its sources ships, because it holds the script text.
  - It does not move the offset of a skipped file. A project turned on later therefore sends its full history.
  - A folder that becomes `on` gets one full-history pass, also when its files are older than 14 days. The collector stores the folders of the last sweep to see the change.
- **Failure rule:** when the server says the view does not exist (an older server), the collector ingests all, as today. When the query fails for another reason, the collector sends no new file in that sweep and tries again in the next sweep.
- **One-time default.** The first `migrate` run that adds the `ingest` column decides the default once, and writes one marker row in `idb.backfills` (the one-time pattern of `stack/sql/001-schema.sql:124`, used by `scripts/history.py:201-206`). The table holds only `name` and `done_at`, so the marker name holds the result:
  - When `idb.raw_lines` has rows (an existing install), the `*` row becomes `on`, and the marker is `ingest-default-existing`. Nothing changes for that install.
  - Otherwise (a new install), the `*` row becomes `off`, and the marker is `ingest-default-new`. The first sweeps only discover.
  - A later `migrate` sees either marker and changes nothing. `migrate` runs at each `up` and each update (`intellagents:275`, `:513-524`), so without the marker an update would turn on "ingest all".
- **Demo.** `./intellagents demo` writes its own `*` row (`intellagents:419-420`). That row sets `ingest` to `on`, so the demo shows its invented history at once.
- Turning a project off stops new lines. Its stored lines stay.
- **Not covered:** Claude Code and Codex send OTel telemetry straight to the ingest service, not through the collector. The ingest choice does not stop it. Hidden projects still hide those rows (M3). The setup step 2 says so, next to the telemetry setting.

**Setup dialog.** The server answers `GET /api/setup` with `needsSetup`: true when the account is the owner, the marker `ingest-default-new` exists, and `setup_done_at` is not set. `setup_done_at` is stored in a new `install_settings` table in the app-state SQLite. The app then opens the dialog. Settings has "Open setup" to run it again.

The dialog is a native `<dialog>` opened with `showModal()`, with `closedby="none"`, a step list, and "Back", "Next" and "Skip setup" buttons. The steps:

1. **Connect a model (optional).** The M2 presets, with CLIProxyAPI detection first. "Skip this step" is always there.
2. **Choose projects.** The list grows while the scan runs, with a native `<progress>` for each computer. On top: the switch "Ingest all discovered projects and sessions". Each project row shows:
   - the name, an inline "Alias" field and an "Ingest" switch,
   - the harness icons and session file count of each harness,
   - the computers and the number of folders on each one,
   - the git repository, when one exists,
   - the last activity and the total size.
3. **AI features (optional).** The M2 feature models, and the defaults for the M5 jobs. Without a provider, this step says "Connect a model first" and offers "Back".
4. **Done.** "Ingesting N projects. New sessions arrive within a minute." Settings holds every choice.

"Skip setup" asks for one confirmation: "Nothing is stored until you choose projects in Settings." The dialog writes `setup_done_at` when it closes after step 4 or after the confirmation.

**Settings after setup.** The M3 "Projects" card becomes the discovery list: the same rows as step 2, with the ingest switch, the alias, the hide switch and an "Edit" button that opens the Projects edit dialog.

Check: on a new install with invented history (`scripts/demo/make-demo-home.py`), the first sweeps fill `idb.discovered` and leave `idb.raw_lines` empty. Turning on one project sends its full history within 2 sweeps. Another project stays empty.

### M5: AI jobs

One job runner in the app server checks for work every 10 minutes. Each job uses the model of its feature (M2). A project's own `ai_model` comes first for its titles and summaries. A job with no model, from the project or the feature, does not run.

**Per-project settings.** `ai.projects` gets these columns. The row `*` holds the defaults. The Projects edit dialog shows them.

| Column                          | Values                                                                                                  | `*` default |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------- |
| `ai_titles`                     | `inherit`, `off`, `missing`, `all`                                                                      | `missing`   |
| `ai_summaries`                  | `inherit`, `off`, `on`                                                                                  | `off`       |
| `ai_model_provider`, `ai_model` | A model choice for the titles and summaries of this project. Empty means the model of the feature (M2). | Empty       |
| `hook_analysis`                 | `inherit`, `off`, `on`                                                                                  | `off`       |

**Titles and summaries.**

- Candidates: top-level sessions of a project with titles or summaries on, with no new line for 30 minutes, and no earlier attempt.
- `missing` skips a session that has a title from any source (Ask, T3 Code, Claude Desktop, Antigravity or another). `all` also titles those sessions. The title order of `idb.session_meta_preferred` stays: `ai`, then `t3-code`, then the others.
- Input: the first user prompts and the last answer, cut to a fixed budget. Output: a title of 80 characters or fewer and a summary of 1 or 2 short sentences in ASD-STE100. The job writes them as `ai.notes` of kind `title` and `summary`.
- Limits: at most 30 sessions in each run. When a project is turned on, the job takes only sessions of the last 7 days.

**Hook analysis.**

- The job analyzes each new hook version of a project with hook analysis on. It uses the existing `analyzeHookVersions` (`app/server/hooks.ts:246`).
  - A hook source's `folder` gives its project. A global hook (no folder) follows the `*` row.
  - The job passes `startedByOwner` as the owner's setting "Send hook script text to the model". `analyzeHookVersions` sends script text only when that value is true (`app/server/hooks.ts:246-261`).
- The Hooks tab of a project with hook analysis off shows "Hook analysis is off for this project" and, for the owner, a button that turns it on.
- The Hooks tab no longer starts an analysis by itself. Today it does, for any project (`SessionHooks.tsx:65-133`).

**Project summaries.**

- "Write summary" in the Projects edit dialog and on each Settings project row runs one call. The input is the project's facts (harnesses, computers, repository, activity) and its recent session titles and summaries.
- The result is 3 to 5 sentences in ASD-STE100. It goes into a new table `ai.project_summaries` (`project`, `summary`, `model`, `created_at`). The M3 row filter covers it, and the Ask SQL guard refuses writes to it. The Projects page and the Settings project list show the newest summary.
- A project with no ingested sessions has no summary.

Check: with a cheap model on CLIProxyAPI, turn on titles for one project. Within 2 runs, its untitled sessions get titles. Its T3 Code sessions keep their T3 Code titles.

### M6: delete a session

The owner can delete a session and all its stored data, for example after a secret leaked into a transcript. A delete cannot be undone.

**The ID set.** The opened session and its descendants only: subagent, delegated and continued sessions, and Workflow runs (`wf_` IDs), found through `idb.links` from the opened node downward. Parent sessions are not in the set.

**Copies outside the set.** The dialog lists them, each with a switch that is on by default:

- **Resumed Claude sessions.** A resumed session writes a new file that repeats the earlier lines (`stack/sql/090-views.sql:2`), and no `idb.links` row joins the two (`stack/sql/mv/links.sql:20-37`). The route finds each session outside the set that shares a Claude line `uuid` with the set, through the `part_uid` prefix (`stack/sql/mv/parts.sql:36`).
- **Ask threads** whose messages name an ID of the set. Ask could have copied the secret into its answers.
- **Codex forks.** A legacy Codex fork writes a new rollout file with a new ID that repeats the earlier items, and the `session_meta` line of the source (open-source Codex code, see [02-CHANGELOG.md](02-CHANGELOG.md)). The Codex `part_uid` is `file_key:offset`, so it cannot find such a copy (`stack/sql/mv/parts.sql:36`). The route lists each Codex session outside the set with a `session_meta` line whose `payload.id` or `payload.forked_from_id` names an ID of the set.

The route expands each chosen copy with the same descendant walk as the set. When a copy shares a Workflow run with a session that is not chosen, the dialog shows it.

**Scope of a delete.**

| Table                                                                                                                                                     | Key                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `idb.raw_lines`, `idb.parts`, `idb.usage`, `idb.agents`, `idb.session_meta`, `idb.hook_runs`, `idb.media`, `idb.attachments`                              | `session_id`                                                                                                                                                       |
| `idb.links`                                                                                                                                               | `child_id`, `parent_id` or `root_id`                                                                                                                               |
| `idb.workflow_events`                                                                                                                                     | `workflow_id`, and `root_session_id` when the root session is in the set (`stack/sql/mv/workflow_events.sql:5`)                                                    |
| `ai.notes`, `ai.tag_links`                                                                                                                                | `session_id`                                                                                                                                                       |
| `otel.otel_logs`                                                                                                                                          | `LogAttributes['session.id']` or `LogAttributes['conversation.id']` (Codex), and `LogAttributes['agent_id']` for a subagent (`scripts/demo/make-demo-home.py:299`) |
| `idb.blobs`                                                                                                                                               | Each hash that only the deleted attachments use                                                                                                                    |
| With the Ask switch: `ai.threads`, `ai.messages`, `ai.stream_runs`, and the `ai.notes` and `ai.tag_links` rows of those threads that belong to no session | `thread_id`                                                                                                                                                        |
| With the Ask switch: `ai.stream_chunks`                                                                                                                   | `run_id` of the deleted `ai.stream_runs` rows (`stack/sql/097-ask-streams.sql:7-9`)                                                                                |

**The `curator` user.**

- A new ClickHouse user with the password `IDB_CURATOR_PASSWORD`, a seventh password. `ensure()` adds it to `.env` (`intellagents:47-48`). `compose.yaml` passes it to the db and app services with the `:?` guard, as for the other passwords.
- Grants: `SELECT` and `ALTER DELETE` on `idb.*`, `otel.*` and `ai.*`, `INSERT` on `idb.deleted_sessions`, and `SELECT` on `system.mutations`. It has no row filter, so the scope reads also see hidden projects (M3).
- Its networks are the app container of the stack only (`<host>app</host>`), not `::/0`. The user is in its own file, `stack/clickhouse/users.d/curator.xml`.
- Only the delete route uses it. The `agent` user keeps no delete right on `idb`.

**Order of the route.**

1. Read the ID set and the copies as `curator`.
2. Write each session to `idb.deleted_sessions` (`session_id`, `host`, `file_key`, `deleted_at`, no content). From now on the collector skips it.
3. Delete from `idb.raw_lines` first, then from the derived tables, then from `ai` and `otel`. Each delete is `ALTER TABLE <table> DELETE WHERE <key> IN {ids:Array(String)} SETTINGS mutations_sync = 2`. The IDs go as a typed parameter (`app/server/clickhouse.ts:145`), never as SQL text, because they come from transcript lines. Do not use the lightweight `DELETE FROM`: it only marks rows, and it refuses `idb.links`, which has projections (`stack/sql/001-schema.sql:103-104`).
4. After 2 minutes, run the same deletes again. A mutation changes only the parts that exist when it starts, so the second pass removes lines that a sweep or a running `rebuild` (`scripts/stack.py:586-594`) wrote during the first pass.

A mutation on a large `idb.raw_lines` can take longer than the app's ClickHouse time limit of 130 s (`app/server/constants.ts:50`). The route therefore gives each mutation its own longer limit. After a timeout, it goes on with the next table and shows the tables that are not done yet, from `system.mutations`. `idb.deleted_sessions` also holds `second_pass_at`. The server runs each due second pass at start and once a minute, so a restart during the wait does not skip it.

When the route answers, the rows are gone from every query. ClickHouse removes the old data parts from disk after `old_parts_lifetime` (480 s by default).

**The collector must not send it again.** The transcript file on the computer still holds the lines. A `SQL SECURITY DEFINER` view gives the `ingest` user the deleted session IDs and file keys of its host.

- The collector skips a row when its `session_id` or its file key is in the list. One session can have 2 file keys after a worktree rename (`queries/session_turns.sql:3`). The list never holds the shared keys `#meta` and `#link` (`bin/idb:777-782`), because a skip on them would stop all T3 Code metadata of that computer.
- **Failure rule:** when the read fails, the collector sends no transcript, metadata or media in that sweep. When the view does not exist (an older server), it sends as today.
- The collector reads the list again before each file when its last read is older than 60 s, so a long full-history pass sees a new delete.

The collector checks the list in each path that sends data:

- the normal sweep, a full-history pass, `idb resend` (`bin/idb:2518`) and `reconcile --fix`,
- `ship_metadata`, which sends meta and link rows again when a record changes or after `resend --all` (`bin/idb:742-790`, `:2538`),
- `queue_media` and `ship_media` (`bin/idb:1479`, `:2110`). Queued media of a deleted session is marked as given up.

`idb reconcile` does not report the files of a deleted session as gaps.

**UI.**

- The session page gets "Delete session" in its menu, for the owner only.
- A native `<dialog>` lists what goes: the number of lines and sessions in the set, the notes, tags and media files, and the 2 lists of copies with their switches.
- The owner types `delete` to confirm, as `./intellagents` does for its reset (`intellagents:531`).
- After the delete, the dialog says what stays outside the reach of the delete:
  - the transcript files on each computer, with their paths, so the owner can remove the secret there,
  - any backup made before the delete,
  - `system.query_log`, which keeps the text of earlier queries for 30 days (`stack/clickhouse/config.d/idb.xml:6`), so an earlier search for the secret stays there until then,
  - tables that Ask created in its own databases, and Ask threads that quoted the secret without a session ID,
  - a collector older than this version on another computer: `resend`, `reconcile --fix` or a shorter file there can send the lines again.
- The app then goes to the Sessions page and clears its cached queries.

Check: invent a session with a fake secret, resume it once, and ask Ask about it. The test proves that the resumed file repeats the line `uuid`. Delete the session with its copies and threads. As `default`, no table in `idb`, `ai` or `otel` holds a row with the secret. Run `idb resend --all` and a sweep: the secret does not come back. Repeat with a Codex session for its telemetry rows.

## Behavior changes

| Area                                         | Before                                                                               | After                                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| First sign-in, new install                   | Goes to Home                                                                         | Opens the setup dialog                                                                                                                                |
| Collector, new install                       | Ingests all history at once                                                          | Discovers only, until the owner chooses projects                                                                                                      |
| Collector, existing install                  | Ingests all                                                                          | Ingests all (the `*` row is `on`)                                                                                                                     |
| Ask connection                               | One provider from `./intellagents ask`                                               | That provider plus any providers added in Settings                                                                                                    |
| Hook analysis                                | Starts when someone opens a Hooks tab, for any project, with the first catalog model | Runs as a job for opted-in projects only, with its assigned model                                                                                     |
| Session titles                               | Only when a user asks Ask                                                            | Also by the job, for opted-in projects                                                                                                                |
| Project changes                              | Any signed-in account                                                                | The owner only. Ask cannot change `ai.projects` or `ai.project_summaries`.                                                                            |
| Model icons                                  | Only Pi sessions use the model vendor icon                                           | Each model and agent mark                                                                                                                             |
| Collector on another computer, older version | Ingests all                                                                          | Still ingests all: it ignores the ingest choices until it is updated                                                                                  |
| Rules query fails                            | Not possible                                                                         | The collector sends no new file in that sweep                                                                                                         |
| User, managed and plugin hooks, new install  | Shipped                                                                              | Shipped when at least one project on that computer is ingested                                                                                        |
| OTel telemetry of Claude Code and Codex      | Stored for all projects                                                              | Still stored for all projects. Hidden projects hide it.                                                                                               |
| Session delete                               | Not possible                                                                         | The owner deletes a session, its descendants and, optionally, its resumed copies and the Ask threads that name it. The collector skips it after that. |
| `.env`                                       | 6 passwords                                                                          | 7 passwords (`IDB_CURATOR_PASSWORD`)                                                                                                                  |

## Do not change

- The key of a provider never reaches ClickHouse, a log or the browser.
- Hiding a project deletes nothing and does not stop its ingest.
- The `default` user sees every row. Migrations and materialized views keep working with hidden projects.
- `./intellagents ask` keeps working.
- The title order `ai`, then `t3-code`, then the others, stays.
- A session delete never deletes or changes a transcript file on a computer.
- Only the owner can delete. Ask cannot delete a session.

## Tests

- M1: unit tests for the vendor map and the mark choice for each harness.
- M2: provider store tests (no key in any API answer), adapter choice tests, detection with a fake server on 200, 401 and no answer, and the `defaultModel` migration.
- M3: a ClickHouse test (the throwaway test server of `tests/`) that hides a project and checks `reader` and `agent` on each filtered table, and the `default` user on one. A route test for the 403.
- M4: collector tests with invented history: discover only, turn one folder on, the full-history pass, the failure rule. An app test for `needsSetup`.
- M5: job tests with a fake model: candidate rules, `missing` against `all`, limits, and the hook opt-in.
- M6: a ClickHouse test that deletes a session tree with a resumed copy, a Codex session and an Ask thread, then checks each table in the scope table as `default` for zero rows. A collector test: the sweep, a full-history pass, `resend --all`, `ship_metadata` and `ship_media` skip a deleted session. A route test for the 403, the typed confirmation and the order of steps.

## Rollback

- Each milestone reverts as one pull request.
- New columns and tables are additive. An older server ignores them.
- M3: removing the row filters from `idb.xml` shows hidden projects again.
- M4: set the `*` row to `on`, and every collector ingests all, as today.
- M6: a revert removes the delete button. Deleted data does not come back. After a revert, the collector no longer reads the deleted list, so `resend` can send a deleted session again.

## Later

- Claude Code, Codex or ACP agents as the Ask backend (`@tanstack/ai-claude-code`, `-codex`, `-acp`). They need `@tanstack/ai` 1.10 or later (the app has 1.8.0), `@tanstack/ai-harness` 0.6, a sandbox and persistence, and they replace the Ask tools.
- `@tanstack/ai-openrouter` for OpenRouter-only options. OpenRouter works through the OpenAI adapter today.
- A timed refresh of project summaries.
- "Delete the stored data of this project".
- A stronger Ask SQL guard. It checks statement text, so a user-approved `RENAME DATABASE` can bypass it. The thread tables have the same limit today.
