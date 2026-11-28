-- Body of idb.workflow_events_mv. One row per record of a Workflow run's journal.jsonl, in file order (offset):
-- launched, started (agentId, label, phase; older runs have no label or phase), result (the agent's report), failed.
-- bin/idb gives journal lines session_id = the workflow id and parent_session_id = the main session. Records have no
-- timestamps, so the row ts is the file time and nothing here keeps it.
SELECT host, parent_session_id AS root_session_id, session_id AS workflow_id, file_key, offset,
  JSONExtractString(line, 'type') AS event_type, JSONExtractString(line, 'agentId') AS agent_id,
  JSONExtractString(line, 'label') AS label, JSONExtractString(line, 'phase') AS phase, JSONExtractString(line, 'key') AS event_key,
  if(JSONHas(line, 'result'), JSONExtractString(line, 'result'), JSONExtractString(line, 'error')) AS text, ingested_at
FROM __SRC__
WHERE harness = 'claude-code' AND startsWith(session_id, 'wf_') AND endsWith(file_key, '/journal.jsonl')
