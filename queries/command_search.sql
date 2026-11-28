-- @title Command palette search
-- @description Transcript parts that contain the search text at the start of a word, for the command palette. It shows at most 2 parts for each session.
-- Detail: Transcript parts that contain the search text at a word start: case-insensitive at the start of the text or after a character that is not an ASCII letter or digit, or at a camelCase boundary (an uppercase first letter after a lowercase letter or a digit, as in OrderRefundRequest). A search text that starts with a digit has no camelCase match. A search text that starts with another character matches anywhere. At most 2 parts per top-level session. Sessions come in the order of their best part (prompts and replies, then thinking, then tool input, then tool output), then newest first. session_matches counts the matching parts of the session; total_matches counts every matching part. The snippet starts up to 60 characters before the first match.
-- @param q | Text to find
-- @paged 16
-- @hidden
-- The ⌘K palette uses this query (app/src/shell/command/sources.ts). The Search page keeps the exhaustive substring search (search.sql).
-- palette-model.test.ts reads the three format() templates below and runs them, so keep each template a single-quoted literal.
WITH {q:String} AS needle,
  regexpQuoteMeta(needle) AS quoted,
  multiIf(
    match(needle, '^[A-Za-z]'), format('(?:^|[^A-Za-z0-9])(?i:{0})|[a-z0-9]{1}(?i:{2})', quoted, regexpQuoteMeta(upperUTF8(substringUTF8(needle, 1, 1))), regexpQuoteMeta(substringUTF8(needle, 2))),
    match(needle, '^[0-9]'), format('(?:^|[^A-Za-z0-9])(?i:{0})', quoted),
    format('(?i:{0})', quoted)) AS pattern
SELECT ts, session_id, root_session_id, part_uid, role, part_type, tool_name, project,
  greatest(1, toInt64(positionUTF8(src, extract(src, pattern))) - 60) AS snippet_from,
  concat(if(snippet_from > 1, '…', ''), substringUTF8(src, snippet_from, 300), if(snippet_from + 300 <= lengthUTF8(src), '…', '')) AS snippet,
  session_matches, total_matches
FROM (
  SELECT ts, session_id, root_session_id, part_uid, role, part_type, tool_name, project, src, kind_rank, session_rank, session_ts, session_matches, total_matches
  FROM (
    SELECT ts, session_id, root_session_id, part_uid, role, part_type, tool_name, project, src,
      multiIf(part_type = 'text', 0, part_type = 'thinking', 1, part_type = 'tool_call', 2, 3) AS kind_rank,
      min(kind_rank) OVER (PARTITION BY root_session_id) AS session_rank,
      max(ts) OVER (PARTITION BY root_session_id) AS session_ts,
      count() OVER (PARTITION BY root_session_id) AS session_matches,
      count() OVER () AS total_matches
    FROM (
      SELECT ts, session_id, root_session_id, part_uid, role, part_type, toString(tool_name) AS tool_name, toString(project) AS project,
        if(part_type = 'tool_call', tool_input, text) AS src
      FROM idb.parts FINAL
      WHERE {q:String} != ''
        AND ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
        AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
        AND ({host:String} = '' OR host = {host:String})
        AND ({harness:String} = '' OR harness = {harness:String})
        AND ({client:String} = '' OR client = {client:String})
        AND ({model:String} = '' OR session_id IN (SELECT session_id FROM idb.parts WHERE model = {model:String}))
        AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
        AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
        AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
        AND positionCaseInsensitiveUTF8(src, {q:String}) > 0
        AND match(src, pattern)
    )
  )
  ORDER BY session_rank, session_ts DESC, root_session_id, kind_rank, ts DESC, part_uid
  LIMIT 2 BY root_session_id
)
ORDER BY session_rank, session_ts DESC, root_session_id, kind_rank, ts DESC, part_uid
