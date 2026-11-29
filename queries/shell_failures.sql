-- @title Shell failures by cause
-- @description Failed shell commands per failure group, likely cause and command (program and subcommand), with example error lines.
-- Detail: A command fails when its result is an error or its exit code is not 0. Ordered rules on the exit code, the program, the last program of the chain, the command head and the first and last 1,000 characters of the failed output choose one cause. A Codex call with several commands gives each command its own output. A match is evidence, not proof. Claude Code failures with no exit code (a rule, a hook, the user or a guard stopped the command) and searches with no match, also at the end of a chain, go to the group 'Not real errors'. runs counts every run of the command in the range, for both agents. The model filter keeps the sessions that used the model. Only failed results are read, never the text of all results. They are read without FINAL, as in tools.sql: the GROUP BY per call removes duplicate rows. For Charts and Home.
-- @hidden
SELECT grp, cause, head, failures, runs, total_runs, examples
FROM (
  SELECT multiIf(cause IN ('No exit code: blocked or stopped', 'No match or difference'), 'Not real errors', harness = 'codex', 'Codex', 'Claude errors') AS grp,
    cause, head, count() AS failures, any(head_runs) AS runs, any(all_runs) AS total_runs,
    arraySlice(arrayFilter(x -> x != '', groupUniqArray(8)(first_line)), 1, 3) AS examples
  FROM (
    SELECT c.harness AS harness, c.head AS head, c.head_runs AS head_runs, c.all_runs AS all_runs,
      arrayElement(t.outs, least(c.cmd_index, length(t.outs))) AS out,
      arrayFilter(l -> l != '' AND NOT match(l, '^Exit code -?[0-9]+$'), arrayMap(l -> trimBoth(l), splitByChar('\n', out))) AS lines,
      arrayFirst(l -> match(lowerUTF8(l), 'error|fail|fatal|not found|denied|exception|traceback|cannot|unable|invalid|missing|no such'), lines) AS error_line,
      leftUTF8(if(error_line != '', error_line, lines[1]), 200) AS first_line,
      lowerUTF8(out) AS low,
      -- cause rules: start
      multiIf(
        c.exit_code = 124 OR (c.exit_code IS NULL AND match(low, 'command timed out|timed out after')), 'Timeout',
        c.harness = 'claude-code' AND c.exit_code IS NULL AND NOT match(low, 'exit code -?[0-9]+'), 'No exit code: blocked or stopped',
        c.exit_code = 1 AND match(low, '(?m)^(?:\\(eval\\)|zsh):[0-9]+: (?:=\\S* not found|no matches found: )'), 'Shell quoting or glob',
        c.exit_code = 1 AND (c.program IN ('grep', 'rg', 'egrep', 'fgrep', 'ag', 'ack', 'diff', 'cmp', 'test', '[') OR c.head IN ('git grep', 'git diff')), 'No match or difference',
        c.exit_code = 127 OR match(low, 'command not found|not found in path|no such command|unknown command'), 'Command not found',
        c.program IN ('pytest', 'vitest', 'jest', 'mocha', 'rspec', 'playwright') OR match(c.head, ' (test|e2e|vitest|jest|pytest|playwright)(:[a-z0-9:_-]+)?$') OR match(low, '[1-9][0-9]* (failed|failing)|tests? failed|assertion ?error|waiting for expect'), 'Test failure',
        c.program IN ('tsc', 'mypy', 'pyright', 'make', 'gradle', 'mvn') OR match(c.head, ' (build|typecheck|tsc|check|mypy)(:[a-z0-9:_-]+)?$') OR match(low, 'error ts[0-9]+|found [0-9]+ errors? in [0-9]+ (source )?files?|error: .*  \\[[a-z-]+\\]|error\\[e[0-9]+\\]|compilation failed|build failed|could not compile|cannot find module'), 'Type or build error',
        c.program IN ('eslint', 'prettier', 'ruff', 'black', 'flake8', 'biome', 'oxlint', 'stylelint', 'shellcheck') OR match(c.head, ' (lint|fmt|format|eslint|prettier|ruff|biome|oxlint)(:[a-z0-9:_-]+)?$') OR match(low, 'would reformat|code style issues'), 'Lint or format',
        c.program = 'git' AND (c.exit_code = 128 OR match(low, 'rejected|conflict|non-fast-forward|not a git repository|would be overwritten|fatal:')), 'Git refused',
        match(low, 'fork failed|resource temporarily unavailable|too many open files|no space left on device|cannot allocate memory'), 'Resource limit',
        match(low, 'permission denied|operation not permitted|eacces|read-only file system'), 'Permission denied',
        match(low, 'no such file or directory|enoent|does not exist|not a directory|is a directory|cannot access|pathspec .* did not match'), 'Path missing',
        (c.program = 'curl' AND c.exit_code IN (6, 7, 22, 28, 35, 52, 56)) OR match(low, 'could not resolve|connection refused|econnrefused|network is unreachable|http/?[0-9.]* [45][0-9][0-9]|status code [45][0-9][0-9]|rate limit|unauthorized|forbidden|error response from daemon|cannot connect to'), 'Network or service',
        match(low, 'traceback \\(most recent call last\\)|uncaught|unhandled|panic:|segmentation fault|syntaxerror|typeerror|referenceerror|valueerror|keyerror|nameerror|modulenotfounderror|(?m)^(?:node\\.js|bun) v[0-9]+'), 'Script error',
        match(low, 'timed out|deadline exceeded'), 'Timeout',
        c.exit_code IN (130, 137, 143) OR match(low, 'killed|terminated|interrupted'), 'Killed or stopped',
        c.exit_code = 2 OR match(low, 'syntax error|usage:|unknown option|invalid option|unrecognized option|unexpected argument|invalid argument|parse error|unknown (?:shorthand )?flag|accepts (?:at most )?[0-9]+ arg|requires at least [0-9]+ arg'), 'Syntax or usage',
        c.exit_code = 1 AND c.last_program IN ('grep', 'rg', 'egrep', 'fgrep', 'ag', 'ack', 'diff', 'cmp', 'test'), 'No match or difference',
        match(low, '^\\s*(?:exit code -?[0-9]+\\s*)?$'), 'No error text',
        'Other') AS cause
      -- cause rules: end
    FROM (
      SELECT session_id, tool_call_id, cmd_index, toString(harness) AS harness, head, program, if(failed = 1, programs[-1], '') AS last_program, failed, exit_code,
        count() OVER (PARTITION BY head) AS head_runs, count() OVER () AS all_runs
      FROM idb.shell_commands
      WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
        AND head != ''
        AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
        AND ({host:String} = '' OR host = {host:String})
        AND ({harness:String} = '' OR harness = {harness:String})
        AND ({client:String} = '' OR client = {client:String})
        AND ({model:String} = '' OR session_id IN (SELECT session_id FROM idb.parts WHERE model = {model:String}))
        AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
        AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
        AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
    ) AS c
    LEFT JOIN (
      SELECT session_id, tool_call_id,
        any(arrayMap(x -> if(lengthUTF8(x) > 2000, concat(leftUTF8(x, 1000), '\n', rightUTF8(x, 1000)), x),
          if(harness = 'codex' AND position(text, '"output":"') > 0,
            arrayMap(x -> replaceAll(replaceAll(replaceAll(replaceAll(x, '\\n', '\n'), '\\t', '\t'), '\\"', '"'), '\\\\', '\\'),
              extractAll(text, '"output":"((?:[^"\\\\]|\\\\.)*)"')),
            [text]))) AS outs
      FROM idb.parts
      WHERE part_type = 'tool_result' AND tool_call_id != '' AND ts >= toDateTime64({from:DateTime}, 3, 'UTC')
        AND ts < toDateTime64({to:DateTime}, 3, 'UTC') + INTERVAL 1 DAY
        AND (is_error = 1 OR (harness = 'codex' AND match(text, '"exit_code":-?[1-9]')))
      GROUP BY session_id, tool_call_id
    ) AS t ON t.session_id = c.session_id AND t.tool_call_id = c.tool_call_id
    WHERE c.failed = 1
  )
  GROUP BY grp, cause, head
)
ORDER BY failures DESC, grp, cause, head
