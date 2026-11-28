-- Delivery logs expire after seven days. The transcript in ai.messages keeps its existing retention.
CREATE TABLE IF NOT EXISTS ai.stream_runs (
  run_id String, thread_id String, model String, base String, closed UInt8,
  created_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(closed) ORDER BY run_id TTL toDateTime(created_at) + INTERVAL 7 DAY;

CREATE TABLE IF NOT EXISTS ai.stream_chunks (
  run_id String, seq UInt64, chunk String, created_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree ORDER BY (run_id, seq) TTL toDateTime(created_at) + INTERVAL 7 DAY;
