-- @title Sessions
-- @description Sessions in the time range, with totals that include subagents. Flags mark session trees above the 95th percentile.
-- Detail: Uses the application title when available, else the first useful prompt (idb_useful_prompt), else the first prompt. Top-level sessions active in the time range, as a leaderboard. Totals include all subagents. Sort by a metric (largest first) or by the last activity (newest first, the default). Tokens come as four parts (uncached input, cache writes, cache reads, output) plus fresh tokens (input + cache writes + output), requests and the average context per request. flags names the metrics where the tree is above the 95th percentile of the trees in the time range and filters (p95_* columns): avg_context, requests, cache_reads, tool_errors. cache_hit_rate is the share of the input side read from the cache: cache reads / (uncached input + cache reads + cache writes), 0 with no input (Home: Cached input %). The min and max values keep trees in a range, for example a bucket of the Distributions charts; max = 0 means no upper limit. origin is the origin of the top-level session. total_rows is the number of sessions on all pages. tickets follow the ticket rule (idb_project_tickets in stack/sql/097-projects.sql). repo (owner/name of the git remote) and provider come from the top-level session. models lists every model of the tree.
-- @sort last_ts fresh_tokens output_tokens cache_read_tokens cache_hit_rate avg_context_tokens requests subagents tool_calls tool_errors prompts duration_s first_ts
-- @param search = | Title, folder, branch, ticket, PR or ID contains
-- @param asc = 0 | Smallest first (1 = yes)
-- @param min_fresh_tokens = 0 | Fresh tokens at least
-- @param max_fresh_tokens = 0 | Fresh tokens below (0 = no limit)
-- @param min_cache_read_tokens = 0 | Cache reads at least
-- @param max_cache_read_tokens = 0 | Cache reads below (0 = no limit)
-- @param min_subagents = 0 | Subagents at least
-- @param max_subagents = 0 | Subagents below (0 = no limit)
-- @param min_tool_calls = 0 | Tool calls at least
-- @param max_tool_calls = 0 | Tool calls below (0 = no limit)
-- @param min_duration_s = 0 | Duration at least (seconds)
-- @param max_duration_s = 0 | Duration below (seconds, 0 = no limit)
-- @paged 100
SELECT session_id, title, first_ts, last_ts, duration_s, project, worktree, git_branch, cwd, host, harness, client, model, origin, automation,
  repo, provider, models,
  tickets, pr_refs, subagents, prompts, tool_calls, tool_errors, requests,
  input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, fresh_tokens, avg_context_tokens, cache_hit_rate,
  arrayFilter(x -> x != '', [if(avg_context_tokens > p95_avg_context AND avg_context_tokens > 0, 'avg_context', ''),
    if(requests > p95_requests AND requests > 0, 'requests', ''), if(cache_read_tokens > p95_cache_reads AND cache_read_tokens > 0, 'cache_reads', ''),
    if(tool_errors > p95_tool_errors AND tool_errors > 0, 'tool_errors', '')]) AS flags,
  p95_avg_context, p95_requests, p95_cache_reads, p95_tool_errors,
  count() OVER () AS total_rows
FROM (
  SELECT *,
    quantileExact(0.95)(avg_context_tokens) OVER () AS p95_avg_context, quantileExact(0.95)(requests) OVER () AS p95_requests,
    quantileExact(0.95)(cache_read_tokens) OVER () AS p95_cache_reads, quantileExact(0.95)(tool_errors) OVER () AS p95_tool_errors
  FROM (
    SELECT t.*, if(t.meta_title != '', t.meta_title, if(ifNull(ti.title, '') != '', ti.title, ifNull(ti.first_prompt, ''))) AS title
    FROM (
      SELECT n_root AS session_id,
        min(n_first) AS first_ts, max(n_last) AS last_ts,
        toUInt64(greatest(0, dateDiff('second', first_ts, last_ts))) AS duration_s,
        argMin(n_meta_title, (n_sub, n_first)) AS meta_title,
        argMin(n_project, (n_sub, n_first)) AS project,
        argMin(n_worktree, (n_sub, n_first)) AS worktree,
        argMin(n_git_branch, (n_sub, n_first)) AS git_branch,
        argMin(n_cwd, (n_sub, n_first)) AS cwd,
        argMin(n_repo, (n_sub, n_first)) AS repo,
        argMin(n_provider, (n_sub, n_first)) AS provider,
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
        if(requests = 0, 0, round((input_tokens + cache_read_tokens + cache_write_tokens) / requests)) AS avg_context_tokens,
        if(input_tokens + cache_read_tokens + cache_write_tokens = 0, 0, cache_read_tokens / (input_tokens + cache_read_tokens + cache_write_tokens)) AS cache_hit_rate
      FROM (
        SELECT root_session_id AS n_root, session_id != root_session_id AS n_sub, first_ts AS n_first, last_ts AS n_last,
          meta_title AS n_meta_title, project AS n_project, worktree AS n_worktree, git_branch AS n_git_branch, cwd AS n_cwd, repo AS n_repo, provider AS n_provider, host AS n_host,
          harness AS n_harness, client AS n_client, model AS n_model, origin AS n_origin, automation AS n_automation,
          tickets AS n_tickets, pr_refs AS n_pr_refs,
          prompts AS n_prompts, tool_calls AS n_tool_calls, tool_errors AS n_tool_errors, requests AS n_requests,
          input_tokens AS n_input_tokens, output_tokens AS n_output_tokens,
          cache_read_tokens AS n_cache_read_tokens, cache_write_tokens AS n_cache_write_tokens
        FROM idb.sessions
      )
      GROUP BY n_root
    ) AS t
    LEFT JOIN (
      SELECT root_session_id,
        argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts, idb_useful_prompt(text)) AS title,
        argMin(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts) AS first_prompt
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
)
WHERE ({search:String} = '' OR positionCaseInsensitiveUTF8(
        concat(title, ' ', session_id, ' ', project, ' ', worktree, ' ', git_branch, ' ', cwd, ' ', repo, ' ', host, ' ', model, ' ', client, ' ',
               automation, ' ', arrayStringConcat(tickets, ' '), ' ', arrayStringConcat(pr_refs, ' ')), {search:String}) > 0)
  AND fresh_tokens >= {min_fresh_tokens:UInt64} AND ({max_fresh_tokens:UInt64} = 0 OR fresh_tokens < {max_fresh_tokens:UInt64})
  AND cache_read_tokens >= {min_cache_read_tokens:UInt64} AND ({max_cache_read_tokens:UInt64} = 0 OR cache_read_tokens < {max_cache_read_tokens:UInt64})
  AND subagents >= {min_subagents:UInt64} AND ({max_subagents:UInt64} = 0 OR subagents < {max_subagents:UInt64})
  AND tool_calls >= {min_tool_calls:UInt64} AND ({max_tool_calls:UInt64} = 0 OR tool_calls < {max_tool_calls:UInt64})
  AND duration_s >= {min_duration_s:UInt64} AND ({max_duration_s:UInt64} = 0 OR duration_s < {max_duration_s:UInt64})
ORDER BY if({asc:UInt8} = 1, toFloat64({sort:Identifier}), -toFloat64({sort:Identifier})), last_ts DESC, session_id
