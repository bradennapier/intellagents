-- The AI call log (spec ai-feature-followups M1). Idempotent. migrate applies it after 101-ai-jobs.sql.
-- One row for each AI call: an Ask reply, a session title or summary, a hook analysis, a project summary. Facts only: no prompt
-- and no reply text. The call queue of the app (app/server/ai-calls.ts) writes each row as the agent user when a call ends.
-- - status: done, failed, timeout or stopped. trigger: user, batch, job, test or ask.
-- - subject_kind: session, project, hook, thread or none. project: the project of a session, the project of a project subject,
--   else ''. The reader and agent users have a row filter on project and on the session (stack/clickhouse/users.d/idb.xml).
-- - error: a fixed text of the app, never the text of a provider error. The token columns are NULL when the provider sends no usage.
-- - The rows name accounts and Ask threads: SQL from Ask and from the SQL page cannot read this table (app/server/sql-guard.ts,
--   explorer/lib/app.mjs). Rows go away 90 days after started_at. A row with no time gets the insert time: a 1970 time
--   would pass the TTL at once, and ClickHouse would drop the row.
CREATE TABLE IF NOT EXISTS ai.calls (
  call_id String,
  feature LowCardinality(String),
  trigger LowCardinality(String),
  status LowCardinality(String),
  provider String,
  model String,
  subject_kind LowCardinality(String),
  subject_id String,
  project String,
  account String,
  queued_at DateTime64(3, 'UTC') DEFAULT now64(3),
  started_at DateTime64(3, 'UTC') DEFAULT now64(3),
  finished_at DateTime64(3, 'UTC') DEFAULT now64(3),
  prompt_tokens Nullable(UInt32),
  completion_tokens Nullable(UInt32),
  total_tokens Nullable(UInt32),
  cost Nullable(Float64),
  error_code String,
  error String
) ENGINE = MergeTree PARTITION BY toYYYYMM(started_at) ORDER BY (started_at, call_id)
TTL toDateTime(started_at) + INTERVAL 90 DAY;
