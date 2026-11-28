-- @title Distributions per session tree
-- @description The number of session trees in each size range of fresh tokens, cache reads, subagents, tool calls and duration. A session tree is a session with all its subagents.
-- Detail: How many session trees fall in each bucket of fresh tokens (uncached input + cache writes + output), cache reads, subagents, tool calls and duration (first to last activity). A tree is a top-level session with all its subagents. Buckets: lo is included, hi is not; hi = 0 means no upper limit. Every bucket is listed, also when it is empty.
-- @chart bar x=metric,lo y=trees
WITH
  [0, 1, 1000, 10000, 100000, 1000000, 10000000, 100000000, 1000000000, 10000000000] AS token_lows,
  [0, 1, 2, 3, 6, 11, 21, 51, 101] AS subagent_lows,
  [0, 1, 10, 30, 100, 300, 1000, 3000, 10000] AS tool_call_lows,
  [0, 60, 300, 900, 3600, 10800, 28800, 86400, 259200, 604800] AS duration_lows
SELECT m.1 AS metric, toUInt8(b) AS bucket, toUInt64(m.2[b]) AS lo, toUInt64(if(b < length(m.2), m.2[b + 1], 0)) AS hi,
  countEqual(m.3, b) AS trees
FROM (
  SELECT
    groupArray(arrayCount(e -> e <= fresh_tokens, token_lows)) AS fresh_b,
    groupArray(arrayCount(e -> e <= cache_read_tokens, token_lows)) AS cache_read_b,
    groupArray(arrayCount(e -> e <= subagents, subagent_lows)) AS subagents_b,
    groupArray(arrayCount(e -> e <= tool_calls, tool_call_lows)) AS tool_calls_b,
    groupArray(arrayCount(e -> e <= duration_s, duration_lows)) AS duration_b
  FROM (
    SELECT n_root,
      min(n_first) AS first_ts, max(n_last) AS last_ts,
      argMin(n_project, (n_sub, n_first)) AS project,
      argMin(n_host, (n_sub, n_first)) AS host,
      argMin(n_harness, (n_sub, n_first)) AS harness,
      argMin(n_client, (n_sub, n_first)) AS client,
      groupUniqArrayIf(n_model, n_model != '') AS models,
      idb_project_tickets(project, arrayDistinct(arrayFlatten(groupArray(n_tickets)))) AS tickets,
      arrayDistinct(arrayFlatten(groupArray(n_pr_refs))) AS pr_refs,
      countIf(n_sub) AS subagents, sum(n_tool_calls) AS tool_calls,
      sum(n_fresh) AS fresh_tokens, sum(n_cache_read) AS cache_read_tokens,
      argMin(n_origin, (n_sub, n_first)) AS origin,
      toUInt64(greatest(0, dateDiff('second', first_ts, last_ts))) AS duration_s
    FROM (
      SELECT root_session_id AS n_root, session_id != root_session_id AS n_sub, first_ts AS n_first, last_ts AS n_last,
        project AS n_project, host AS n_host, harness AS n_harness, client AS n_client, model AS n_model,
        tickets AS n_tickets, pr_refs AS n_pr_refs, tool_calls AS n_tool_calls,
        input_tokens + cache_write_tokens + output_tokens AS n_fresh, cache_read_tokens AS n_cache_read, origin AS n_origin
      FROM idb.sessions
    )
    GROUP BY n_root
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
ARRAY JOIN [('fresh_tokens', token_lows, fresh_b), ('cache_read_tokens', token_lows, cache_read_b), ('subagents', subagent_lows, subagents_b),
            ('tool_calls', tool_call_lows, tool_calls_b), ('duration_s', duration_lows, duration_b)] AS m
ARRAY JOIN arrayEnumerate(m.2) AS b
ORDER BY metric, bucket
