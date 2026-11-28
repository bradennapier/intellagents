-- @title Subagents
-- @description Subagents, prompts, tool calls and tokens for each subagent type. The row “(main session)” shows the top-level sessions for comparison.
-- Detail: Nodes, prompts, tool calls and tokens for each agent type, split by the group. The row "(main session)" is the top-level sessions, for comparison.
-- @group project host harness client model repo worktree git_branch
-- @chart bar x=agent_type y=fresh_tokens,cache_read_tokens,nodes,tool_calls series=key
SELECT agent_type, key, count() AS nodes, sum(prompts) AS prompts, sum(tool_calls) AS tool_calls, sum(tool_errors) AS tool_errors,
  sum(requests) AS requests, sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens,
  sum(cache_read_tokens) AS cache_read_tokens, sum(cache_write_tokens) AS cache_write_tokens,
  input_tokens + cache_write_tokens + output_tokens AS fresh_tokens,
  round(fresh_tokens / nodes) AS fresh_tokens_per_node,
  if(requests = 0, 0, round((input_tokens + cache_read_tokens + cache_write_tokens) / requests)) AS avg_context_tokens
FROM (
  SELECT if(session_id = root_session_id, '(main session)', if(ifNull(agent_type, '') = '', '(unknown type)', toString(agent_type))) AS agent_type,
    toString({group:Identifier}) AS key, prompts, tool_calls, tool_errors, requests, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
  FROM idb.sessions
  WHERE last_ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND first_ts < toDateTime64({to:DateTime}, 3, 'UTC')
    AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
    AND ({host:String} = '' OR host = {host:String})
    AND ({harness:String} = '' OR harness = {harness:String})
    AND ({client:String} = '' OR client = {client:String})
    AND ({model:String} = '' OR model = {model:String})
    AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
    AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
    AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
)
GROUP BY agent_type, key
ORDER BY agent_type = '(main session)' DESC, fresh_tokens DESC
