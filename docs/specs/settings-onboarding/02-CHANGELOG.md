# Changelog

One line for each decision, newest last.

## 2026-12-07

- Route: full `superspec` tier. The work has 5 milestones, a collector change, a schema change, access filters and a new background job. Process cap: at most 2 Advisor rounds. Only P0 and P1 findings block.
- The collector, not the database, decides what to ingest. Reason: the request says "won't automatically start ingesting". A filter after the insert still sends the lines. Rejected: ingest all and only hide unselected projects.
- A skipped file keeps its offset, and a folder turned on gets one full-history pass. Reason: the 14-day sweep would otherwise never send older history of a project turned on later.
- The collector reads its ingest rules from a definer view that calls `idb_project_of`. Reason: one copy of the project rule. Rejected: a Python copy of `idb_project_of`.
- Existing installs keep "ingest all". New installs start with discover only. (Changed in Advisor round 1: the decision is made once, with a marker.)
- When the rules query fails, the collector sends nothing new in that sweep. When the view does not exist (older server), it ingests all. Reason: a new install must not ingest everything because of one failed query.
- Hidden projects use ClickHouse user row filters in `idb.xml`, for `reader` and `agent`. Reason: one place covers pages, saved queries, ad-hoc SQL and Ask. Discovery test 4 proved the form on 26.11.5.8. Rejected: an exclude parameter in 33 saved queries, which misses ad-hoc SQL and Ask.
- Settings collapses hidden projects to their names only. Reason: a screen recording of Settings must not show their folders or repositories.
- Provider keys stay in SQLite in the app-state volume. Reason: `reader` and `agent` can read every ClickHouse table, so a key there would reach the Ask model.
- A model choice is a provider ID and a model ID, kept apart. Reason: OpenRouter model IDs contain `/`.
- 2 provider kinds: OpenAI-compatible and Anthropic-compatible, with presets. OpenRouter and CLIProxyAPI use the OpenAI-compatible kind, as they do today. Rejected for now: `@tanstack/ai-openrouter`, which needs `@tanstack/ai` 1.10 or later.
- Claude Code, Codex and ACP agents as the Ask backend move to "Later". Reason: they need `@tanstack/ai` 1.10 or 1.11, `@tanstack/ai-harness` 0.6 (before 1.0), a sandbox and persistence, and they replace the Ask tools.
- CLIProxyAPI: the server probes port 8317 on the host. Rejected: reading the CLIProxyAPI config file from the host disk.
- The `./intellagents ask` connection stays as the read-only provider `installer`.
- Icons: `@lobehub/icons`, imported one brand file at a time (`es/<Brand>/components/Mono`). Reason: `ModelIcon` and `modelMappings` pull every brand, and `Avatar` pulls `@lobehub/ui`. `modelVendor()` stays the one map from a model ID to a vendor.
- The model picker uses `<select>` with `appearance: base-select`. Reason: icons in options with no picker library. Firefox shows text.
- The setup dialog is a native `<dialog>` with `closedby="none"`. Reason: it holds unsaved input, and "Skip setup" needs a confirmation.
- First run: existing installs do not see the dialog. (Changed in Advisor round 1: `needsSetup` uses the marker, not an empty `idb.raw_lines`.)
- Titles default to `missing`. Reason: T3 Code already gives titles, and the request asks to title only sessions that need one.
- Hook analysis becomes a job for opted-in projects. The Hooks tab no longer starts it. Reason: the request asks for a per-project opt-in, and the tab trigger used the first catalog model for every project.
- Project summaries run on request only. A timed refresh moves to "Later".
- `PUT` and `DELETE /api/ai/projects` get an owner check in M3. Reason: the new columns control ingest and hiding, and today any signed-in account can change a project.
- Advisor round 1: REJECT with 2 P0, 2 P1, 7 P2 and 3 P3 findings. All P0 and P1 findings are accepted:
  - P0: Ask could change `ai.projects` with `execute_sql` as `agent`. Fix: the SQL guard refuses writes to `ai.projects` and `ai.project_summaries`. A REVOKE does not work, because the server writes as `agent`.
  - P0: `migrate` runs at each `up` and update, so the "existing install" rule would turn on "ingest all" again after the first ingest. Fix: decide once, with the marker `ingest-default` in `idb.backfills`.
  - P1: metadata, hook sources and media still shipped for every project, and they filled `idb.raw_lines` before the first sign-in. Fix: the folder rule covers them. `needsSetup` uses the marker and `setup_done_at`. OTel telemetry is listed as not covered.
  - P1: the request asks for a model for each project's titles and summaries. Fix: `ai_model_provider` and `ai_model` in `ai.projects`.
- Advisor round 1, P2 and P3 findings, accepted as text fixes with no new scope: discovery totals over all files; `ProjectStore.put` merges the stored row; the hide list adds `ai.notes`, `ai.tag_links` and `ai.project_summaries`, and `reader` and `agent` lose `idb.file_progress`; the M3 test covers reads through views; `ingest` gets INSERT on `idb.discovery_scans`; the hook job gives `startedByOwner` and maps global hooks to `*`; 4 rows added to "Behavior changes"; `setup_done_at` is in `install_settings`; provider keys use the connector encryption; no-key providers; `missing` covers every title source.
- Advisor round 2: REJECT. All 4 round-1 fixes are confirmed against the code. 2 new P1 findings, both accepted:
  - P1: on a new install, user, managed and plugin hooks (no folder) followed the `off` row `*` and never shipped. Fix: they ship when at least one folder on the computer is `on`.
  - P1: `./intellagents demo` is a new stack, so it would show no sessions. Fix: the demo's `*` row sets `ingest` to `on`, and each sweep sends its discovery rows before it reads the rules. The second part also removes the one-sweep delay for a new folder.
- Advisor round 2, P2 and P3 findings: `reader` and `agent` lose `SELECT` on `idb.ingest_rules`; 2 marker names, because `idb.backfills` has no value column; the `*` row is never `inherit`; T3 Code link rows follow the child session, and hook version rows ship only with a shipped source; a project's own model runs its jobs. The text check of the Ask SQL guard can be bypassed with a database rename, as for the thread tables today: moved to "Later".
- Gate: the process cap is 2 Advisor rounds, so no round 3 runs. The round-2 fixes are text changes that no Advisor re-checked.
- Project summaries move from `ai.projects` columns to `ai.project_summaries`. Reason: `ai.projects` is the source of the row filters, so it has no filter itself. A summary of a hidden project there would stay readable.
- Owner steering: open draft PRs in both repositories as soon as the spec passes review. The private repository ignores `docs/specs/` (`.gitignore:1`), so its draft PR tracks the port, and its copy of the spec stays in the private spec folder.
- Owner request: delete a session and all its data, for example after a secret leaked. Added as M6, with no dependency, and placed second in the build order.
- M6 deletes with `ALTER TABLE … DELETE` mutations and `mutations_sync = 2`. Reason: a mutation rewrites the data parts, so the text leaves the disk. Rejected: the lightweight `DELETE FROM`, which only marks rows and refuses `idb.links` (it has projections).
- M6 uses a new `curator` ClickHouse user that only the delete route uses. Reason: `agent` has no delete right on `idb`, and `default` accepts only local connections inside the database container. Rejected: a delete right for `agent`, which Ask uses.
- M6 writes `idb.deleted_sessions`, and the collector skips those sessions in each path. Reason: the transcript file still holds the secret, so `idb resend` or a full-history pass would send it again.
- M6 also deletes, by default, the Ask threads that name a deleted session ID. Reason: Ask can copy the secret into its answers. Limit: a thread that quoted the secret without the ID stays.
- M6 adversarial review, round 1: REJECT with 2 P0, 4 P1, 5 P2 and 1 P3 findings. All are accepted as spec fixes:
  - P0: telemetry rows also use `conversation.id` (Codex) and `agent_id` (a subagent). The delete covers all 3 keys.
  - P0: a resumed Claude session repeats the earlier lines in a new file with no link row. The dialog lists those copies, found by shared line `uuid`, with a switch.
  - P1: `ship_metadata`, `queue_media` and `ship_media` could send a deleted session again. They read the deleted list too.
  - P1: the order was wrong. The route writes `idb.deleted_sessions` first, deletes `idb.raw_lines` before the derived tables, and runs the deletes again after 2 minutes for rows that arrived during the first pass.
  - P1: `idb.workflow_events` is deleted by `workflow_id`, with `root_session_id` only when the root is in the set.
  - P1: `curator` reads the scope itself, with `SELECT` and no row filter, so hidden rows do not escape the delete. The test checks as `default`.
  - P2 and P3: descendants only, and `idb.links` rows by `parent_id` too; Ask rows by `thread_id`, and `ai.stream_chunks` by `run_id`; `system.query_log`, Ask-created tables and older collectors named in the dialog; the password in `compose.yaml` with the `:?` guard, and `curator` limited to the stack network; old parts stay on disk for `old_parts_lifetime`; the typed `delete` receipt is `intellagents:531`; `reconcile` skips deleted files.
- M6 adversarial review, round 2 (the last round): REJECT. All 6 round-1 fixes are confirmed. New findings, all accepted:
  - Likely P0, not proven in this repository: a Codex backtrack may fork earlier items into a new rollout file. Fix: the first build step tests it with a real fork. If confirmed, the route lists Codex copies by a shared `response_item` payload hash. Until then, the dialog names Codex forks in what stays.
  - P1: the collector had no failure rule for the deleted list. Fix: a failed read sends nothing in that sweep, a missing view sends as today, and the list is read again before each file when it is older than 60 s.
  - P2 and P3: skip by `session_id` and by file key, never by the shared keys `#meta` and `#link`; expand each chosen copy with the descendant walk; send the IDs as a typed parameter; a longer limit for each mutation, `system.mutations` after a timeout, and a stored `second_pass_at` that survives a restart; the Check searches every table in `idb`, `ai` and `otel`, and proves that a resumed file repeats the line `uuid`.
- Gate for M6: 2 rounds ran, the cap. The round-2 fixes are text changes that no reviewer checked again.
- M6 build, the Codex fork test: the open-source Codex code confirms the copy. A legacy fork (`codex fork`, `thread/fork` of a legacy thread, a subagent with forked context) writes a new rollout file with a new ID. It copies the earlier items with a new `timestamp` on each line, and it keeps the `session_meta` line of the source. Codex 2026-01 and later also names the source in `forked_from_id`. A paginated fork and `thread/revert` write a reference to the old file, not a copy.
- M6 finds a Codex copy by a `session_meta` line whose `payload.id` or `payload.forked_from_id` names an ID of the set. Rejected: the `response_item` payload hash. Reason: a fork can add an `id` to a copied item, so the hash changes, and the environment and instruction items of all sessions in one folder have the same hash. Limit: a fork of Codex 0.29 to 0.31 (2025-09) copied only `response_item` lines, so the delete does not find it.
- M6 puts the `curator` user in its own file, `stack/clickhouse/users.d/curator.xml`, which `compose.yaml` mounts as one more file. Reason: M3 changes `idb.xml` at the same time. `idb.xml` gets one grant only: `ingest` reads `idb.deleted_keys`.
- `curator` accepts the app container only (`<host>app</host>`). Reason: a program on the host reaches the published database port from an address of the stack network, so an address range of that network lets it in. A test on 26.11.5.8 refused a second container on the same network.
- `curator` also gets `SELECT` on `system.mutations`. Reason: ClickHouse 26.11.5.8 refuses that read with no grant.
- The collector also skips a line whose parent session or parent agent is deleted. Reason: a deleted session that keeps running writes subagent files with new IDs.
- A tombstone row keeps a file key only when every stored line of that file belongs to the set. Reason: a resumed file can also hold a session that stays.
- Each mutation has a time limit of 240 s. Reason: the `fetch` of Node.js stops at 300 s when no response header arrives.
- M6 review fixes (a fresh reviewer tested the branch on 26.11.5.8):
  - The Ask switch deletes only the `ai.notes` and `ai.tag_links` rows of a thread that belong to no session. Reason: Ask writes `thread_id` on the notes and tags that it puts on other sessions.
  - The Codex match also looks back: the `session_meta` lines of the Codex files of the set name their sources, and each source outside the set is a copy with its switch on. The parents of the set stay, because a subagent file also holds the `session_meta` line of its parent. The dialog names the session that a Pi fork or a T3 Code continuation continues.
  - Each delete of the route starts with a fixed condition that `system.mutations` keeps. A pass starts no delete on a table where such a delete is not done, and shows the table as pending. The second pass stops after 10 runs and keeps the tables that are not done in `not_done`. Reason: ClickHouse refuses inserts into a table at 1000 unfinished mutations.
  - The tombstone rows keep the chosen Ask threads, so the second pass deletes their rows again.
- M6 security review: the second pass no longer marks a delete done while a table is left. After 10 runs once a minute, it runs once an hour until the delete is done. The rule that starts no delete beside an unfinished delete of the route stays, so mutations do not pile up. A table where the delete did not start is "skipped", not "pending". Settings shows one line while a delete is not done. Reason: the deleted text could stay in a table, and only the app log said so.

## 2026-12-08

- M5 build: a job attempt is an `ai.notes` row with the fixed ID `job-title-<session>` or `job-summary-<session>`. A failed call writes the same row with `deleted = 1`, so no reader shows it and the job does not try the session again. Reason: no new table, and the M3 filter of `ai.notes` already covers the rows. A model whose provider does not answer costs no attempt: the run skips its sessions.
- M5 build: the AI settings of a project save through `PUT /api/ai/projects/<project>/ai`, with their own button in the edit dialog. Reason: the ticket form and its draft type stay as they are, and M4 changes the same PUT body.
- M5 build: a `*` row with `inherit` means the app defaults (`missing`, `off`, `off`), so `migrate` rewrites no row. The `*` row refuses `inherit` and a model. Project summaries use only the model of the feature "Project summaries".
- M5 build: the jobs read as `reader`, so a hidden project gets no new title, summary or hook analysis. A hook version is new when `ai.hook_analyses` has no row for it. The job takes at most 30 versions in each run, and does not try a failed analysis again. "Analyze again" on the Hooks tab still does.
- M5 build: `migrate` also applies the files numbered 100 and up (`[0-9][0-9][0-9]-*.sql`), for `101-ai-jobs.sql`. M4 needs the same glob for `100-discovery.sql`. The first job run comes 10 minutes after the app starts.
- M5 review fixes (a fresh reviewer read the branch):
  - P1: each model choice resolves before the candidate query. A project whose model does not resolve is `off` in that run, so its sessions do not take the 30 places of each run. The log gets 1 warning for each such model.
  - P1: the hook facts hold only the sources of projects with hook analysis on. Two projects with the same hook share one version, so the facts of one project held the folder of the other.
  - P2: a 429, a 5xx, a timeout, no answer, or a key or model that the provider refuses writes no attempt, and the run calls that provider no more. A 400 or an answer that does not parse or fit the schema still writes a failed attempt.
  - P2: the notes list of Saved and of the command palette leaves out the job notes (IDs that start with `job-`). The session page, the Sessions list and `idb.session_meta_preferred` still show them.
  - P2: `POST /api/ai/hooks/analyze` answers 403 when a version has no source in a project with hook analysis on. It reads the sources as `reader`, so a hidden project gives none.
  - P3: the hook job leaves out a version with no `idb.hooks` row, so such versions do not take the places of other versions in each run.
