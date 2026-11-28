-- @title Sessions grouped by parent session
-- @description The Sessions list grouped by parent session: a session that another session started or continued joins the group of that session. Each group shows the totals of its sessions.
-- Detail: The rows, filters, sort keys and ranges of sessions_list.sql, one row per group. A session that T3 Code started from another session or continued from it (idb.links kind delegated or continuation) joins the group of that session, and a chain of such links is one group (up to 16 steps). Each linked session has one parent: the link that session_cards.sql picks for started_by, moved to the top-level session of its node (idb.agents), so the group and the "started by" or "continued from" line of the agent line agree. A group is in the list when at least one of its sessions passes the time range, the filters, the search and the ranges. The group then holds all of its sessions, so the hierarchy stays whole. The title, project, branch, host and the other names of a group row come from its head: the session at the start of the chain, else the oldest session of the group when the start is not recorded. The numbers are totals over all sessions of the group: last_ts is the newest activity, first_ts the oldest, duration_s the sum of the session durations, and the counts and token parts are sums. cache_hit_rate and avg_context_tokens come from the summed token parts and requests, never from an average of rates. flags are the flags of the head session alone, against the 95th percentile of the trees in the time range and filters (p95_* columns, as in sessions_list.sql). member_count is the number of sessions in the group. members holds every session of a group with more than one session (the head too), oldest first: parent_id (the session that started or continued it, empty for none), depth (steps to the start of the chain), matched (1 when the session itself passes the time range, the filters, the search and the ranges), its own totals and its own flags, so the page can nest each child session under its parent and open the group at a session that matches. total_rows is the number of groups on all pages, total_sessions the number of sessions in them. Sort and paging work on the groups.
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
-- @hidden
WITH (
    -- The starter of each session: the link of session_cards.sql starters (same kinds, same pick), its parent moved to the top-level session of that node.
    SELECT CAST((groupArray(child), groupArray(parent)), 'Map(String, String)')
    FROM (
      SELECT l.child AS child, if(ifNull(a.root, '') != '', a.root, l.starter) AS parent
      FROM (
        SELECT child_id AS child, argMin(parent_id, tuple(source = 't3-code', spawn_ref = '', ts, parent_id)) AS starter
        FROM idb.links WHERE kind IN ('delegated', 'continuation') AND child_id != parent_id GROUP BY child_id
      ) AS l
      LEFT JOIN (SELECT session_id, any(root_session_id) AS root FROM idb.agents WHERE session_id IN (
        SELECT parent_id FROM idb.links WHERE kind IN ('delegated', 'continuation')) GROUP BY session_id) AS a ON a.session_id = l.starter
      WHERE parent != child
    )
  ) AS continues
SELECT head.session_id AS session_id, head.title AS title,
  arrayMin(arrayMap(m -> m.first_ts, group_members)) AS first_ts, arrayMax(arrayMap(m -> m.last_ts, group_members)) AS last_ts,
  arraySum(arrayMap(m -> m.duration_s, group_members)) AS duration_s,
  head.project AS project, head.worktree AS worktree, head.git_branch AS git_branch, head.cwd AS cwd, head.host AS host, head.harness AS harness,
  head.client AS client, head.model AS model, head.origin AS origin, head.automation AS automation, head.repo AS repo, head.provider AS provider,
  arrayDistinct(arrayFlatten(arrayMap(m -> m.models, group_members))) AS models,
  arrayDistinct(arrayFlatten(arrayMap(m -> m.tickets, group_members))) AS tickets,
  arrayDistinct(arrayFlatten(arrayMap(m -> m.pr_refs, group_members))) AS pr_refs,
  arraySum(arrayMap(m -> m.subagents, group_members)) AS subagents, arraySum(arrayMap(m -> m.prompts, group_members)) AS prompts,
  arraySum(arrayMap(m -> m.tool_calls, group_members)) AS tool_calls, arraySum(arrayMap(m -> m.tool_errors, group_members)) AS tool_errors,
  arraySum(arrayMap(m -> m.requests, group_members)) AS requests,
  arraySum(arrayMap(m -> m.input_tokens, group_members)) AS input_tokens, arraySum(arrayMap(m -> m.cache_write_tokens, group_members)) AS cache_write_tokens,
  arraySum(arrayMap(m -> m.cache_read_tokens, group_members)) AS cache_read_tokens, arraySum(arrayMap(m -> m.output_tokens, group_members)) AS output_tokens,
  input_tokens + cache_write_tokens + output_tokens AS fresh_tokens,
  if(requests = 0, 0, round((input_tokens + cache_read_tokens + cache_write_tokens) / requests)) AS avg_context_tokens,
  if(input_tokens + cache_read_tokens + cache_write_tokens = 0, 0, cache_read_tokens / (input_tokens + cache_read_tokens + cache_write_tokens)) AS cache_hit_rate,
  head.flags AS flags, length(group_members) AS member_count, if(member_count > 1, group_members, []) AS members,
  g_p95_avg_context AS p95_avg_context, g_p95_requests AS p95_requests, g_p95_cache_reads AS p95_cache_reads, g_p95_tool_errors AS p95_tool_errors,
  count() OVER () AS total_rows, sum(member_count) OVER () AS total_sessions
FROM (
  SELECT chain_root, argMin(member, head_key) AS head, arraySort(m -> (m.first_ts, m.session_id), groupArray(member)) AS group_members,
    any(p95_avg_context) AS g_p95_avg_context, any(p95_requests) AS g_p95_requests, any(p95_cache_reads) AS g_p95_cache_reads, any(p95_tool_errors) AS g_p95_tool_errors
  FROM (
    SELECT chain_root, selected, p95_avg_context, p95_requests, p95_cache_reads, p95_tool_errors, (depth, first_ts, session_id) AS head_key,
      arrayFilter(x -> x != '', [if(avg_context_tokens > p95_avg_context AND avg_context_tokens > 0, 'avg_context', ''),
        if(requests > p95_requests AND requests > 0, 'requests', ''), if(cache_read_tokens > p95_cache_reads AND cache_read_tokens > 0, 'cache_reads', ''),
        if(tool_errors > p95_tool_errors AND tool_errors > 0, 'tool_errors', '')]) AS tree_flags,
      CAST(tuple(session_id, parent_id, depth, toUInt8(selected), title, first_ts, last_ts, duration_s, project, worktree, git_branch, cwd, host, harness, client, model,
          origin, automation, repo, provider, models, tickets, pr_refs, subagents, prompts, tool_calls, tool_errors, requests, input_tokens,
          cache_write_tokens, cache_read_tokens, output_tokens, fresh_tokens, avg_context_tokens, cache_hit_rate, tree_flags),
        'Tuple(session_id String, parent_id String, depth UInt8, matched UInt8, title String, first_ts DateTime64(3, ''UTC''), last_ts DateTime64(3, ''UTC''), duration_s UInt64, project String, worktree String, git_branch String, cwd String, host String, harness String, client String, model String, origin String, automation String, repo String, provider String, models Array(String), tickets Array(String), pr_refs Array(String), subagents UInt64, prompts UInt64, tool_calls UInt64, tool_errors UInt64, requests UInt64, input_tokens UInt64, cache_write_tokens UInt64, cache_read_tokens UInt64, output_tokens UInt64, fresh_tokens UInt64, avg_context_tokens Float64, cache_hit_rate Float64, flags Array(String))') AS member
    FROM (
      SELECT *,
        quantileExactIf(0.95)(avg_context_tokens, in_range) OVER () AS p95_avg_context, quantileExactIf(0.95)(requests, in_range) OVER () AS p95_requests,
        quantileExactIf(0.95)(cache_read_tokens, in_range) OVER () AS p95_cache_reads, quantileExactIf(0.95)(tool_errors, in_range) OVER () AS p95_tool_errors
      FROM (
        SELECT *,
          arrayFold((acc, step) -> if(mapContains(continues, acc.1), (continues[acc.1], toUInt8(acc.2 + 1)), acc), range(16), (session_id, toUInt8(0))) AS walk,
          walk.1 AS chain_root, walk.2 AS depth,
          if(mapContains(continues, session_id), continues[session_id], '') AS parent_id,
          last_ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND first_ts < toDateTime64({to:DateTime}, 3, 'UTC')
            AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
            AND ({host:String} = '' OR host = {host:String})
            AND ({harness:String} = '' OR harness = {harness:String})
            AND ({client:String} = '' OR client = {client:String})
            AND ({model:String} = '' OR has(models, {model:String}))
            AND ({ticket:String} = '' OR has(tickets, {ticket:String}))
            AND ({pr:String} = '' OR has(pr_refs, {pr:String}))
            AND ({origin:String} = '' OR origin = {origin:String}) AS in_range,
          in_range
            AND ({search:String} = '' OR positionCaseInsensitiveUTF8(
              concat(title, ' ', session_id, ' ', project, ' ', worktree, ' ', git_branch, ' ', cwd, ' ', repo, ' ', host, ' ', model, ' ', client, ' ',
                     automation, ' ', arrayStringConcat(tickets, ' '), ' ', arrayStringConcat(pr_refs, ' ')), {search:String}) > 0)
            AND fresh_tokens >= {min_fresh_tokens:UInt64} AND ({max_fresh_tokens:UInt64} = 0 OR fresh_tokens < {max_fresh_tokens:UInt64})
            AND cache_read_tokens >= {min_cache_read_tokens:UInt64} AND ({max_cache_read_tokens:UInt64} = 0 OR cache_read_tokens < {max_cache_read_tokens:UInt64})
            AND subagents >= {min_subagents:UInt64} AND ({max_subagents:UInt64} = 0 OR subagents < {max_subagents:UInt64})
            AND tool_calls >= {min_tool_calls:UInt64} AND ({max_tool_calls:UInt64} = 0 OR tool_calls < {max_tool_calls:UInt64})
            AND duration_s >= {min_duration_s:UInt64} AND ({max_duration_s:UInt64} = 0 OR duration_s < {max_duration_s:UInt64}) AS selected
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
      )
    )
  )
  GROUP BY chain_root
  HAVING countIf(selected) > 0
)
ORDER BY if({asc:UInt8} = 1, toFloat64({sort:Identifier}), -toFloat64({sort:Identifier})), last_ts DESC, session_id
