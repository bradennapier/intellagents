-- Deleted sessions (spec settings-onboarding M6). Idempotent. No row holds transcript text.
-- - The delete route of the app (app/server/session-delete.ts) writes one row for each (session, host, file key) as the user
--   curator, before it deletes any data. host and file_key are '' for a session with no stored line.
-- - thread_ids: the Ask threads that the owner chose. The second pass deletes their rows again.
-- - second_pass_at: when the route runs the same deletes again, for lines that a sweep or a rebuild wrote during the first pass.
--   The app runs each due pass at start and once a minute, and writes the rows again with the next second_pass_tries. The rows
--   are done (second_pass_done = 1) only when no table is left. not_done keeps the tables of the last run. After 10 runs, a delete
--   that is not done runs again once an hour, and Settings shows a line for it.
-- - The collector reads idb.deleted_keys, never this table, and skips each listed session and file (bin/idb DeletedList).
CREATE TABLE IF NOT EXISTS idb.deleted_sessions (
  session_id String, host LowCardinality(String), file_key String, thread_ids Array(String),
  deleted_at DateTime64(3, 'UTC'), second_pass_at DateTime64(3, 'UTC'), second_pass_tries UInt8 DEFAULT 0,
  second_pass_done UInt8 DEFAULT 0, not_done Array(String),
  updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY (session_id, host, file_key);
-- The first version of this table (main at 9389d9e) had no thread_ids, second_pass_tries or not_done.
ALTER TABLE idb.deleted_sessions ADD COLUMN IF NOT EXISTS thread_ids Array(String) AFTER file_key,
  ADD COLUMN IF NOT EXISTS second_pass_tries UInt8 DEFAULT 0 AFTER second_pass_at,
  ADD COLUMN IF NOT EXISTS not_done Array(String) AFTER second_pass_done;

-- The skip list of one collector, for the ingest user (users.d/idb.xml). SQL SECURITY DEFINER runs the body as default, so ingest
-- sees IDs and file keys only. Call it as idb.deleted_keys(host = 'laptop').
-- - Every deleted session ID, of each host: an ID names one session on any computer.
-- - The file keys of this host only. The shared keys of metadata, link and hook records (`<file>#meta`, `#link`, `#hook`) never
--   come out: a skip on such a key stops the records of every session of that file.
CREATE OR REPLACE VIEW idb.deleted_keys DEFINER = default SQL SECURITY DEFINER AS
SELECT DISTINCT session_id,
  if(host = {host:String} AND file_key != '' AND NOT match(file_key, '#[a-z]+$'), file_key, '') AS file_key
FROM idb.deleted_sessions;
