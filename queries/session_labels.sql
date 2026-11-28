-- @title Session labels
-- @description The title, agent program, tickets, branch, project, model, summary and subagent type of each listed session.
-- Detail: The facts that name each listed session (top-level or subagent): the title and its source (ai, t3-code or claude-desktop for an application or AI title, prompt for the first useful prompt, empty for none), agent program (harness), tickets, worktree, branch, project, agent type and description, the title of the root session and the start time. The app builds the display title from these facts (app/src/data/session-label.ts).
-- @param ids | Session IDs, separated by commas
-- @hidden
WITH requested AS (SELECT arrayJoin(splitByChar(',', {ids:String})) AS session_id),
nodes AS (
  SELECT session_id FROM requested
  UNION DISTINCT SELECT root_session_id FROM idb.parts WHERE session_id IN requested
),
meta AS (
  SELECT session_id, meta_title, meta_title_source FROM idb.session_meta_preferred
  WHERE session_id IN nodes AND meta_title != ''
),
prompts AS (
  SELECT session_id,
    argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts, idb_useful_prompt(text)) AS useful_prompt,
    if(useful_prompt != '', useful_prompt, argMin(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts)) AS prompt_title,
    argMinIf(leftUTF8(trim(replaceRegexpAll(task, '\\s+', ' ')), 320), ts, idb_useful_prompt(task)) AS summary
  FROM (
    -- The summary reads the task of a fork: a Claude Code fork's first prompt starts with a <fork-boilerplate> block, then "Your directive:" and the task.
    -- A session that T3 Code moved to another provider replays the thread's prompts, each after a "[Historical user; thread=…]" header: the summary drops the header.
    SELECT session_id, ts, text,
      replaceRegexpOne(replaceRegexpOne(text, '(?s)^\\s*(?:<fork-boilerplate>.*?</fork-boilerplate>\\s*|<system-reminder>.*?</system-reminder>\\s*|\\[Historical user; [^\\]\\n]*\\]\\s*)+', ''), '^Your directive:\\s*', '') AS task
    FROM idb.parts
    WHERE session_id IN nodes AND role = 'user' AND part_type = 'text'
  )
  GROUP BY session_id
),
titles AS (
  SELECT n.session_id AS session_id,
    if(m.meta_title != '', m.meta_title, p.prompt_title) AS title,
    if(m.meta_title != '', m.meta_title_source, if(p.prompt_title != '', 'prompt', '')) AS title_source,
    p.summary AS summary
  FROM nodes AS n
  LEFT JOIN meta AS m ON m.session_id = n.session_id
  LEFT JOIN prompts AS p ON p.session_id = n.session_id
)
SELECT s.session_id AS session_id, s.root_session_id AS root_session_id,
  toString(s.harness) AS harness,
  t.title AS title, t.title_source AS title_source,
  idb_project_tickets(s.project, s.tickets) AS tickets,
  if(s.worktree != '', s.worktree, s.meta_worktree) AS worktree,
  if(s.git_branch != '', s.git_branch, s.meta_branch) AS git_branch,
  s.project AS project,
  if(s.session_id = s.root_session_id, '', ifNull(toString(s.agent_type), '')) AS agent_type,
  if(s.session_id = s.root_session_id, '', ifNull(s.agent_description, '')) AS agent_description,
  r.title AS root_title, r.title_source AS root_title_source,
  s.first_ts AS first_ts,
  t.summary AS summary,
  toString(s.model) AS model
FROM idb.sessions AS s
LEFT JOIN titles AS t ON t.session_id = s.session_id
LEFT JOIN titles AS r ON r.session_id = s.root_session_id
WHERE s.session_id IN requested
