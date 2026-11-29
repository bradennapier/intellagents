-- The hook inventory (spec hook-inventory). Idempotent.
-- scripts/stack.py migrate applies this file before the materialized views, because idb.hooks_mv, idb.hook_sources_mv and
-- idb.hook_runs_mv write to these tables.
-- - idb.hooks: one row per unique hook version (body: stack/sql/mv/hooks.sql). bin/idb (hook inventory) computes version_id and hook_id.
--   script_text holds the script that the hook runs (local files only, at most 128 KiB). It reaches a model only through the
--   hook analysis when its setting is on (ai.hook_settings) and the owner account starts the analysis, or when a person or an agent reads it.
-- - idb.hook_sources: each place that configures a hook (body: stack/sql/mv/hook_sources.sql). active = 0 is a removed hook.
-- - idb.hook_runs: one row per recorded Claude Code hook run, with its whole command (body: stack/sql/mv/hook_runs.sql).
--   A run can be in the MV output and in the fill of migrate, so read it with FINAL.
CREATE TABLE IF NOT EXISTS idb.hooks (
  version_id String, hook_id String, agent LowCardinality(String), event LowCardinality(String), matcher String,
  handler_type LowCardinality(String), command String, handler String CODEC(ZSTD(3)),
  script_sha256 String, script_bytes UInt64, script_status LowCardinality(String), script_text String CODEC(ZSTD(3)),
  changed_at DateTime64(3, 'UTC'), ingested_at DateTime64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY version_id;

CREATE TABLE IF NOT EXISTS idb.hook_sources (
  host LowCardinality(String), agent LowCardinality(String), source_kind LowCardinality(String), source_path String, source_label String,
  folder String, disabled_in Array(String), hook_id String, version_id String, event LowCardinality(String), matcher String,
  command String, expanded_command String, script_path String, active UInt8, changed_at DateTime64(3, 'UTC'), ingested_at DateTime64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (host, agent, source_kind, folder, source_path, hook_id);

CREATE TABLE IF NOT EXISTS idb.hook_runs (
  ts DateTime64(3, 'UTC'), host LowCardinality(String), harness LowCardinality(String), session_id String, root_session_id String,
  file_key String, offset UInt64, part_uid String, event LowCardinality(String), hook_name String, kind LowCardinality(String),
  command String, tool_use_id String, duration_ms Nullable(Int64), exit_code Nullable(Int64), is_error UInt8,
  cwd String, client_version LowCardinality(String), ingested_at DateTime64(3)
) ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (session_id, host, file_key, offset);
