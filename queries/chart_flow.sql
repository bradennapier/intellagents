-- @title Chart: tool calls by project, model and tool group
-- @description Tool calls per project, model and tool group.
-- Detail: Same tool groups as chart_tool_mix. A tool call with no model takes the last model of its session. For the Charts page.
-- @hidden
SELECT project, model, grp, uniqExact(part_uid) AS calls
FROM (
  SELECT toString(p.project) AS project, if(p.model = '', m.last_model, p.model) AS model, p.part_uid AS part_uid,
    multiIf(tool_name IN ('Bash', 'Monitor', 'BashOutput', 'KillShell', 'KillBash', 'exec', 'exec_command', 'shell', 'local_shell', 'shell_command', 'write_stdin'), 'Shell',
      tool_name IN ('Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch'), 'Edit files',
      tool_name IN ('Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'ToolSearch', 'read_file', 'list_dir', 'grep_files', 'view_image'), 'Read and search',
      tool_name IN ('Task', 'Agent', 'Workflow', 'spawn_agent'), 'Subagents',
      startsWith(tool_name, 'mcp__'), 'MCP tools',
      tool_name IN ('WebFetch', 'WebSearch', 'web_search'), 'Web',
      tool_name IN ('Skill', 'SlashCommand', 'TodoWrite', 'update_plan', 'EnterPlanMode', 'ExitPlanMode', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'), 'Skills and planning',
      'Other') AS grp
  FROM idb.parts AS p FINAL
  LEFT JOIN (SELECT session_id, argMax(model, ts) AS last_model FROM idb.parts WHERE model != '' GROUP BY session_id) AS m
    ON m.session_id = p.session_id
  WHERE p.ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND p.ts < toDateTime64({to:DateTime}, 3, 'UTC')
      AND p.part_type = 'tool_call'
      AND ({project:String} = '' OR p.project = if({project:String} = '(none)', '', {project:String}))
      AND ({host:String} = '' OR p.host = {host:String})
      AND ({harness:String} = '' OR p.harness = {harness:String})
      AND ({client:String} = '' OR p.client = {client:String})
      AND ({model:String} = '' OR if(p.model = '', m.last_model, p.model) = {model:String})
      AND ({ticket:String} = '' OR p.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
      AND ({pr:String} = '' OR p.root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
      AND ({origin:String} = '' OR p.root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
)
GROUP BY project, model, grp
ORDER BY calls DESC
