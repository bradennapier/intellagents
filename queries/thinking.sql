-- @title Thinking
-- @description Thinking blocks for each harness: how many have visible text and how many are encrypted.
-- Detail: Thinking blocks for each harness, split by the group: how many have visible text and how many are encrypted. Codex reasoning can have both a visible summary and encrypted content.
-- @group model project host client repo worktree git_branch
-- @chart bar x=harness,key y=visible,encrypted,encrypted_only,thinking_parts
SELECT harness, key,
  count() AS thinking_parts,
  countIf(is_visible) AS visible,
  countIf(is_encrypted) AS encrypted,
  countIf(is_encrypted AND NOT is_visible) AS encrypted_only,
  sum(part_chars) AS visible_chars,
  sum(part_encrypted_bytes) AS encrypted_bytes
FROM (
  SELECT part_uid, any(harness) AS harness, any(toString({group:Identifier})) AS key,
    max(text != '') AS is_visible, max(thinking_encrypted = 1) AS is_encrypted,
    max(lengthUTF8(text)) AS part_chars, max(encrypted_bytes) AS part_encrypted_bytes
  FROM (
    SELECT *
    FROM (
      SELECT p.* REPLACE (if(p.model = '', m.last_model, p.model) AS model), p.tool_name AS tool
      FROM idb.parts AS p FINAL
      LEFT JOIN (SELECT session_id, argMax(model, ts) AS last_model FROM idb.parts WHERE model != '' GROUP BY session_id) AS m
        ON m.session_id = p.session_id
    )
    WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
      AND part_type = 'thinking'
      AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
      AND ({host:String} = '' OR host = {host:String})
      AND ({harness:String} = '' OR harness = {harness:String})
      AND ({client:String} = '' OR client = {client:String})
      AND ({model:String} = '' OR model = {model:String})
      AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
      AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
      AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  )
  GROUP BY part_uid
)
GROUP BY harness, key
ORDER BY harness, thinking_parts DESC
