-- Ask agent data (the ask-agent spec, not published). The agent writes here as the `agent` user; the explorer reads as `reader`.
-- All tables: ReplacingMergeTree(updated_at). Read with FINAL and deleted = 0. Times are UTC.
CREATE DATABASE IF NOT EXISTS ai;

CREATE TABLE IF NOT EXISTS ai.threads (
  thread_id String, title String, model String,
  archived UInt8 DEFAULT 0, deleted UInt8 DEFAULT 0,
  created_at DateTime64(3, 'UTC') DEFAULT now64(3), updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY thread_id;

-- One AI SDK UIMessage per row (content is its JSON). seq = position in the active branch; reads ORDER BY seq.
CREATE TABLE IF NOT EXISTS ai.messages (
  thread_id String, message_id String, seq UInt32, role LowCardinality(String), content String,
  deleted UInt8 DEFAULT 0,
  created_at DateTime64(3, 'UTC') DEFAULT now64(3), updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY (thread_id, message_id);

CREATE TABLE IF NOT EXISTS ai.notes (
  note_id String, kind LowCardinality(String), session_id String, part_uid String, thread_id String,
  title String, body String, model String, deleted UInt8 DEFAULT 0,
  created_at DateTime64(3, 'UTC') DEFAULT now64(3), updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY note_id;

-- part_uid = '' tags the whole session. The tag list is SELECT tag, count() ... GROUP BY tag.
CREATE TABLE IF NOT EXISTS ai.tag_links (
  tag String, session_id String, part_uid String, source LowCardinality(String), thread_id String,
  deleted UInt8 DEFAULT 0,
  created_at DateTime64(3, 'UTC') DEFAULT now64(3), updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY (session_id, part_uid, tag);

-- Saved dashboard panels: read-only SQL plus a chart spec (app/shared/contract.ts chartSpecSchema), drawn by the explorer.
CREATE TABLE IF NOT EXISTS ai.panels (
  panel_id String, dashboard String, title String, sql String, chart String, thread_id String,
  deleted UInt8 DEFAULT 0,
  created_at DateTime64(3, 'UTC') DEFAULT now64(3), updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY panel_id;
