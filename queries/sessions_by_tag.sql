-- @title Sessions by tag
-- @description The sessions that have a tag, for all time. The filters do not apply.
-- Detail: The top-level sessions that have the tag, on the session or on one of its parts (subagents included), for all time and every origin: the filter bar does not apply. The columns are those of sessions_list without the 95th-percentile columns and flags. tagged_at is the newest tag link of the tree and tagged_parts the number of tagged parts. Sort and search work as in sessions_list. total_rows is the number of sessions on all pages.
-- @sort last_ts fresh_tokens output_tokens cache_read_tokens cache_hit_rate avg_context_tokens requests subagents tool_calls tool_errors prompts duration_s first_ts
-- @param tag | Tag
-- @param search = | Title, folder, branch, ticket, PR or ID contains
-- @param asc = 0 | Smallest first (1 = yes)
-- @paged 100
WITH tagged AS (
  SELECT s.root_session_id AS root, max(l.updated_at) AS tagged_at, toUInt32(countIf(l.part_uid != '')) AS tagged_parts
  FROM (SELECT session_id, part_uid, updated_at FROM ai.tag_links FINAL WHERE deleted = 0 AND tag = {tag:String}) AS l
  INNER JOIN (SELECT session_id, root_session_id FROM idb.sessions) AS s ON s.session_id = l.session_id
  GROUP BY root
)
SELECT session_id, title, first_ts, last_ts, duration_s, project, worktree, git_branch, cwd, host, harness, client, model, origin, automation,
  tickets, pr_refs, subagents, prompts, tool_calls, tool_errors, requests,
  input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, fresh_tokens, avg_context_tokens, cache_hit_rate,
  tagged_at, tagged_parts,
  count() OVER () AS total_rows
FROM (
  SELECT t.*, g.tagged_at AS tagged_at, g.tagged_parts AS tagged_parts,
    if(t.meta_title != '', t.meta_title, if(ifNull(ti.title, '') != '', ti.title, ifNull(ti.first_prompt, ''))) AS title
  FROM (
    SELECT n_root AS session_id,
      min(n_first) AS first_ts, max(n_last) AS last_ts,
      toUInt64(greatest(0, dateDiff('second', first_ts, last_ts))) AS duration_s,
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
        meta_title AS n_meta_title, project AS n_project, worktree AS n_worktree, git_branch AS n_git_branch, cwd AS n_cwd, host AS n_host,
        harness AS n_harness, client AS n_client, model AS n_model, origin AS n_origin, automation AS n_automation,
        tickets AS n_tickets, pr_refs AS n_pr_refs,
        prompts AS n_prompts, tool_calls AS n_tool_calls, tool_errors AS n_tool_errors, requests AS n_requests,
        input_tokens AS n_input_tokens, output_tokens AS n_output_tokens,
        cache_read_tokens AS n_cache_read_tokens, cache_write_tokens AS n_cache_write_tokens
      FROM idb.sessions
      WHERE root_session_id IN (SELECT root FROM tagged)
    )
    GROUP BY n_root
  ) AS t
  INNER JOIN tagged AS g ON g.root = t.session_id
  LEFT JOIN (
    SELECT root_session_id,
      argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts, idb_useful_prompt(text)) AS title,
      argMin(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts) AS first_prompt
    FROM idb.parts
    WHERE root_session_id IN (SELECT root FROM tagged) AND session_id = root_session_id AND role = 'user' AND part_type = 'text'
    GROUP BY root_session_id
  ) AS ti ON ti.root_session_id = t.session_id
)
WHERE {search:String} = '' OR positionCaseInsensitiveUTF8(
    concat(title, ' ', session_id, ' ', project, ' ', worktree, ' ', git_branch, ' ', cwd, ' ', host, ' ', model, ' ', client, ' ',
           automation, ' ', arrayStringConcat(tickets, ' '), ' ', arrayStringConcat(pr_refs, ' ')), {search:String}) > 0
ORDER BY if({asc:UInt8} = 1, toFloat64({sort:Identifier}), -toFloat64({sort:Identifier})), last_ts DESC, session_id
