-- @title Session cards
-- @description The facts that one row of the Sessions list shows for each listed session: models, agents, workflow runs, a snippet, tags, tickets and pull requests.
-- Detail: One row per requested top-level session (the ids of one sessions_list page, 100 or fewer). The tree is the session and every node with its root_session_id (subagents and workflow agents), plus the sessions that T3 Code delegated from a node of the tree (direct children only, their own tokens only). main: the harness, provider and models of the top-level session, each model with its requests and fresh tokens (uncached input + cache writes + output), largest first. A request copied into several sessions counts for the earliest one, as in idb.usage_unique. agents: the other nodes grouped by kind (subagent, delegated, workflow_agent), harness, provider, model (the node's model with the most fresh tokens) and agent type, largest first. workflows: one item per workflow run that a node of the tree launched. snippet: the newest AI summary note with its Markdown marks removed, else the first useful prompt that does not repeat the row title (the title of sessions_list.sql, compared in lower case on its first 160 characters, with each prompt counted once by part_uid, and without an application or AI title not a part of the first useful message), else the first 3 replies joined, cut to 320 characters (see snippet_source). snippet_md: the Markdown source of the same text (line breaks and marks kept, a summary without its session sentence), trimmed, 3 or more line breaks made 2, cut to 700 characters at a space or line break (idb_snippet_md); empty when snippet is empty. tickets: the branch and worktree tickets of the tree after the ticket rule (idb_project_tickets), else the first 3 prompt tickets after the rule (tickets_source = prompt). pr_refs: only refs that idb_pr_ref_valid accepts (no '../..#1', 'evil.example/x#1' or '-/-#0'). pr_refs: the 5 newest pull requests of the session's own repository (repo of the top-level session in the form owner/name, compared without case), pr_count all of them. other_pr_refs: the 10 newest pull requests of other repositories (all of them when repo is not owner/name), other_pr_count all of them. started_by: the session that delegated or continued this session in T3 Code (idb.links child_id = this session, parent_id = the starter), with its title by the sessions_list rule.
-- @param ids | Session IDs, separated by commas
-- @hidden
-- - Reads idb.parts twice (the tree by root_session_id, the prompt text by session_id), idb.usage twice (owner rule) and the small tables whole.
-- - ClickHouse computes a CTE again at each reference: each heavy CTE has one reference.
-- - No FINAL on parts and usage: uniqExact, min, max and argMax by offset are safe with unmerged duplicates. Prompt text is not:
--   texts groups the rows by part_uid first, so an unmerged copy of a prompt never counts as a second prompt.
WITH
  requested AS (SELECT arrayJoin(arrayFilter(x -> x != '', splitByChar(',', {ids:String}))) AS session_id),
  -- The subagent and workflow-agent nodes of the requested trees. idb.agents is small (about 9,000 rows).
  tree_agents AS (SELECT session_id FROM idb.agents FINAL WHERE root_session_id IN requested),
  -- Sessions that T3 Code delegated from a node of a requested tree: (child, card). One parent per child, by the walk rule of session_tree.sql.
  delegated AS (
    SELECT l.child AS child, if(l.parent IN requested, l.parent, a.root) AS card
    FROM (SELECT child_id AS child, argMin(parent_id, tuple(source = 't3-code', spawn_ref = '', ts, parent_id)) AS parent FROM idb.links
          WHERE kind = 'delegated' AND (parent_id IN requested OR parent_id IN tree_agents) GROUP BY child_id) AS l
    LEFT JOIN (SELECT session_id, any(root_session_id) AS root FROM idb.agents FINAL WHERE root_session_id IN requested GROUP BY session_id) AS a
      ON a.session_id = l.parent
  ),
  -- One row per node: the tree nodes and the delegated children. pr_seen and mentions keep the time of each value, for the order.
  nodes AS (
    SELECT p.session_id AS node, role.1 AS card, role.2 AS kind,
      p.harness AS harness, p.provider AS provider, p.project AS project, p.repo AS repo, p.tickets AS tickets,
      p.pr_seen AS pr_seen, p.mentions AS mentions, toString(ifNull(ag.agent_type, '')) AS agent_type
    FROM (
      SELECT session_id, any(root_session_id) AS root, any(harness) AS harness, any(provider) AS provider,
        anyIf(project, project != '') AS project, anyIf(repo, repo != '') AS repo,
        arrayDistinct(arrayFlatten(groupArray(tickets))) AS tickets,
        arrayFlatten(groupArrayIf(arrayMap(r -> (r, ts), pr_refs), notEmpty(pr_refs))) AS pr_seen,
        arrayFlatten(groupArrayIf(arrayMap(t -> (t, ts), ticket_mentions), notEmpty(ticket_mentions))) AS mentions
      FROM idb.parts
      WHERE root_session_id IN requested OR session_id IN (SELECT child FROM delegated)
      GROUP BY session_id
    ) AS p
    LEFT JOIN delegated AS d ON d.child = p.session_id
    LEFT JOIN (SELECT DISTINCT child_id FROM idb.links WHERE kind = 'workflow_agent' AND child_id IN tree_agents) AS w ON w.child_id = p.session_id
    LEFT JOIN (SELECT session_id, any(agent_type) AS agent_type FROM idb.agents FINAL WHERE session_id IN tree_agents GROUP BY session_id) AS ag ON ag.session_id = p.session_id
    -- A delegated child that is also on the page is the main node of its own card and a delegated node of its parent's card.
    ARRAY JOIN arrayFilter(x -> x.1 != '', [
      (if(p.root IN requested, p.root, ''), multiIf(p.session_id = p.root, 'main', w.child_id != '', 'workflow_agent', 'subagent')),
      (d.card, 'delegated')]) AS role
  ),
  -- Requests per (node, model). Each request counts for its earliest session, then the smallest session id (the owner rule of session_tree.sql).
  tokens AS (
    SELECT owner.1 AS node, owner.2 AS model, count() AS requests, sum(owner.3) AS fresh_tokens, sumMap([owner.4], [toUInt64(1)]) AS provider_counts
    FROM (
      SELECT request_uid, argMin(tuple(session_id, model, i + cw + o, provider), tuple(t, session_id)) AS owner
      FROM (
        SELECT session_id, request_uid, argMax(ts, offset) AS t, argMax(toString(model), offset) AS model, argMax(toString(provider), offset) AS provider, argMax(input_tokens, offset) AS i,
          argMax(cache_write_tokens, offset) AS cw, argMax(output_tokens, offset) AS o
        FROM idb.usage
        WHERE request_uid IN (SELECT request_uid FROM idb.usage WHERE root_session_id IN requested OR session_id IN (SELECT child FROM delegated))
        GROUP BY session_id, request_uid
      )
      GROUP BY request_uid
    )
    GROUP BY node, model
  ),
  -- One row per node with its models (most fresh tokens first) and its main model (the first one), read once into a scalar: three CTEs below read it.
  (SELECT groupArray(CAST((n.node, n.card, n.kind, n.harness, n.provider, n.project, n.repo, n.tickets, n.pr_seen, n.mentions, n.agent_type,
                           t.sources, t.models, if(empty(t.models), '', t.models[1].model), arraySum(m -> m.fresh_tokens, t.models)),
     'Tuple(node String, card String, kind String, harness String, provider String, project String, repo String, tickets Array(String), pr_seen Array(Tuple(String, DateTime64(3, \'UTC\'))), mentions Array(Tuple(String, DateTime64(3, \'UTC\'))), agent_type String, sources Array(Tuple(provider String, model String, requests UInt64)), models Array(Tuple(model String, requests UInt64, fresh_tokens UInt64)), top_model String, fresh_tokens UInt64)'))
   FROM nodes AS n
   LEFT JOIN (
     SELECT node, arrayFlatten(groupArray(arrayMap((p, r) -> (p, model, r), provider_counts.1, provider_counts.2))) AS sources,
            arrayReverseSort(m -> (m.fresh_tokens, m.requests),
              groupArray(CAST((model, requests, fresh_tokens), 'Tuple(model String, requests UInt64, fresh_tokens UInt64)'))) AS models
     FROM tokens GROUP BY node
   ) AS t ON t.node = n.node) AS node_list,
  node_rows AS (
    SELECT n.node AS node, n.card AS card, n.kind AS kind, n.harness AS harness, n.provider AS provider, n.project AS project, n.repo AS repo,
      n.tickets AS tickets, n.pr_seen AS pr_seen, n.mentions AS mentions, n.agent_type AS agent_type, n.models AS models, n.sources AS sources, n.top_model AS top_model,
      n.fresh_tokens AS fresh_tokens
    FROM (SELECT arrayJoin(node_list) AS n)
  ),
  -- Workflow runs that a node of a requested tree launched (not the T3 Code workflow links).
  runs AS (
    SELECT child_id AS run_id, any(if(parent_id IN requested, parent_id, '')) AS launcher, min(ts) AS link_ts,
      anyIf(JSONExtractString(detail, 'workflowName'), JSONExtractString(detail, 'workflowName') != '') AS workflow_name,
      anyIf(JSONExtractString(detail, 'summary'), JSONExtractString(detail, 'summary') != '') AS summary
    FROM idb.links
    WHERE kind = 'workflow' AND source != 't3-code' AND (parent_id IN requested OR parent_id IN tree_agents)
    GROUP BY child_id
  ),
  run_agents AS (SELECT DISTINCT parent_id AS run_id, child_id AS agent FROM idb.links WHERE kind = 'workflow_agent' AND parent_id IN (SELECT run_id FROM runs)),
  -- idb.workflow_events is small: phases in start order, the failed agents.
  run_events AS (
    SELECT workflow_id, arrayFilter(p -> p != '', arrayDistinct(arrayMap(x -> x.3, arraySort(groupArrayIf((file_key, offset, phase), event_type = 'started'))))) AS phases,
      uniqExactIf(agent_id, event_type = 'failed') AS failed_agents, uniqExactIf(agent_id, event_type = 'started') AS started_agents
    FROM idb.workflow_events FINAL WHERE workflow_id IN (SELECT run_id FROM runs) GROUP BY workflow_id
  ),
  -- Times of the workflow agents, from the stored lines.
  agent_times AS (
    SELECT session_id, min(ts) AS first_ts, max(ts) AS last_ts FROM idb.parts
    WHERE session_id IN (SELECT agent FROM run_agents) GROUP BY session_id
  ),
  workflows AS (
    SELECT card, arrayReverseSort(w -> w.first_ts, groupArray(CAST(
      (r.run_id, if(r.workflow_name != '', r.workflow_name, r.summary), r.summary, agents, ifNull(e.phases, []), models, fresh_tokens,
       if(g.first_seen > 0, g.first_seen, r.link_ts), if(g.last_seen > 0, g.last_seen, r.link_ts), ifNull(e.failed_agents, 0)),
      'Tuple(run_id String, name String, summary String, agents UInt64, phases Array(String), models Array(Tuple(model String, agents UInt64)), fresh_tokens UInt64, first_ts DateTime64(3, \'UTC\'), last_ts DateTime64(3, \'UTC\'), failed_agents UInt64)'))) AS items
    FROM (
      SELECT ra.run_id AS run_id, any(nr.card) AS card, uniqExact(ra.agent) AS agents, sum(nr.fresh_tokens) AS fresh_tokens,
        minIf(at.first_ts, at.first_ts > 0) AS first_seen, maxIf(at.last_ts, at.last_ts > 0) AS last_seen,
        groupArray(nr.top_model) AS agent_models,
        arrayReverseSort(m -> (m.2, m.1), arrayMap(k -> (k, toUInt64(countEqual(agent_models, k))), arrayDistinct(agent_models))) AS models
      FROM run_agents AS ra
      LEFT JOIN node_rows AS nr ON nr.node = ra.agent
      LEFT JOIN agent_times AS at ON at.session_id = ra.agent
      GROUP BY ra.run_id
    ) AS g
    INNER JOIN runs AS r ON r.run_id = g.run_id
    LEFT JOIN run_events AS e ON e.workflow_id = g.run_id
    WHERE g.card != ''
    GROUP BY card
  ),
  -- The trees folded to one row per card. main = the top node. agents = the other nodes, grouped.
  cards AS (
    SELECT card,
      anyIf(harness, kind = 'main') AS main_harness, anyIf(provider, kind = 'main') AS main_provider, anyIf(models, kind = 'main') AS main_models,
      anyIf(project, kind = 'main') AS project, anyIf(repo, kind = 'main') AS repo,
      arrayDistinct(arrayFlatten(groupArrayIf(tickets, kind != 'delegated'))) AS branch_tickets,
      arrayMap(x -> x.1, arraySort(x -> x.2, arrayFlatten(groupArrayIf(mentions, kind != 'delegated')))) AS mention_order,
      arrayFlatten(groupArrayIf(pr_seen, kind != 'delegated')) AS pr_seen
    FROM node_rows GROUP BY card
  ),
  -- Each recorded model request belongs to one child. A child can use more than one model or provider.
  child_models AS (
    SELECT card, arrayReverseSort(m -> m.requests, groupArray(CAST((harness, provider, model, requests),
      'Tuple(harness String, provider String, model String, requests UInt64)'))) AS items
    FROM (
      SELECT card, harness, src.provider AS provider, src.model AS model, sum(src.requests) AS requests
      FROM node_rows ARRAY JOIN sources AS src
      WHERE kind IN ('subagent', 'delegated') AND src.model NOT IN ('', '<synthetic>', '(none)')
      GROUP BY card, harness, src.provider, src.model
    ) GROUP BY card
  ),
  agent_groups AS (
    SELECT card, arrayReverseSort(g -> (g.fresh_tokens, g.nodes), groupArray(CAST((kind, harness, provider, top_model, agent_type, nodes, fresh_tokens),
      'Tuple(kind String, harness String, provider String, model String, agent_type String, nodes UInt64, fresh_tokens UInt64)'))) AS agents
    FROM (
      SELECT card, kind, harness, provider, top_model, if(kind = 'delegated', '', agent_type) AS agent_type, count() AS nodes, sum(fresh_tokens) AS fresh_tokens
      FROM node_rows WHERE kind != 'main' GROUP BY card, kind, harness, provider, top_model, agent_type
    )
    GROUP BY card
  ),
  -- The starter of each requested session: the best delegated or continuation link where it is the child.
  starters AS (
    SELECT child_id AS session_id, argMin(tuple(parent_id, toString(kind)), tuple(source = 't3-code', spawn_ref = '', ts, parent_id)) AS pick
    FROM idb.links WHERE kind IN ('delegated', 'continuation') AND child_id IN requested GROUP BY child_id
  ),
  -- Prompt and reply text of the requested sessions, one row per part_uid. useful = idb_useful_prompt, the title rule of sessions_list.sql.
  texts AS (
    SELECT session_id,
      arrayMap(x -> (x.1, x.3, x.4), arraySort(groupArrayIf((p_ts, part_uid, p_text, p_raw), p_role = 'user' AND p_useful))) AS useful,
      argMinIf(p_text, (p_ts, part_uid), p_role = 'user') AS first_prompt,
      -- The first 3 replies, so a short first reply ("I'll start by checking the repository.") still gives a snippet of 2 or 3 lines.
      groupArraySortedIf(3)((p_ts, part_uid, p_text, p_raw), p_role = 'assistant' AND p_text != '') AS first_replies,
      leftUTF8(arrayStringConcat(arrayMap(x -> x.3, first_replies), ' '), 320) AS first_reply,
      arrayStringConcat(arrayMap(x -> x.4, first_replies), '\n\n') AS first_reply_raw
    FROM (
      SELECT session_id, part_uid, min(ts) AS p_ts, any(role) AS p_role, any(leftUTF8(trim(replaceRegexpAll(body, '\\s+', ' ')), 320)) AS p_text,
        any(leftUTF8(body, 2000)) AS p_raw,
        any(idb_useful_prompt(body)) AS p_useful
      FROM (
        -- A session that T3 Code moved to another provider starts with the thread's history: each replayed prompt has a "[Historical user; thread=…]" header, which a snippet drops.
        SELECT session_id, part_uid, ts, role, replaceRegexpOne(text, '^\\s*\\[Historical user; [^\\]\\n]*\\]\\s*', '') AS body
        FROM idb.parts
        WHERE session_id IN requested AND part_type = 'text' AND role IN ('user', 'assistant')
      )
      GROUP BY session_id, part_uid
    )
    GROUP BY session_id
  ),
  -- The starters' titles: the meta title, else the first useful prompt, else the first prompt (sessions_list.sql), cut to 160 characters.
  starter_titles AS (
    SELECT s.session_id AS session_id, s.pick.1 AS parent, if(ifNull(pp.root, '') != '', pp.root, s.pick.1) AS parent_root, s.pick.2 AS kind,
      multiIf(ifNull(pm.meta_title, '') != '', pm.meta_title, ifNull(pp.useful_prompt, '') != '', pp.useful_prompt, ifNull(pp.first_prompt, '')) AS title
    FROM starters AS s
    LEFT JOIN (SELECT session_id, meta_title FROM idb.session_meta_preferred WHERE meta_title != '' AND session_id IN (SELECT pick.1 FROM starters)) AS pm ON pm.session_id = s.pick.1
    LEFT JOIN (
      SELECT session_id, any(root_session_id) AS root,
        argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts, idb_useful_prompt(text)) AS useful_prompt,
        argMin(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts) AS first_prompt
      FROM idb.parts WHERE session_id IN (SELECT pick.1 FROM starters) AND role = 'user' AND part_type = 'text' GROUP BY session_id
    ) AS pp ON pp.session_id = s.pick.1
  ),
  titles AS (SELECT session_id, meta_title FROM idb.session_meta_preferred WHERE meta_title != '' AND session_id IN requested),
  summaries AS (
    SELECT session_id, argMax(body, updated_at) AS body FROM ai.notes FINAL
    WHERE kind = 'summary' AND deleted = 0 AND session_id IN requested GROUP BY session_id
  ),
  tags AS (
    SELECT session_id, arraySort(groupUniqArray(tag)) AS tags FROM ai.tag_links FINAL
    WHERE deleted = 0 AND part_uid = '' AND session_id IN requested GROUP BY session_id
  )
SELECT session_id, main, agents, child_model_usage, workflows, snippet, snippet_source, snippet_md, tags, tickets, tickets_source, pr_refs, pr_count, other_pr_refs, other_pr_count, repo, started_by
FROM (
SELECT q.session_id AS session_id,
    CAST((c.main_harness, c.main_provider, ifNull(c.main_models, [])), 'Tuple(harness String, provider String, models Array(Tuple(model String, requests UInt64, fresh_tokens UInt64)))') AS main,
    ifNull(ag.agents, []) AS agents,
    ifNull(cm.items, []) AS child_model_usage,
    ifNull(wf.items, []) AS workflows,
    trim(replaceRegexpAll(ifNull(tm.meta_title, ''), '\\s+', ' ')) AS title_meta,
    ifNull(tx.useful, []) AS useful_prompts,
    -- The row title of sessions_list.sql: the application or AI title, else the first useful prompt, else the first prompt (160 characters).
    multiIf(title_meta != '', title_meta, notEmpty(useful_prompts), leftUTF8(useful_prompts[1].2, 160), leftUTF8(ifNull(tx.first_prompt, ''), 160)) AS row_title,
    -- A prompt title can be any text part of the first useful message (sessions_list.sql takes argMin by time, and parts of one message
    -- share it), so without an application or AI title every part with that time is skipped.
    arrayFirst(p -> leftUTF8(lowerUTF8(p.2), 160) != leftUTF8(lowerUTF8(row_title), 160) AND (title_meta != '' OR p.1 > useful_prompts[1].1),
               useful_prompts) AS other_pick,
    other_pick.2 AS other_prompt,
    leftUTF8(idb_summary_text(ifNull(sm.body, '')), 320) AS summary_text,
    multiIf(summary_text != '', summary_text, other_prompt != '', idb_markdown_text(other_prompt), idb_markdown_text(ifNull(tx.first_reply, ''))) AS snippet,
    multiIf(summary_text != '', 'summary', other_prompt != '', 'prompt', snippet != '', 'reply', '') AS snippet_source,
    -- The Markdown source of the same text (lines and marks kept, 700 characters), for the Streamdown renderer.
    multiIf(snippet = '', '', summary_text != '', idb_summary_md(ifNull(sm.body, '')), other_prompt != '', idb_snippet_md(other_pick.3),
            idb_snippet_md(ifNull(tx.first_reply_raw, ''))) AS snippet_md,
    ifNull(tg.tags, []) AS tags,
    idb_project_tickets(c.project, ifNull(c.branch_tickets, [])) AS tree_tickets,
    if(notEmpty(tree_tickets), tree_tickets, arraySlice(idb_project_tickets(c.project, arrayDistinct(ifNull(c.mention_order, []))), 1, 3)) AS tickets,
    multiIf(notEmpty(tree_tickets), 'branch', notEmpty(tickets), 'prompt', '') AS tickets_source,
    arrayMap(x -> x.1, arrayReverseSort(x -> x.2, arrayMap(r -> (r, arrayMax(arrayMap(y -> y.2, arrayFilter(y -> y.1 = r, c.pr_seen)))),
      arrayFilter(r -> idb_pr_ref_valid(r), arrayDistinct(arrayMap(y -> y.1, ifNull(c.pr_seen, []))))))) AS pr_all,
    if(match(ifNull(c.repo, ''), '^[\\w.-]+/[\\w.-]+$'), lowerUTF8(c.repo), '') AS own_repo,
    arrayFilter(r -> own_repo != '' AND lowerUTF8(splitByChar('#', r)[1]) = own_repo, pr_all) AS own_prs,
    arrayFilter(r -> NOT has(own_prs, r), pr_all) AS other_prs,
    arraySlice(own_prs, 1, 5) AS pr_refs, length(own_prs) AS pr_count,
    arraySlice(other_prs, 1, 10) AS other_pr_refs, length(other_prs) AS other_pr_count,
    ifNull(c.repo, '') AS repo,
    CAST((ifNull(st.parent, ''), ifNull(st.parent_root, ''), ifNull(st.title, ''), ifNull(st.kind, '')),
         'Tuple(session_id String, root_session_id String, title String, kind String)') AS started_by
  FROM requested AS q
  LEFT JOIN cards AS c ON c.card = q.session_id
  LEFT JOIN child_models AS cm ON cm.card = q.session_id
  LEFT JOIN agent_groups AS ag ON ag.card = q.session_id
  LEFT JOIN workflows AS wf ON wf.card = q.session_id
  LEFT JOIN texts AS tx ON tx.session_id = q.session_id
  LEFT JOIN titles AS tm ON tm.session_id = q.session_id
  LEFT JOIN summaries AS sm ON sm.session_id = q.session_id
  LEFT JOIN tags AS tg ON tg.session_id = q.session_id
  LEFT JOIN starter_titles AS st ON st.session_id = q.session_id
)
