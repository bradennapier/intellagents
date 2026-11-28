-- @title Search transcripts by session
-- @description Sessions with transcript parts that contain the search text, newest match first. Search ignores case.
-- Detail: One row per session (top-level or subagent) with at least one part whose text contains the search text (any case): prompts, replies, thinking, tool input and tool output, the same parts and filters as search.sql. Newest last match first, 25 sessions per page. matches counts the matching parts; prompts, replies, thinking, tool_inputs, tool_outputs and other_matches split it by part type. tools: up to 4 tool names with the most matches. model: the model of the newest matching part that names one, never the placeholders <synthetic> and (none) (session_tree.sql picks the model the same way). top: the 2 newest matches, each with ts, part_uid, role, part_type, tool_name and a snippet that starts up to 80 characters before the first match (240 characters). total_matches and total_sessions count every matching part and session. Each part counts once: a transcript copied under two project folders gives two rows of one part, and LIMIT 1 BY session_id, part_uid keeps one. The origin filter reads the client of the top-level session from idb.parts (idb_session_origin), not the idb.sessions view. Each matching part carries only its snippet, never its full text, so the memory use stays low.
-- @param q | Text to find
-- @param kind = | Part type (prompt, reply, thinking, tool_input, tool_output; empty = all)
-- @paged 25
SELECT session_id, root_session_id, project, host, harness, model, first_ts, last_ts, matches,
  prompts, replies, thinking, tool_inputs, tool_outputs, other_matches, tools,
  arrayMap(t -> tuple(fromUnixTimestamp64Milli(-t.1, 'UTC'), t.2, t.3, t.4, t.5, t.6), top_raw) AS top,
  sum(matches) OVER () AS total_matches, count() OVER () AS total_sessions
FROM (
  SELECT session_id, any(root_session_id) AS root_session_id, any(project) AS project, any(host) AS host, any(harness) AS harness,
    argMaxIf(model, ts, model NOT IN ('', '<synthetic>', '(none)')) AS model, min(ts) AS first_ts, max(ts) AS last_ts, count() AS matches,
    countIf(role = 'user' AND part_type = 'text') AS prompts,
    countIf(role = 'assistant' AND part_type = 'text') AS replies,
    countIf(part_type = 'thinking') AS thinking,
    countIf(part_type = 'tool_call') AS tool_inputs,
    countIf(part_type = 'tool_result') AS tool_outputs,
    matches - prompts - replies - thinking - tool_inputs - tool_outputs AS other_matches,
    arrayFilter(name -> name != '', topK(5)(tool_name)) AS tools_all,
    arraySlice(tools_all, 1, 4) AS tools,
    groupArraySorted(2)((-toUnixTimestamp64Milli(ts), part_uid, role, part_type, tool_name, snippet)) AS top_raw
  FROM (
    SELECT ts, session_id, root_session_id, part_uid, role, part_type, toString(tool_name) AS tool_name, toString(project) AS project,
      toString(host) AS host, toString(harness) AS harness, toString(model) AS model,
      if(part_type = 'tool_call', tool_input, text) AS src,
      positionCaseInsensitiveUTF8(src, {q:String}) AS match_pos,
      greatest(1, toInt64(match_pos) - 80) AS snippet_from,
      concat(if(snippet_from > 1, '…', ''), substringUTF8(src, snippet_from, 240), if(snippet_from + 240 <= lengthUTF8(src), '…', '')) AS snippet
    FROM idb.parts FINAL
    WHERE {q:String} != ''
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
  GROUP BY session_id
)
ORDER BY last_ts DESC, session_id
