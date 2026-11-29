-- Body of idb.hook_sources_mv (stack/sql/099-hooks.sql). __SRC__ is idb.raw_lines (MV) or a batch of it (rebuild).
-- One row per place that configures a hook: a `hook-source` record of bin/idb ship_hooks (harness meta, profile hook-source).
-- A removed hook arrives as a tombstone with active = 0 and the same key fields, so the newer row replaces the active one.
SELECT host, JSONExtractString(line, 'agent') AS agent, JSONExtractString(line, 'source_kind') AS source_kind,
  JSONExtractString(line, 'source_path') AS source_path, JSONExtractString(line, 'source_label') AS source_label,
  JSONExtractString(line, 'folder') AS folder, JSONExtract(line, 'disabled_in', 'Array(String)') AS disabled_in,
  JSONExtractString(line, 'hook_id') AS hook_id, JSONExtractString(line, 'version_id') AS version_id,
  JSONExtractString(line, 'event') AS event, JSONExtractString(line, 'matcher') AS matcher,
  JSONExtractString(line, 'command') AS command, JSONExtractString(line, 'expanded_command') AS expanded_command,
  JSONExtractString(line, 'script_path') AS script_path, toUInt8(JSONExtractUInt(line, 'active')) AS active,
  ts AS changed_at, ingested_at
FROM __SRC__
WHERE harness = 'meta' AND profile = 'hook-source' AND JSONExtractString(line, 'hook_id') != ''
