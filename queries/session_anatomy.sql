-- @title Session markers
-- @description Subagents, errors, compactions and the largest tool results of one session, in transcript order.
-- Detail: Markers and the largest tool results of one session node, in transcript order (session_transcript.n). kind: spawn (an Agent or Task call), error (a tool result with the error flag), compaction (Claude Code summarized the conversation) and contributor (the 20 tool results with the most text, which grew the context most). n is the part to show: for a tool result, the n of its call. chars is the result size in characters.
-- @param node | Session node ID
-- @hidden
WITH numbered AS (
  SELECT part_uid, part_type, role, tool_call_id, tool_name, tool_input, text, is_error,
    row_number() OVER (ORDER BY ts, file_key, offset, part_index) AS n
  FROM idb.parts FINAL
  WHERE session_id = {node:String}
),
calls AS (
  SELECT tool_call_id, min(n) AS call_n, any(toString(tool_name)) AS tool,
    any(if(tool_name IN ('Bash', 'Monitor'), idb_shell_primary(idb_shell_heads(JSONExtractString(tool_input, 'command'))), '')) AS head,
    any(JSONExtractString(tool_input, 'subagent_type')) AS sub_type, any(JSONExtractString(tool_input, 'description')) AS descr
  FROM numbered
  WHERE part_type = 'tool_call' AND tool_call_id != ''
  GROUP BY tool_call_id
)
SELECT kind, n, label, chars
FROM (
  SELECT 'spawn' AS kind, call_n AS n, concat(if(sub_type = '', 'subagent', sub_type), if(descr != '', concat(': ', descr), '')) AS label, toUInt64(0) AS chars
  FROM calls WHERE tool IN ('Agent', 'Task')
  UNION ALL
  SELECT * FROM (
    SELECT 'error', if(c.call_n > 0, c.call_n, p.n), concat(if(c.tool = '', 'tool', c.tool), if(c.head != '', concat(' ', c.head), '')), toUInt64(lengthUTF8(p.text))
    FROM numbered AS p LEFT JOIN calls AS c ON c.tool_call_id = p.tool_call_id
    WHERE p.part_type = 'tool_result' AND p.is_error = 1
    ORDER BY p.n LIMIT 2000
  )
  UNION ALL
  SELECT 'compaction', n, 'Conversation summarized', toUInt64(lengthUTF8(text))
  FROM numbered
  WHERE role = 'user' AND part_type = 'text' AND startsWith(text, 'This session is being continued from a previous conversation')
  UNION ALL
  SELECT * FROM (
    SELECT 'contributor', if(c.call_n > 0, c.call_n, p.n), concat(if(c.tool = '', 'tool', c.tool), if(c.head != '', concat(' ', c.head), '')), toUInt64(lengthUTF8(p.text)) AS size
    FROM numbered AS p LEFT JOIN calls AS c ON c.tool_call_id = p.tool_call_id
    WHERE p.part_type = 'tool_result'
    ORDER BY size DESC LIMIT 20
  )
)
ORDER BY kind, n
