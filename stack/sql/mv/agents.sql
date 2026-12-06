-- Body of idb.agents_mv. One node per session; the first lines of a Claude main file have no cwd, so only lines with cwd count (advisor round 4).
SELECT host, harness, client, session_id, parent_session_id, if(parent_session_id != '', parent_session_id, session_id) AS root_session_id,
  parent_agent_id, spawn_tool_call_id, agent_type, agent_description,
  cwd, repo, idb_project_of(repo, cwd) AS project, idb_worktree_name(cwd, git_branch) AS worktree, git_branch, model, ingested_at
FROM (SELECT * FROM __SRC__ WHERE harness NOT IN ('meta', 'link'))
WHERE cwd != '' AND ((harness = 'claude-code' AND JSONExtractString(line, 'type') IN ('user', 'assistant'))
                  OR (harness = 'codex' AND JSONExtractString(line, 'type') = 'session_meta')
                  OR harness IN ('antigravity', 'pi'))
