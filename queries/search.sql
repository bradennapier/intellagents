-- @title Search transcripts
-- @description Transcript parts that contain the search text, newest first. Search ignores case.
-- Detail: Parts whose text contains the search text (any case): prompts, replies, thinking, tool input and tool output. Newest first, 50 per page. kind keeps one part type: prompt, reply, thinking, tool_input or tool_output (empty = all). session keeps the parts of one session (empty = all; search_sessions.sql lists the sessions). The snippet starts up to 120 characters before the first match. total_matches counts every matching part once: a transcript copied under two project folders gives two rows of one part, and LIMIT 1 BY session_id, part_uid keeps one. total_sessions counts the sessions (top-level or subagent) that hold them. The origin filter reads the client of the top-level session from idb.parts (idb_session_origin), not the idb.sessions view, so the matches of one session read little. The inner query keeps only the snippet of each part, never its full text, so the memory use stays low.
-- @param q | Text to find
-- @param kind = | Part type (prompt, reply, thinking, tool_input, tool_output; empty = all)
-- @param session = | Session id (empty = all sessions)
-- @paged 50
SELECT ts, session_id, root_session_id, part_uid, role, part_type, tool_name, project, host, harness, model,
  snippet_from, snippet, chars, count() OVER () AS total_matches, uniqExact(session_id) OVER () AS total_sessions
FROM (
  SELECT ts, session_id, root_session_id, part_uid, role, part_type, toString(tool_name) AS tool_name, toString(project) AS project,
    toString(host) AS host, toString(harness) AS harness, toString(model) AS model,
    if(part_type = 'tool_call', tool_input, text) AS src,
    positionCaseInsensitiveUTF8(src, {q:String}) AS match_pos,
    greatest(1, toInt64(match_pos) - 120) AS snippet_from,
    concat(if(snippet_from > 1, '…', ''), substringUTF8(src, snippet_from, 360), if(snippet_from + 360 <= lengthUTF8(src), '…', '')) AS snippet,
    lengthUTF8(src) AS chars
  FROM idb.parts FINAL
  WHERE {q:String} != ''
    AND ({session:String} = '' OR session_id = {session:String})
    AND ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
    AND ({kind:String} = ''
      OR ({kind:String} = 'prompt' AND role = 'user' AND part_type = 'text')
      OR ({kind:String} = 'reply' AND role = 'assistant' AND part_type = 'text')
      OR ({kind:String} = 'thinking' AND part_type = 'thinking')
      OR ({kind:String} = 'tool_input' AND part_type = 'tool_call')
      OR ({kind:String} = 'tool_output' AND part_type = 'tool_result'))
    AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
    AND ({host:String} = '' OR host = {host:String})
    AND ({harness:String} = '' OR harness = {harness:String})
    AND ({client:String} = '' OR client = {client:String})
    AND ({model:String} = '' OR session_id IN (SELECT session_id FROM idb.parts WHERE model = {model:String}))
    AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
    AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
    AND ({origin:String} = '' OR (root_session_id IN (SELECT session_id FROM idb.parts WHERE session_id = root_session_id AND idb_session_origin(toString(client)) = 'automated')) = ({origin:String} = 'automated'))
    AND match_pos > 0
  LIMIT 1 BY session_id, part_uid
)
ORDER BY ts DESC, part_uid
