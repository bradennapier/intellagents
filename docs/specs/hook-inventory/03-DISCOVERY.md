# hook-inventory — Discovery

Checkout: worktree of branch `feat/hook-inventory`, HEAD `a41324a`. Freshness gate: `git merge-base --is-ancestor origin/main HEAD` exit 0 (2026-11-28).
Routing: full `/superspec` (parent brief and `00-INITIAL_PROMPT.md` standing context: new tables, AI behavior, more than one milestone). No downgrade question.

## 1. Real hook data on this computer (counts only, no values)

Scripts in a scratch folder read the owner's files read-only and print key names and counts only.

### Claude Code transcripts (`hook_shape.py`, `hookname.py`, `success_shape.py`, `pairing.py`)

- 1,572 transcript files, 507 hook attachment records.
- Kinds: `hook_additional_context` 318, `hook_non_blocking_error` 143, `hook_success` 35, `hook_system_message` 11.
- Events: PostToolUse 270, Stop 157, UserPromptSubmit 61, SessionStart 19.
- Keys per kind:
  - `hook_success` and `hook_non_blocking_error`: `command`, `durationMs`, `exitCode`, `hookEvent`, `hookName`, `stdout`, `stderr`, `toolUseID` (and `content` for success).
  - `hook_additional_context` and `hook_system_message`: NO `command`, no duration, no exit code. Only `content`, `hookEvent`, `hookName`, `toolUseID` (4 records also have `hookKinds`).
- So 329 of 507 records do not name the command.
- `hookName` values of commandless records: `tool.call` 239, `UserPromptSubmit` 59, `PostToolUse:Write` 13, `SessionStart` 6, and others. The name does not always equal `<event>:<matcher>`.
- Every recorded `hook_success` has output: Stop 15, PostToolUse 14, SessionStart 6, all with output and exit code 0. A quiet successful run leaves no record. Evidence: the collector Stop hooks run after every reply, but only failures (exit 127) were recorded.
  - Consequence: "no recorded run" does not mean "did not run". The screen must say "no recorded run".
- Commandless records that share `toolUseID` and event with a record that has a command, in the same file: 19 groups. 304 commandless groups stand alone.
- Transcript commands against config commands: 29 transcript commands are equal to a configured command, and each of them holds `$` (for example `$CLAUDE_PROJECT_DIR/...`). So Claude Code records the configured command text, not the expanded text. 149 differ: 143 are the collector failures of an earlier private collector path, the rest are hooks that are not in the current config. No recorded command holds a plugin path, so the form of plugin hook commands in transcripts is not proven.

### Codex (`codex_shape.py`, `codex_shape2.py`, `codex_shape3.py`)

- `~/.codex/config.toml` has a `[hooks]` table with only `state` (3 keys of the form `<path to hooks.json>:<snake_case event>:<group>:<handler>`, each value `{trusted_hash}`).
- `~/.codex/hooks.json` exists: 1 SessionStart group, 1 command handler.
- 791 Codex session files (328 `.jsonl`, 463 `.zst`): no record type with `hook` in its name. `event_msg` types: `item_completed`, `token_count`, `thread_settings_applied`, `task_started`, `task_complete`, `turn_aborted`. `CommandExecution.source` is only `unified_exec_startup`.
- Conclusion: Codex session files hold no hook runs. Codex hooks can come only from config.

### Config sources (`join_check.py`, `plugins_shape.py`)

| Source                                         | Files            | Handlers    | Notes                                                                                                                 |
| ---------------------------------------------- | ---------------- | ----------- | --------------------------------------------------------------------------------------------------------------------- |
| `~/.claude/settings.json`                      | 1                | 5 command   | Stop 2, SessionEnd 2, SessionStart 1. 1 with matcher.                                                                 |
| Project `.claude/settings*.json`               | 24               | 178 command | 12 events. Every command holds `$` (`$CLAUDE_PROJECT_DIR`). Keys: `async`, `timeout`.                                 |
| Plugin `hooks/hooks.json` (whole plugin cache) | 30               | 165 command | 134 with matcher. Keys include `args`, `if`, `asyncRewake`, `rewakeMessage`.                                          |
| Enabled plugins with `hooks/hooks.json`        | 11 of 22 enabled | —           | `installed_plugins.json` → `plugins[key][].installPath` (under `plugins/cache/`). No `plugin.json` has a `hooks` key. |
| `~/.codex/hooks.json`                          | 1                | 1 command   | —                                                                                                                     |
| Managed settings                               | 0                | —           | `/etc/claude-code/managed-settings.json` absent.                                                                      |

- Collector state (`~/.local/state/intellagents/offsets.sqlite3`, table `files`, ctx `cwd`): 2,259 files with a `cwd`, 367 distinct (agent, cwd) pairs, 331 folders exist, 11 Claude folders have `.claude/settings*.json`, 2 Codex folders have `.codex/hooks.json`.

### Official docs (2026-11-28)

- Claude Code hooks (code.claude.com/docs/en/hooks): sources `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`, managed policy settings, plugin `hooks/hooks.json` (when the plugin is enabled), skill and subagent frontmatter. Handler types `command`, `http`, `mcp_tool`, `prompt`, `agent`. `${CLAUDE_PROJECT_DIR}` and `${CLAUDE_PLUGIN_ROOT}` placeholders. 34 events.
- Claude Code events (34, 2026-11-28): SessionStart, Setup, SessionEnd, UserPromptSubmit, UserPromptExpansion, PreSkillShellCommand, PreToolUse, PermissionRequest, PermissionDenied, PostToolUse, PostToolUseFailure, PostToolBatch, Stop, StopFailure, Notification, MessageDisplay, SubagentStart, SubagentStop, TaskCreated, TaskCompleted, TeammateIdle, InstructionsLoaded, ConfigChange, CwdChanged, DirectoryAdded, FileChanged, WorktreeCreate, WorktreeRemove, PreCompact, PostCompact, PreModelSwitch, PostModelSwitch, Elicitation, ElicitationResult.
- Codex events (14, 2026-11-28): SessionStart, SessionEnd, SubagentStart, SubagentStop, UserPromptSubmit, PreToolUse, PermissionRequest, PostToolUse, PreModelRequest, PostModelRequest, PreCompact, PostCompact, Stop, Interrupt.
- Codex hooks (learn.chatgpt.com/docs/hooks): `/etc/codex/hooks.json`, `$CODEX_HOME/hooks.json`, trusted project `.codex/hooks.json` (project root down to cwd), inline `[hooks]` in each layer's `config.toml`, plugin `hooks/hooks.json` or `.codex-plugin/plugin.json` `hooks`. `command` and `mcp_tool` run. The page does not say that Codex records hook runs.

## 2. Code receipts

### Transcript hook parts (keep as is)

- `stack/sql/mv/parts.sql:8` reads `attachment.command`. `:10` keeps only the launcher (`hook_launcher`), because "The other command arguments can contain secrets" (`:9`).
- `:14` `collector_hook`: the whole-command RE2 match of the two collector hooks. `:65` a hook part only when `NOT collector_hook`.
- `:66-71` the hook part: `tool_name` = event, `tool_call_id` = `toolUseID`, `tool_input` = JSON map `name, source, kind, launcher, clientVersion, durationMs, exitCode`. No command.
- `app/src/views/session/reader/hook-event.ts:23-59` reads that map for the transcript card.
- `scripts/stack.py:357-367` `backfill_hooks` inserts missing hook parts from `raw_lines`.

### Raw lines and metadata rows

- `stack/sql/001-schema.sql:47-55` `idb.raw_lines`, `ReplacingMergeTree(ingested_at) ORDER BY (host, file_key, offset)`.
- `bin/idb:683-723` `ship_metadata`: harness `meta` or `link` rows, `file_key = <source path>#meta`, `offset` = first 8 bytes of sha256 of the record key, a digest per record key in the state table `meta` (`bin/idb:476`), sent only when the digest changes.
- Consumers of harness `meta`: `stack/sql/094-session-meta.sql:14-16` (`session_meta_mv`, needs a `session_id` key in the line). `parts.sql:28`, `usage.sql:18`, `agents.sql:5` exclude `meta` and `link`. `media.sql:15` reads only `claude-code` and `codex`. `links.sql:15-31` and `workflow_events.sql:10` match only `link`, `claude-code` or `codex` conditions.
- `stack/sql/092-file-progress.sql:4-8` counts every `file_key` of a host. `bin/idb:1452-1470` `stored_check` files keys that end in `#meta` under "metadata" and checks that the source file exists. `reconcile_check` (`:1416-1436`) walks local transcript files only, so extra server keys do not count.
- The ingest user may INSERT only into `idb.raw_lines`, `idb.blobs`, `idb.attachments` (`stack/clickhouse/users.d/idb.xml:41`). A new metadata kind through `raw_lines` needs no grant change.

### Collector

- `bin/idb:1244-1319` `sweep`: ships files, then `ship_metadata` (`:1297`), then `ship_media` (`:1303`), each in its own `try`. `bin/idb backfill` = `sweep(max_age_days=0, wait=True)` (`:2372`). The demo imports with `backfill` (`intellagents:268`).
- `bin/idb:470-499` `State`: tables `meta`, `files` (ctx JSON with `cwd`, `CTX_KEYS` `:80-82`), `scan`, `media`, `blobs`.
- `bin/idb:354-373` `claude_roots`: every `~/.claude*` folder with `projects/`, `CLAUDE_CONFIG_DIR`, and on macOS the cowork folders.
- `bin/idb:324-331` `mac_protected(cwd)`: on macOS a folder under `~/Documents`, `~/Desktop`, `~/Downloads`, `~/Library`, `~/Pictures`, `~/Movies`, `~/Music`, `~/Public` or `/Volumes/` is not touched.
- `bin/idb:51-54` `tomllib` is optional (Python 3.11 or later). Without it, Codex config is "not checked".
- `bin/idb:1611-1711` own hook rules (`is_our_hook`, `merge_hooks`, `hook_command`). DO NOT CHANGE.

### Schema and migration

- `scripts/stack.py:17` `MVS = ('parts', 'usage', 'agents', 'links', 'workflow_events', 'media')`.
- `scripts/stack.py:226-336` `migrate`: `001-schema.sql`, `095-worktree-name.sql`, `099-media.sql` first (the media MV writes to `idb.media`), then each MV (`CREATE ... IF NOT EXISTS`, then `MODIFY QUERY`), then `094-session-meta.sql`, then every `0[1-9][0-9]-*.sql` except the three (`:240`). A file named `100-*.sql` would not match the glob.
- `scripts/stack.py:339-354` `rebuild` truncates and refills each table in `MVS`.
- `intellagents:159-171` `start` runs `migrate` after `up --build --wait`. `intellagents:355-359` `update` = `git pull --ff-only`, then `up` (start, migrate, `capture on`, `kick`).
- `stack/sql/093-ai.sql` and `097-projects.sql:5-9`: `ai.*` tables, `ReplacingMergeTree(updated_at)`, written by the `agent` user (`users.d/idb.xml:61-73` lets `agent` write everywhere except `idb`, `otel`, `system`).

### Ask and the model

- `app/server/models.ts:26-27` `ASK_NOT_CONNECTED`. `:29-33` `proxyConnection` throws 503 when no key. `:71-76` `requireChatModel(models)` with no id picks the first available model. `:78-91` `resolveModel` builds an Anthropic or OpenAI-compatible adapter.
- `app/server/entry.ts:23-59` routes `/api/ai/*`. `app/server/rest.ts:14-87` the REST routes (`/api/ai/projects` is the install-wide settings example).
- `app/shared/chat-settings.ts:43-54` Ask preferences are per account (`connector-store.ts:130-138`, SQLite). `ai.projects` is install-wide.
- TanStack AI 1.8.0: `chat({ adapter, messages, systemPrompts, outputSchema })` returns `Promise<parsed output>` (`app/node_modules/@tanstack/ai/dist/esm/activities/chat/index.d.ts:230-251,333-343`).
- `app/server/evals/README.md`: the eval harness calls a deployed explorer. Live runs wait for the owner.

### Session page

- `app/src/views/session/search.ts:5-11` `SessionView` = `anatomy`, `trace`, `media`.
- `app/src/views/session/SessionPage.tsx:252-293` the tab links (Transcript, Run trace, Media). `:297-330` the view switch. `:308-309` Media renders `SessionMedia` with `routeId`, `nodes`, `defaultNode`.
- `queries/session_media_index.sql:5` `@optional` lets a query run before its tables exist (the explorer returns no rows with `missingTables`).
- `explorer/tests/queries.mjs:119-160` every saved query must parse and must not end with `LIMIT`, `SETTINGS` or `FORMAT` (`idb doctor` appends `LIMIT 1`).

### Demo

- `scripts/demo/make-demo-home.py:52` `HOME = '/home/alex'`. `:671-685` `hook()` writes `hook_success` and `hook_non_blocking_error` records with `{HOME}/.claude/hooks/format-changed.sh` and `notify-done.sh`. `:715-737` `add_collector_hook_failure` appends one record with fixed ids after every seeded record. No settings file, no plugin, no Codex hooks file.

## 3. Risks and edge cases

1. Script text can hold secrets. The collector must read only the program that a hook runs (or the script argument of a known interpreter), never another file argument (for example `cat ~/.ssh/id_ed25519`).
2. A hook command can hold a secret (`curl -H 'Authorization: Bearer …'`). Parent default 2 sends the command line to the model. The transcript card keeps showing only the launcher (`parts.sql:9-10`), but the Hooks tab shows the whole command.
3. Claude Code records a run only when the hook writes output or fails (section 1). Run counts are lower bounds.
4. Commandless records cannot join a configured hook, except the 19 groups that share `toolUseID` and event with a command record.
5. Project hook files are read now, not at session time. The tab shows the current config.
6. Codex records no runs. A Codex session shows config only.
7. Plugin hook commands in transcripts may hold the expanded `${CLAUDE_PLUGIN_ROOT}`: not proven. The join must also try the expanded command.
8. Model output and hook data are untrusted. The prompt must treat the hook facts as data, and the screen must show the result as plain text.
9. An upgrade has old hook records in `raw_lines` and no rows in a new MV table. The migration must fill the run table once, without a scan of all `raw_lines.line`.
10. A settings file that is half written fails to parse. The collector must not mark its hooks as removed for that sweep.
11. On macOS, project folders and scripts under protected folders must not be read (`bin/idb:324-331`).

## 4. Behavior map (copied to `04-SPEC.md` §Behavior changes)

| #   | Behavior                                                                                | Today                                                                | Consumers                                                                    | Data in flight                  | Reach                         |
| --- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------- | ----------------------------- |
| B1  | Sweep reads hook config files and ships hook records                                    | No hook config read (`bin/idb:1244-1319`)                            | `raw_lines`, new MVs                                                         | none                            | every install with capture on |
| B2  | Collector reads hook script files                                                       | No script read                                                       | `idb.hooks.script_text`                                                      | none                            | every install with capture on |
| B3  | New `meta` rows (profiles `hook`, `hook-source`, no `session_id`)                       | `meta` rows only from T3 Code and Claude Desktop (`bin/idb:683-723`) | `session_meta_mv`, other MVs (ignore), `file_progress`, `reconcile --stored` | none                            | every install                 |
| B4  | `migrate` creates 3 idb tables and 3 MVs, 2 ai tables, fills `idb.hook_runs` once       | `scripts/stack.py:224-238`                                           | `up`, `update`, `demo`, `rebuild`                                            | old hook records in `raw_lines` | every install on update       |
| B5  | Session page tab "Hooks" before Media (`view=hooks`)                                    | 3 tabs (`SessionPage.tsx:252-293`)                                   | readers, deep links                                                          | none                            | every viewer                  |
| B6  | Hook analysis: one model call per hook version, on view, when Ask is connected          | no analysis                                                          | `ai.hook_analyses`, model cost                                               | none                            | installs with Ask             |
| B7  | Settings switch "Send hook script text to the model" (off)                              | no switch                                                            | analysis prompt                                                              | none                            | installs with Ask             |
| B8  | `rebuild` truncates and refills the 3 new MV tables                                     | 6 MV tables (`scripts/stack.py:339-354`)                             | `rebuild` users                                                              | none                            | on demand                     |
| B9  | Demo history: hook config files, scripts, one plugin, Codex hooks, new hook run records | no config                                                            | demo screens                                                                 | none                            | demo only                     |

## 5. Questions

No open question blocks the spec. The two owner decisions have parent defaults (`00-INITIAL_PROMPT.md` addendum). Other choices are logged in `02-CHANGELOG.md` and listed for the owner in `01-TLDR.md`.
