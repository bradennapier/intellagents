-- @title Tickets
-- @description Sessions, prompts, tool calls and tokens for each ticket. The ticket comes from the branch or worktree name.
-- Detail: Sessions, prompts, tool calls and tokens for each ticket (for example ENG-1234). The ticket comes from the branch or worktree name, after the ticket rule idb_project_tickets (stack/sql/097-projects.sql: a prefix from the project settings, a hyphen and 3 or 4 digits). Tokens count every request of a session that has the ticket.
-- @chart hbar x=ticket y=fresh_tokens,cache_read_tokens,sessions,tool_calls
SELECT p.ticket AS ticket, p.sessions AS sessions, p.prompts AS prompts, p.tool_calls AS tool_calls, p.tool_errors AS tool_errors,
  ifNull(t.requests, 0) AS requests, ifNull(t.input_tokens, 0) AS input_tokens, ifNull(t.output_tokens, 0) AS output_tokens,
  ifNull(t.cache_read_tokens, 0) AS cache_read_tokens, ifNull(t.cache_write_tokens, 0) AS cache_write_tokens,
  input_tokens + cache_write_tokens + output_tokens AS fresh_tokens,
  if(requests = 0, 0, round((input_tokens + cache_read_tokens + cache_write_tokens) / requests)) AS avg_context_tokens,
  p.projects AS projects, p.branches AS branches, p.first_ts AS first_ts, p.last_ts AS last_ts
FROM (
  SELECT arrayJoin(idb_project_tickets(project, tickets)) AS ticket,
    uniqExact(root_session_id) AS sessions,
    uniqExactIf(part_uid, role = 'user' AND part_type = 'text') AS prompts,
    uniqExactIf(part_uid, part_type = 'tool_call') AS tool_calls,
    uniqExactIf(part_uid, part_type = 'tool_result' AND is_error = 1) AS tool_errors,
    groupUniqArrayIf(project, project != '') AS projects,
    groupUniqArrayIf(git_branch, git_branch NOT IN ('', 'HEAD')) AS branches,
    min(ts) AS first_ts, max(ts) AS last_ts
  FROM (
    SELECT p.* REPLACE (if(p.model = '', m.last_model, p.model) AS model), p.tool_name AS tool
    FROM idb.parts AS p FINAL
    LEFT JOIN (SELECT session_id, argMax(model, ts) AS last_model FROM idb.parts WHERE model != '' GROUP BY session_id) AS m
      ON m.session_id = p.session_id
  )
  WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
    AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
    AND ({host:String} = '' OR host = {host:String})
    AND ({harness:String} = '' OR harness = {harness:String})
    AND ({client:String} = '' OR client = {client:String})
    AND ({model:String} = '' OR model = {model:String})
    AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
    AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
    AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  GROUP BY ticket
) AS p
LEFT JOIN (
  SELECT st.ticket AS ticket, count() AS requests, sum(u.input_tokens) AS input_tokens, sum(u.output_tokens) AS output_tokens,
    sum(u.cache_read_tokens) AS cache_read_tokens, sum(u.cache_write_tokens) AS cache_write_tokens
  FROM (
    SELECT *
    FROM (
      SELECT u.*, x.repo AS repo, x.worktree AS worktree, x.git_branch AS git_branch
      FROM idb.usage_unique AS u
      LEFT JOIN (SELECT session_id, request_uid, repo, worktree, git_branch FROM idb.usage FINAL) AS x
        ON x.session_id = u.session_id AND x.request_uid = u.request_uid
    )
    WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
      AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
      AND ({host:String} = '' OR host = {host:String})
      AND ({harness:String} = '' OR harness = {harness:String})
      AND ({client:String} = '' OR client = {client:String})
      AND ({model:String} = '' OR model = {model:String})
      AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
      AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
      AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  ) AS u
  INNER JOIN (SELECT DISTINCT session_id, arrayJoin(idb_project_tickets(project, tickets)) AS ticket FROM idb.parts WHERE notEmpty(tickets)) AS st
    ON st.session_id = u.session_id
  GROUP BY ticket
) AS t ON t.ticket = p.ticket
ORDER BY fresh_tokens DESC, sessions DESC
