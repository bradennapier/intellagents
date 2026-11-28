-- @title Session transcript
-- @description The transcript of one session, 200 parts on each page.
-- Detail: The parts n_from to n_to of one session node, in order (the reader asks for 200 at a time). n numbers every part (the same order as session_requests.parts_before) and total counts them. Each tool call carries its result (result_*), so a call and its result stay together across pages. A tool result whose call is in this node has call_n > 0 and no text, because its call already shows it. Text and results longer than 4,000 characters are cut (session_search.sql late uses the same limit), and tool input longer than 20,000 characters (the reader parses the input JSON). The *_chars and *_lines columns give the full length; part_text.sql loads the full text. file_path is the path of a Write call, also when its input is cut. Shell calls get their program head (git status) and exit code, parsed as in idb.shell_commands.
-- @param node | Session node ID
-- @param n_from = 1 | First part (n)
-- @param n_to = 200 | Last part (n)
-- @hidden
-- Claude Code can keep one session file in two project folders (it copies the file when a session moves). The copies share part_uid, and the
-- ReplacingMergeTree key holds file_key, so FINAL keeps both. Each part counts once: its first copy in transcript order (LIMIT 1 BY part_uid).
-- Every query that numbers parts (n) must use the same numbering, or links by n land on the wrong part.
-- The numbering reads only narrow columns. The wide columns (text, tool_input) are read for the parts of the page and their results only,
-- and the OTel join for the time of the page only. A page of a 30,000-part session uses about 30 MiB of memory (a read of the
-- whole node used about 200 MiB). max_threads = 2 keeps the read buffers small: with the default threads, some runs used 130 to 190 MiB.
WITH page AS (
  SELECT *
  FROM (
    SELECT *, count() OVER () AS total,
      if(tool_call_id = '', 0, minIf(n, part_type = 'tool_call') OVER (PARTITION BY tool_call_id)) AS first_call_n,
      if(tool_call_id = '', 0, minIf(n, part_type = 'tool_result') OVER (PARTITION BY tool_call_id)) AS first_result_n,
      if(tool_call_id = '', '', argMinIf(part_uid, n, part_type = 'tool_result') OVER (PARTITION BY tool_call_id)) AS first_result_uid,
      if(tool_call_id = '', 0, argMinIf(is_error, n, part_type = 'tool_result') OVER (PARTITION BY tool_call_id)) AS first_result_error,
      if(tool_call_id = '', ts, argMinIf(ts, n, part_type = 'tool_result') OVER (PARTITION BY tool_call_id)) AS first_result_ts
    FROM (
      SELECT part_uid, part_type, tool_call_id, is_error, ts, row_number() OVER (ORDER BY ts, file_key, offset, part_index) AS n
      FROM (
        SELECT part_uid, part_type, tool_call_id, is_error, ts, file_key, offset, part_index
        FROM idb.parts FINAL
        WHERE session_id = {node:String}
        ORDER BY ts, file_key, offset, part_index
        LIMIT 1 BY part_uid
      )
    )
  )
  WHERE n BETWEEN {n_from:UInt64} AND {n_to:UInt64}
)
SELECT p.n AS n, p.total AS total, p.ts AS ts, w.role AS role, p.part_type AS part_type, w.model AS model, w.harness AS harness,
  if(call_n > 0, '', leftUTF8(w.text, 4000)) AS text, lengthUTF8(w.text) AS text_chars,
  if(w.text = '', 0, countSubstrings(w.text, '\n') + 1 - endsWith(w.text, '\n')) AS text_lines,
  w.thinking_encrypted AS thinking_encrypted, w.encrypted_bytes AS encrypted_bytes,
  p.tool_call_id AS tool_call_id, w.tool_name AS tool_name,
  leftUTF8(w.tool_input, 20000) AS tool_input, lengthUTF8(w.tool_input) AS tool_input_chars,
  p.is_error AS is_error, p.part_uid AS part_uid,
  if(p.part_type = 'tool_result', p.first_call_n, 0) AS call_n,
  if(p.part_type = 'tool_call', p.first_result_n, 0) AS result_n,
  if(p.part_type = 'tool_call', p.first_result_uid, '') AS result_uid,
  leftUTF8(r.text, 4000) AS result_text, lengthUTF8(r.text) AS result_chars,
  if(r.text = '', 0, countSubstrings(r.text, '\n') + 1 - endsWith(r.text, '\n')) AS result_lines,
  if(p.part_type = 'tool_call', p.first_result_error, 0) AS result_error,
  d.duration_ms AS duration_ms, d.success AS otel_success,
  if(w.tool_name = 'Write', JSONExtractString(w.tool_input, 'file_path'), '') AS file_path,
  multiIf(w.tool_name IN ('Bash', 'Monitor'), JSONExtractString(w.tool_input, 'command'),
          w.tool_name = 'exec_command', JSONExtractString(w.tool_input, 'cmd'),
          w.tool_name IN ('shell', 'local_shell', 'shell_command'), arrayElement(JSONExtract(w.tool_input, 'command', 'Array(String)'), -1),
          '') AS shell_command,
  if(shell_command = '', '', idb_shell_primary(idb_shell_heads(shell_command))) AS shell_head,
  multiIf(result_n = 0 OR (shell_command = '' AND w.tool_name != 'exec'), NULL,
          w.harness = 'claude-code', if(result_error = 1, toInt32OrNull(extract(r.text, '^Exit code (-?[0-9]+)')), toNullable(toInt32(0))),
          toInt32OrNull(ifNull(nullIf(arrayFirst(x -> x != '0', extractAll(r.text, '"exit_code":(-?[0-9]+)')), ''),
                               arrayElement(extractAll(r.text, '"exit_code":(-?[0-9]+)'), 1)))) AS exit_code,
  if(w.harness = 'codex', toFloat64OrNull(extract(r.text, 'Wall time ([0-9.]+) seconds')) * 1000, NULL) AS wall_ms
FROM page AS p
LEFT JOIN (
  SELECT part_uid, argMax(role, ingested_at) AS role, argMax(model, ingested_at) AS model, argMax(harness, ingested_at) AS harness,
    argMax(text, ingested_at) AS text, argMax(thinking_encrypted, ingested_at) AS thinking_encrypted,
    argMax(encrypted_bytes, ingested_at) AS encrypted_bytes, argMax(tool_name, ingested_at) AS tool_name, argMax(tool_input, ingested_at) AS tool_input
  FROM idb.parts
  WHERE session_id = {node:String} AND part_uid IN (SELECT part_uid FROM page)
  GROUP BY part_uid
) AS w ON w.part_uid = p.part_uid
LEFT JOIN (
  SELECT part_uid, argMax(text, ingested_at) AS text
  FROM idb.parts
  WHERE session_id = {node:String} AND part_uid IN (SELECT first_result_uid FROM page WHERE part_type = 'tool_call')
  GROUP BY part_uid
) AS r ON r.part_uid = p.first_result_uid AND p.part_type = 'tool_call'
LEFT JOIN (
  SELECT LogAttributes['tool_use_id'] AS tool_call_id, any(toFloat64OrNull(LogAttributes['duration_ms'])) AS duration_ms,
    any(LogAttributes['success']) AS success
  FROM otel.otel_logs
  WHERE ServiceName = 'claude-code' AND LogAttributes['event.name'] = 'tool_result' AND LogAttributes['tool_use_id'] != ''
    AND Timestamp BETWEEN (SELECT min(ts) - INTERVAL 10 MINUTE FROM page) AND (SELECT max(greatest(ts, first_result_ts)) + INTERVAL 10 MINUTE FROM page)
  GROUP BY tool_call_id
) AS d ON d.tool_call_id = p.tool_call_id AND p.part_type = 'tool_call'
ORDER BY p.n
SETTINGS max_threads = 2
