-- Body of idb.links_mv. Parent links from three kinds of raw line (spec unified-explorer U15, "Data model"):
-- - the first line (offset 0) of a Claude subagent file or an Antigravity subagent transcript, or a Codex thread's own session_meta line, of a node with a parent:
--   its native link (kind workflow_agent when the parent is a Workflow run wf_…, else subagent). bin/idb fills the context
--   columns before the first line, so one row per node holds the child's start time.
--   The first line of a Workflow run's journal.jsonl (session_id wf_…) gives a fallback workflow link to the main session,
--   with no spawn_ref, for a run whose Workflow call line is missing.
-- - a Claude user line whose toolUseResult names a Workflow run (runId wf_…): the run under the session that made the call,
--   spawn_ref = the Workflow call id, detail = the toolUseResult (workflowName, summary, taskId, status).
-- - a link record that bin/idb ships from T3 Code (harness link, bin/idb t3_links).
SELECT host, l.1 AS child_id, l.2 AS parent_id,
  -- The child's native root: from a transcript line, its own root (for a Workflow call line, the caller's root); for a T3 Code link, the
  -- child itself when it is a top-level session (delegated, continued), else the parent session.
  multiIf(harness != 'link', if(parent_session_id != '', parent_session_id, session_id), l.3 IN ('delegated', 'continuation'), l.1, l.2) AS root_id,
  l.3 AS kind, l.4 AS source, l.5 AS spawn_ref, ts, l.6 AS detail, ingested_at
FROM __SRC__
ARRAY JOIN multiIf(
  harness = 'link',
    [(JSONExtractString(line, 'child_id'), JSONExtractString(line, 'parent_id'), JSONExtractString(line, 'kind'), JSONExtractString(line, 'source'),
      JSONExtractString(line, 'spawn_ref'), JSONExtractRaw(line, 'detail'))],
  harness = 'claude-code' AND JSONExtractString(line, 'type') = 'user' AND startsWith(JSONExtractString(line, 'toolUseResult', 'runId'), 'wf_'),
    [(JSONExtractString(line, 'toolUseResult', 'runId'), session_id, 'workflow', 'claude-code',
      JSONExtractString(arrayFirst(b -> JSONExtractString(b, 'type') = 'tool_result', JSONExtractArrayRaw(line, 'message', 'content')), 'tool_use_id'),
      JSONExtractRaw(line, 'toolUseResult'))],
  parent_session_id != '' AND harness IN ('claude-code', 'antigravity') AND offset = 0,
    [(session_id, if(parent_agent_id != '', parent_agent_id, parent_session_id),
      multiIf(startsWith(session_id, 'wf_'), 'workflow', startsWith(parent_agent_id, 'wf_'), 'workflow_agent', 'subagent'), harness, spawn_tool_call_id, '{}')],
  parent_session_id != '' AND harness = 'codex' AND JSONExtractString(line, 'type') = 'session_meta' AND JSONExtractString(line, 'payload', 'id') = session_id,
    [(session_id, if(parent_agent_id != '', parent_agent_id, parent_session_id), 'subagent', harness, spawn_tool_call_id,
      JSONExtractRaw(line, 'payload', 'source'))],
  CAST([], 'Array(Tuple(String, String, String, String, String, String))')) AS l
WHERE l.1 != '' AND l.2 != '' AND l.1 != l.2
