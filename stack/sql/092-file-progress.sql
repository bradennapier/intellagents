-- Per-file progress for `idb reconcile`. The ingest user may SELECT this view only (users.d/idb.xml), never raw_lines:
-- SQL SECURITY DEFINER runs the body as default, so ingest sees offsets and counts, never transcript text.
-- It reads only host, file_key and offset, so it stays cheap. Call it as idb.file_progress(host = 'laptop').
CREATE OR REPLACE VIEW idb.file_progress DEFINER = default SQL SECURITY DEFINER AS
SELECT file_key, max(offset) AS last_offset, uniqExact(offset) AS lines
FROM idb.raw_lines
WHERE host = {host:String}
GROUP BY file_key;
