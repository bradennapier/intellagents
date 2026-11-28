-- @title Top sessions
-- @description The sessions with the most fresh tokens in the time range. Totals include subagents.
-- Detail: Uses the application title when available. The sessions with the most fresh tokens (uncached input + cache writes + output) in the time range, with cache reads, requests and the average context per request. Totals include all subagents.
-- @param top = 25 | Sessions to show
-- @chart hbar x=title y=fresh_tokens,cache_read_tokens,output_tokens,requests,tool_calls
SELECT * FROM (
  SELECT title, fresh_tokens, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, requests, avg_context_tokens,
    tool_calls, tool_errors, subagents, prompts, project, worktree, git_branch, host, harness, client, model, origin, automation, first_ts, last_ts, session_id
  FROM (
    SELECT t.*, if(t.meta_title != '', t.meta_title, ifNull(ti.title, '')) AS title
    FROM (
      SELECT n_root AS session_id,
        min(n_first) AS first_ts, max(n_last) AS last_ts,
        argMin(n_meta_title, (n_sub, n_first)) AS meta_title,
        argMin(n_project, (n_sub, n_first)) AS project,
        argMin(n_worktree, (n_sub, n_first)) AS worktree,
        argMin(n_git_branch, (n_sub, n_first)) AS git_branch,
        argMin(n_cwd, (n_sub, n_first)) AS cwd,
        argMin(n_host, (n_sub, n_first)) AS host,
        argMin(n_harness, (n_sub, n_first)) AS harness,
        argMin(n_client, (n_sub, n_first)) AS client,
        argMin(n_model, (n_sub, n_first)) AS model,
        argMin(n_origin, (n_sub, n_first)) AS origin,
        argMin(n_automation, (n_sub, n_first)) AS automation,
        groupUniqArrayIf(n_model, n_model != '') AS models,
        idb_project_tickets(project, arrayDistinct(arrayFlatten(groupArray(n_tickets)))) AS tickets,
        arrayDistinct(arrayFlatten(groupArray(n_pr_refs))) AS pr_refs,
        countIf(n_sub) AS subagents,
        sum(n_prompts) AS prompts, sum(n_tool_calls) AS tool_calls, sum(n_tool_errors) AS tool_errors, sum(n_requests) AS requests,
        sum(n_input_tokens) AS input_tokens, sum(n_output_tokens) AS output_tokens,
        sum(n_cache_read_tokens) AS cache_read_tokens, sum(n_cache_write_tokens) AS cache_write_tokens,
        input_tokens + cache_write_tokens + output_tokens AS fresh_tokens,
        if(requests = 0, 0, round((input_tokens + cache_read_tokens + cache_write_tokens) / requests)) AS avg_context_tokens
      FROM (
        SELECT root_session_id AS n_root, session_id != root_session_id AS n_sub, first_ts AS n_first, last_ts AS n_last,
          meta_title AS n_meta_title, project AS n_project, worktree AS n_worktree, git_branch AS n_git_branch, cwd AS n_cwd, host AS n_host,
          harness AS n_harness, client AS n_client, model AS n_model, origin AS n_origin, automation AS n_automation, tickets AS n_tickets, pr_refs AS n_pr_refs,
          prompts AS n_prompts, tool_calls AS n_tool_calls, tool_errors AS n_tool_errors, requests AS n_requests,
          input_tokens AS n_input_tokens, output_tokens AS n_output_tokens,
          cache_read_tokens AS n_cache_read_tokens, cache_write_tokens AS n_cache_write_tokens
        FROM idb.sessions
      )
      GROUP BY n_root
    ) AS t
    LEFT JOIN (
      SELECT root_session_id,
        if(argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts, idb_useful_prompt(text)) AS t1 != '', t1,
           argMin(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts)) AS title
      FROM idb.parts
      WHERE session_id = root_session_id AND role = 'user' AND part_type = 'text'
      AND session_id NOT IN (SELECT session_id FROM idb.session_meta_preferred WHERE meta_title != '')
      GROUP BY root_session_id
    ) AS ti ON ti.root_session_id = t.session_id
  )
  WHERE last_ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND first_ts < toDateTime64({to:DateTime}, 3, 'UTC')
    AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
    AND ({host:String} = '' OR host = {host:String})
    AND ({harness:String} = '' OR harness = {harness:String})
    AND ({client:String} = '' OR client = {client:String})
    AND ({model:String} = '' OR has(models, {model:String}))
    AND ({ticket:String} = '' OR has(tickets, {ticket:String}))
    AND ({pr:String} = '' OR has(pr_refs, {pr:String}))
    AND ({origin:String} = '' OR origin = {origin:String})
  ORDER BY fresh_tokens DESC
  LIMIT {top:UInt32}
)
ORDER BY fresh_tokens DESC
