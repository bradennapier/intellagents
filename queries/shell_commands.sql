-- @title Shell commands
-- @description Each shell command with its program, exit code, duration and the description that the agent gave it.
-- Detail: Each shell command with its program, exit code, run time and Claude's own description of it. Search matches the command text; program matches the main program or a program anywhere in a pipeline.
-- @param search = | Command contains
-- @param program = | Program (git, rg, pnpm test)
-- @param failed_only = 0 | Failed only (1 = yes)
-- @paged 100
SELECT ts, project, host, harness, head AS program, exit_code, round(duration_ms) AS duration_ms,
  left(command, 2000) AS command, description, session_id, root_session_id
FROM idb.shell_commands
WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
  AND ({search:String} = '' OR positionCaseInsensitive(command, {search:String}) > 0)
  AND ({program:String} = '' OR head = {program:String} OR has(heads, {program:String}) OR has(programs, {program:String}))
  AND ({failed_only:UInt8} = 0 OR failed = 1)
  AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
  AND ({host:String} = '' OR host = {host:String})
  AND ({harness:String} = '' OR harness = {harness:String})
  AND ({client:String} = '' OR client = {client:String})
  AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
  AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
  AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
ORDER BY ts DESC
