-- Titles and workspace details from the applications that drive native sessions.
CREATE TABLE IF NOT EXISTS idb.session_meta (
  session_id String, source LowCardinality(String), thread_id String, title String,
  project_root String, worktree String, branch String, prs Array(String), model String,
  host LowCardinality(String), updated_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY (session_id, source);

CREATE MATERIALIZED VIEW IF NOT EXISTS idb.session_meta_mv TO idb.session_meta
DEFINER = default SQL SECURITY DEFINER AS
SELECT JSONExtractString(line, 'session_id') AS session_id, JSONExtractString(line, 'source') AS source,
  JSONExtractString(line, 'thread_id') AS thread_id, JSONExtractString(line, 'title') AS title,
  JSONExtractString(line, 'project_root') AS project_root, JSONExtractString(line, 'worktree') AS worktree,
  JSONExtractString(line, 'branch') AS branch, JSONExtract(line, 'prs', 'Array(String)') AS prs,
  JSONExtractString(line, 'model') AS model, host,
  parseDateTime64BestEffort(JSONExtractString(line, 'updated_at'), 3, 'UTC') AS updated_at
FROM idb.raw_lines WHERE harness = 'meta' AND JSONExtractString(line, 'session_id') != '';

-- Empty fields from the preferred source can use the other source's value.
-- 096-ai-titles.sql owns the final definition; this one only bootstraps a fresh database.
CREATE VIEW IF NOT EXISTS idb.session_meta_preferred AS
SELECT session_id,
  argMaxIf(title, (source = 't3-code', updated_at), title != '') AS meta_title,
  argMaxIf(worktree, (source = 't3-code', updated_at), worktree != '') AS meta_worktree,
  argMaxIf(branch, (source = 't3-code', updated_at), branch != '') AS meta_branch
FROM idb.session_meta FINAL GROUP BY session_id;
