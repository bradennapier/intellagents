-- Views read only the tables above. Saved queries (queries/*.sql) build on these.
-- A resumed Claude session repeats message.id in a new file: count each request once, owned by its first session.
CREATE OR REPLACE VIEW idb.usage_unique AS
SELECT request_uid,
  min(t0) AS ts, argMin(host, t0) AS host, argMin(harness, t0) AS harness, argMin(client, t0) AS client,
  argMin(provider, t0) AS provider, argMin(model, t0) AS model, argMin(session_id, t0) AS session_id,
  argMin(root_session_id, t0) AS root_session_id, argMin(project, t0) AS project,
  any(input_tokens) AS input_tokens, any(output_tokens) AS output_tokens, any(cache_read_tokens) AS cache_read_tokens,
  any(cache_write_tokens) AS cache_write_tokens, any(reasoning_tokens) AS reasoning_tokens
FROM (SELECT *, ts AS t0 FROM idb.usage FINAL)
GROUP BY request_uid;

-- Who started a session. SDK and exec clients are programs (for example the security-guidance plugin, which runs one
-- Python SDK review per commit); the others are a person at a terminal, desktop app, T3 Code or phone.
CREATE OR REPLACE FUNCTION idb_session_origin AS (client) ->
  if(client IN ('sdk-py', 'sdk-ts', 'sdk-cli', 'codex_exec'), 'automated', 'interactive');

-- What an automated session was, from its first prompt.
CREATE OR REPLACE FUNCTION idb_session_automation AS (client, first_prompt) ->
  multiIf(idb_session_origin(client) = 'interactive', '',
          startsWith(first_prompt, 'Review this change for security vulnerabilities'), 'security-review',
          'script');

-- One row per session node (main session, Claude subagent, Codex thread). root_session_id groups a tree.
CREATE OR REPLACE VIEW idb.sessions AS
SELECT s.session_id AS session_id, a.parent_session_id AS parent_session_id, s.root_session_id AS root_session_id,
  a.parent_agent_id AS parent_agent_id, a.spawn_tool_call_id AS spawn_tool_call_id, a.agent_type AS agent_type, a.agent_description AS agent_description,
  s.first_ts AS first_ts, s.last_ts AS last_ts, s.host AS host, s.harness AS harness, s.client AS client, s.provider AS provider,
  s.profile AS profile, s.project AS project, s.repo AS repo, s.worktree AS worktree, s.git_branch AS git_branch, s.cwd AS cwd,
  s.tickets AS tickets, s.ticket_mentions AS ticket_mentions, s.pr_refs AS pr_refs, s.model AS model,
  ifNull(m.meta_title, '') AS meta_title, ifNull(m.meta_worktree, '') AS meta_worktree, ifNull(m.meta_branch, '') AS meta_branch,
  s.first_prompt AS first_prompt, idb_session_origin(s.client) AS origin, idb_session_automation(s.client, s.first_prompt) AS automation,
  s.parts AS parts, s.prompts AS prompts, s.tool_calls AS tool_calls, s.tool_errors AS tool_errors,
  ifNull(u.requests, 0) AS requests, ifNull(u.input_tokens, 0) AS input_tokens, ifNull(u.output_tokens, 0) AS output_tokens,
  ifNull(u.cache_read_tokens, 0) AS cache_read_tokens, ifNull(u.cache_write_tokens, 0) AS cache_write_tokens
FROM (
  SELECT session_id, any(root_session_id) AS root_session_id, min(ts) AS first_ts, max(ts) AS last_ts,
    any(host) AS host, any(harness) AS harness, anyIf(client, client != '') AS client, any(provider) AS provider, any(profile) AS profile,
    anyIf(project, project != '') AS project, anyIf(repo, repo != '') AS repo, anyLastIf(model, model != '') AS model,
    anyIf(worktree, worktree != '') AS worktree, anyLastIf(git_branch, git_branch NOT IN ('', 'HEAD')) AS git_branch, anyIf(cwd, cwd != '') AS cwd,
    arrayDistinct(arrayFlatten(groupArray(tickets))) AS tickets, arrayDistinct(arrayFlatten(groupArray(ticket_mentions))) AS ticket_mentions,
    arrayDistinct(arrayFlatten(groupArray(pr_refs))) AS pr_refs,
    argMinIf(left(text, 300), ts, role = 'user' AND part_type = 'text') AS first_prompt,
    uniqExact(part_uid) AS parts,
    uniqExactIf(part_uid, role = 'user' AND part_type = 'text') AS prompts,
    uniqExactIf(part_uid, part_type = 'tool_call') AS tool_calls,
    uniqExactIf(part_uid, part_type = 'tool_result' AND is_error = 1) AS tool_errors
  FROM idb.parts FINAL GROUP BY session_id
) AS s
LEFT JOIN idb.session_meta_preferred AS m ON m.session_id = s.session_id
LEFT JOIN (SELECT * FROM idb.agents FINAL) AS a ON a.session_id = s.session_id AND a.host = s.host
LEFT JOIN (
  SELECT session_id, count() AS requests, sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens,
    sum(cache_read_tokens) AS cache_read_tokens, sum(cache_write_tokens) AS cache_write_tokens
  FROM idb.usage_unique GROUP BY session_id
) AS u ON u.session_id = s.session_id
SETTINGS join_use_nulls = 1;
