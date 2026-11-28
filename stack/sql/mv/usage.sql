-- Body of idb.usage_mv. One row per model request; ReplacingMergeTree(offset) keeps the last line of a Claude message.
-- input_tokens is always uncached input: Codex reports cached tokens inside input_tokens, Claude does not (advisor round 3).
SELECT ts, host, harness, client, provider, profile, model,
  session_id, parent_session_id, if(parent_session_id != '', parent_session_id, session_id) AS root_session_id,
  repo, idb_project_of(repo, cwd) AS project, idb_worktree_name(cwd, git_branch) AS worktree, git_branch, file_key, offset,
  if(harness = 'claude-code', JSONExtractString(line, 'message', 'id'), concat(file_key, ':', toString(offset))) AS request_uid,
  if(harness = 'claude-code', if(JSONExtractString(line, 'requestId') != '', JSONExtractString(line, 'requestId'), JSONExtractString(line, 'requestRef')),
     JSONExtractString(line, 'payload', 'response_id')) AS request_id,
  if(harness = 'claude-code', JSONExtractUInt(line, 'message', 'usage', 'input_tokens'),
     greatest(JSONExtractUInt(u, 'input_tokens'), JSONExtractUInt(u, 'cached_input_tokens')) - JSONExtractUInt(u, 'cached_input_tokens')) AS input_tokens,
  if(harness = 'claude-code', JSONExtractUInt(line, 'message', 'usage', 'output_tokens'), JSONExtractUInt(u, 'output_tokens')) AS output_tokens,
  if(harness = 'claude-code', JSONExtractUInt(line, 'message', 'usage', 'cache_read_input_tokens'), JSONExtractUInt(u, 'cached_input_tokens')) AS cache_read_tokens,
  if(harness = 'claude-code', JSONExtractUInt(line, 'message', 'usage', 'cache_creation_input_tokens'), JSONExtractUInt(u, 'cache_write_input_tokens')) AS cache_write_tokens,
  if(harness = 'claude-code', 0, JSONExtractUInt(u, 'reasoning_output_tokens')) AS reasoning_tokens
FROM (
  SELECT *, if(JSONExtractString(line, 'type') = 'token_usage_record', JSONExtractRaw(line, 'payload', 'usage'),
              JSONExtractRaw(line, 'payload', 'info', 'last_token_usage')) AS u
  FROM (SELECT * FROM __SRC__ WHERE harness NOT IN ('meta', 'link'))
  WHERE (harness = 'claude-code' AND JSONExtractString(line, 'type') = 'assistant' AND JSONExtractString(line, 'message', 'id') != '')
     OR (harness = 'codex' AND usage_line = 1)
)
