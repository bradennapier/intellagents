-- @title Find a part in a session
-- @description The position of one transcript part in its session, for links to that part.
-- Detail: The place (session_transcript.n) of one part in its session node, for deep links. target_n is where the transcript shows it: a tool result shows inside its call, so target_n is then the n of the call. total is the part count of the node (session_transcript.total), so a link to a part that is newer than the known count still finds its page.
-- @param node | Session node ID
-- @param part | Part UID
-- @hidden
-- Claude Code can keep one session file in two project folders. The copies share part_uid, so each part counts once: its first copy in
-- transcript order. This numbering must stay the same as in session_transcript.sql, or the link lands on the wrong part.
WITH numbered AS (
  SELECT part_uid, part_type, tool_call_id, row_number() OVER (ORDER BY ts, file_key, offset, part_index) AS n, count() OVER () AS total
  FROM (
    SELECT part_uid, part_type, tool_call_id, ts, file_key, offset, part_index
    FROM idb.parts FINAL
    WHERE session_id = {node:String}
    ORDER BY ts, file_key, offset, part_index
    LIMIT 1 BY part_uid
  )
)
SELECT p.n AS n, if(p.part_type = 'tool_result' AND c.call_n > 0, c.call_n, p.n) AS target_n, p.part_type AS part_type, p.total AS total
FROM numbered AS p
LEFT JOIN (
  SELECT tool_call_id, min(n) AS call_n FROM numbered WHERE part_type = 'tool_call' AND tool_call_id != '' GROUP BY tool_call_id
) AS c ON c.tool_call_id = p.tool_call_id AND p.part_type = 'tool_result'
WHERE p.part_uid = {part:String}
