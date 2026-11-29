-- Body of idb.hooks_mv (stack/sql/099-hooks.sql). __SRC__ is idb.raw_lines (MV) or a batch of it (rebuild).
-- One row per unique hook version: a `hook` record of bin/idb ship_hooks (harness meta, profile hook). bin/idb computes version_id and hook_id.
SELECT JSONExtractString(line, 'version_id') AS version_id, JSONExtractString(line, 'hook_id') AS hook_id,
  JSONExtractString(line, 'agent') AS agent, JSONExtractString(line, 'event') AS event, JSONExtractString(line, 'matcher') AS matcher,
  JSONExtractString(line, 'handler_type') AS handler_type, JSONExtractString(line, 'command') AS command,
  JSONExtractRaw(line, 'handler') AS handler,
  JSONExtractString(line, 'script_sha256') AS script_sha256, JSONExtractUInt(line, 'script_bytes') AS script_bytes,
  JSONExtractString(line, 'script_status') AS script_status, JSONExtractString(line, 'script_text') AS script_text,
  ts AS changed_at, ingested_at
FROM __SRC__
WHERE harness = 'meta' AND profile = 'hook' AND JSONExtractString(line, 'version_id') != ''
