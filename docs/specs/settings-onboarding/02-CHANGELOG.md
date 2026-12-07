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
