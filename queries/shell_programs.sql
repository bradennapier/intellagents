-- @title Shell programs
-- @description Shell commands for each program and subcommand, with failures, failure rate and duration.
-- Detail: Shell commands per program and subcommand (git status, pnpm test): count, failures, failure rate and run time. Claude Code Bash and Codex shell calls; a pipeline counts once, under its main program. Exit codes are known for most Claude calls and about half of Codex calls; run time comes from Codex wall time and new Claude Code telemetry.
-- @param top = 40 | Programs to show
-- @chart hbar x=key y=commands,failed,fail_rate,median_ms
SELECT key, commands, failed, fail_rate, sessions, median_ms, p90_ms, timed
FROM (
  SELECT head AS key,
    count() AS commands,
    countIf(failed = 1) AS failed,
    if(commands = 0, 0, failed / commands) AS fail_rate,
    uniqExact(root_session_id) AS sessions,
    quantileExact(0.5)(duration_ms) AS median_ms,
    quantileExact(0.9)(duration_ms) AS p90_ms,
    count(duration_ms) AS timed
  FROM idb.shell_commands
  WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
    AND head != ''
    AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
    AND ({host:String} = '' OR host = {host:String})
    AND ({harness:String} = '' OR harness = {harness:String})
    AND ({client:String} = '' OR client = {client:String})
    AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
    AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
    AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  GROUP BY key
  ORDER BY commands DESC
  LIMIT {top:UInt32}
)
ORDER BY commands DESC
