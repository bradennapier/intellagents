-- Body of idb.hook_runs_mv (stack/sql/099-hooks.sql). __SRC__ is idb.raw_lines (MV), a batch of it (rebuild) or the missing runs (scripts/stack.py fill_hook_runs).
-- One row per recorded Claude Code hook run, with its whole command (spec hook-inventory). Codex records no hook runs.
-- - The conditions, part_uid and is_error follow the hook branch of stack/sql/mv/parts.sql, so a run row joins its transcript part.
-- - collector_hook is a copy of the parts.sql pattern (tests/test_stack.py keeps the two equal): the hooks of the two collectors make no row.
-- - The position() filter skips the JSON parse of every other line, as stack/sql/mv/media.sql does.
WITH
  JSONExtractRaw(line, 'attachment') AS attachment,
  JSONExtractString(attachment, 'type') AS attachment_type,
  JSONExtractString(attachment, 'hookEvent') AS hook_event,
  JSONExtractString(attachment, 'command') AS hook_command,
  match(hook_command, '^(\'/[^\']*/python3(\\.[0-9]+)?\'|/([-A-Za-z0-9_@%+=:,./]*/)?python3(\\.[0-9]+)?) +(\'[^\']*/\\.local/share/(intelligents-db/idb|intellagents/collector)\'|[-A-Za-z0-9_@%+=:,./]*/\\.local/share/(intelligents-db/idb|intellagents/collector)) +kick *$') AS collector_hook
SELECT ts, host, harness, session_id, if(parent_session_id != '', parent_session_id, session_id) AS root_session_id, file_key, offset,
  if(JSONExtractString(line, 'uuid') != '', concat(JSONExtractString(line, 'uuid'), ':0'), concat(file_key, ':', toString(offset), ':0')) AS part_uid,
  hook_event AS event, JSONExtractString(attachment, 'hookName') AS hook_name, attachment_type AS kind, hook_command AS command,
  JSONExtractString(attachment, 'toolUseID') AS tool_use_id,
  toInt64OrNull(JSONExtractRaw(attachment, 'durationMs')) AS duration_ms, toInt64OrNull(JSONExtractRaw(attachment, 'exitCode')) AS exit_code,
  toUInt8(attachment_type IN ('hook_non_blocking_error', 'hook_error', 'hook_blocking_error') OR
    ifNull(toInt64OrNull(JSONExtractRaw(attachment, 'exitCode')) != 0, false)) AS is_error,
  cwd, client_version, ingested_at
FROM __SRC__
WHERE harness = 'claude-code' AND position(line, '"hook_') > 0 AND JSONExtractString(line, 'type') = 'attachment'
  AND startsWith(attachment_type, 'hook_') AND hook_event != '' AND NOT collector_hook
