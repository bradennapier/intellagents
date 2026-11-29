-- @title Chart: subagents of the largest session trees
-- @description Each session of the 3 session trees with the most cache reads in the time range, with its parent, agent type, requests and tokens.
-- Detail: Trees are ranked by the cache reads of all their sessions in the range. Session totals cover all time. A top-level session title: the application title, else the first useful prompt (idb_useful_prompt), else the first prompt. For the Charts page.
-- @hidden
WITH top_trees AS (
  SELECT root_session_id FROM idb.usage_unique
  WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
        AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
        AND ({host:String} = '' OR host = {host:String})
        AND ({harness:String} = '' OR harness = {harness:String})
        AND ({client:String} = '' OR client = {client:String})
        AND ({model:String} = '' OR model = {model:String})
        AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
        AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
        AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  GROUP BY root_session_id
  ORDER BY sum(cache_read_tokens) DESC, root_session_id
  LIMIT 3
)
SELECT s.session_id AS session_id, s.parent_session_id AS parent_session_id, s.root_session_id AS root_session_id,
  s.agent_type AS agent_type, s.description AS description,
  if(s.meta_title != '', s.meta_title, if(ifNull(ti.title, '') != '', ti.title, s.first_prompt)) AS title,
  s.requests AS requests, s.cache_read AS cache_read, s.output AS output, s.tool_calls AS tool_calls, toString(s.first_ts) AS first_ts
FROM (
  SELECT session_id, ifNull(parent_session_id, '') AS parent_session_id, root_session_id,
    ifNull(toString(agent_type), '') AS agent_type, ifNull(agent_description, '') AS description,
    meta_title, first_prompt, requests, cache_read_tokens AS cache_read, output_tokens AS output, tool_calls, first_ts
  FROM idb.sessions
  WHERE root_session_id IN top_trees
) AS s
LEFT JOIN (
  SELECT session_id, argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts, idb_useful_prompt(text)) AS title
  FROM idb.parts
  WHERE session_id = root_session_id AND session_id IN top_trees AND role = 'user' AND part_type = 'text'
  GROUP BY session_id
) AS ti ON ti.session_id = s.session_id
ORDER BY root_session_id, s.first_ts
