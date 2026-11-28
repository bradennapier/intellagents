-- Shell commands from Claude Code Bash/Monitor calls and Codex shell calls, one row per command.
-- Parsing is approximate: separators inside quotes split a command too. Raw text stays in `command`.

-- Tokens of one command segment, without leading wrappers (sudo, env, time, nohup, exec, timeout N, nice -n N, caffeinate) and VAR=x prefixes.
-- git -C/-c and pnpm --filter/-C/-w/-r options come before the subcommand; they are dropped so that
-- `git -C x log` reads as `git log` and `pnpm --filter @repo/x test` as `pnpm test`.
CREATE OR REPLACE FUNCTION idb_shell_tokens AS (seg) ->
  splitByWhitespace(replaceRegexpOne(replaceRegexpOne(replaceRegexpOne(trimBoth(seg),
    '^(?:(?:sudo|env|time|nohup|exec|command|caffeinate(?:\\s+-[a-zA-Z]+)*|timeout(?:\\s+-[a-zA-Z]+)*\\s+[0-9.]+[smhd]?|nice(?:\\s+-n)?\\s+-?[0-9]+)\\s+|[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|''[^'']*''|\\S*)\\s+)*', ''),
    '^((?:\\S*/)?git)\\s+(?:-[Cc]\\s+(?:"[^"]*"|''[^'']*''|\\S+)\\s+)+', '\\1 '),
    '^((?:\\S*/)?pnpm)\\s+(?:(?:--filter[= ]\\S+|-F\\s+\\S+|-C\\s+\\S+|--dir[= ]\\S+|-w|--workspace-root|-r|--recursive)\\s+)+', '\\1 '));

-- A program token without its path, quotes or parentheses: /usr/bin/git → git.
CREATE OR REPLACE FUNCTION idb_shell_prog AS (tok) -> replaceRegexpAll(replaceRegexpOne(tok, '^.*/', ''), '^[''"(]+|[''");]+$', '');

-- "program" or "program subcommand" for tools whose second word is a subcommand (git status, pnpm test, docker compose).
-- A segment that only assigns variables (S=/tmp/x) runs no program.
CREATE OR REPLACE FUNCTION idb_shell_head AS (seg) ->
  if(empty(idb_shell_tokens(seg)) OR match(idb_shell_tokens(seg)[1], '^[A-Za-z_][A-Za-z0-9_]*='), '',
     concat(idb_shell_prog(idb_shell_tokens(seg)[1]),
            if(length(idb_shell_tokens(seg)) > 1
                 AND has(['git', 'gh', 'pnpm', 'npm', 'yarn', 'bun', 'npx', 'bunx', 'docker', 'kubectl', 'mise', 'cargo', 'go', 'uv', 'pip',
                          'brew', 'systemctl', 'op', 'tailscale', 'codex', 'claude', 'turbo', 'dex', 'agent-browser', 'aws', 'gcloud',
                          'terraform', 'make', 'just', 'pitchfork', 'launchctl', 'supabase', 'vercel', 'wrangler', 'railway', 'prisma',
                          'drizzle-kit', 'vitest', 'jest', 'coolify', 'flyctl', 'helm', 'deno'], idb_shell_prog(idb_shell_tokens(seg)[1]))
                 AND match(idb_shell_tokens(seg)[2], '^[a-z][a-z0-9:._-]*$'),
               concat(' ', idb_shell_tokens(seg)[2]), '')));

-- Every program head in a command, in order. Shell keywords and stray tokens are left out.
CREATE OR REPLACE FUNCTION idb_shell_heads AS (cmd) ->
  arrayFilter(h -> h != '' AND match(h, '^[A-Za-z0-9_.+-]')
                   AND NOT has(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'for', 'while', 'until', 'case', 'esac', 'in', 'function', '{', '}', '!'], splitByChar(' ', h)[1]),
              arrayMap(seg -> idb_shell_head(seg), splitByRegexp('\\s*(?:&&|\\|\\||;|\\||\\n|\\$\\()\\s*', cmd)));

-- The program that does the work: the first head that is not navigation or printing (cd, export, echo, sleep, ...).
CREATE OR REPLACE FUNCTION idb_shell_primary AS (heads) ->
  if(empty(heads), '',
     ifNull(nullIf(arrayFirst(h -> NOT has(['cd', 'export', 'set', 'source', '.', 'true', ':', 'echo', 'printf', 'sleep', 'pwd', 'unset', 'local', 'test', '['], splitByChar(' ', h)[1]), heads), ''), heads[1]));

CREATE OR REPLACE VIEW idb.shell_commands AS
SELECT c.ts AS ts, c.host AS host, c.harness AS harness, c.client AS client, c.project AS project, c.repo AS repo,
  c.worktree AS worktree, c.git_branch AS git_branch, c.tickets AS tickets, c.pr_refs AS pr_refs, c.cwd AS cwd,
  c.session_id AS session_id, c.root_session_id AS root_session_id, c.tool_name AS tool_name, c.tool_call_id AS tool_call_id,
  c.part_uid AS part_uid, idx AS cmd_index, length(c.cmds) AS cmds_in_call, command,
  if(c.harness = 'claude-code', JSONExtractString(c.tool_input, 'description'), '') AS description,
  toUInt8(c.harness = 'claude-code' AND JSONExtractBool(c.tool_input, 'run_in_background')) AS background,
  idb_shell_heads(command) AS heads,
  arrayMap(h -> splitByChar(' ', h)[1], heads) AS programs,
  idb_shell_primary(heads) AS head,
  splitByChar(' ', head)[1] AS program,
  multiIf(c.harness = 'claude-code', if(ifNull(r.err, 0) = 1, toInt32OrNull(ifNull(r.exit_text, '')), toNullable(toInt32(0))),
          toInt32OrNull(arrayElement(r.exit_codes, idx))) AS exit_code,
  toUInt8(ifNull(r.err, 0) = 1 OR ifNull(exit_code, 0) != 0) AS failed,
  multiIf(c.harness = 'claude-code', d.duration_ms,
          length(c.cmds) = 1, toFloat64OrNull(ifNull(r.wall_text, '')) * 1000, NULL) AS duration_ms,
  ifNull(r.output_bytes, 0) AS output_bytes
FROM (
  SELECT *,
    multiIf(tool_name IN ('Bash', 'Monitor'), [JSONExtractString(tool_input, 'command')],
            tool_name = 'exec', arrayConcat(
              arrayMap(s -> replaceAll(replaceAll(replaceAll(replaceAll(s, '\\n', '\n'), '\\t', '\t'), '\\"', '"'), '\\\\', '\\'),
                       extractAll(tool_input, 'cmd:\\s*"((?:[^"\\\\]|\\\\.)*)"')),
              extractAll(tool_input, 'cmd:\\s*`([^`]*)`')),
            tool_name = 'exec_command', [JSONExtractString(tool_input, 'cmd')],
            tool_name IN ('shell', 'local_shell', 'shell_command'), [arrayElement(JSONExtract(tool_input, 'command', 'Array(String)'), -1)],
            CAST([], 'Array(String)')) AS cmds
  FROM idb.parts FINAL
  WHERE part_type = 'tool_call'
    AND (tool_name IN ('Bash', 'Monitor') OR (harness = 'codex' AND tool_name IN ('exec', 'exec_command', 'shell', 'local_shell', 'shell_command')))
) AS c
ARRAY JOIN c.cmds AS command, arrayEnumerate(c.cmds) AS idx
LEFT JOIN (
  -- One row for each tool result in the database: the view filters by date and project only after this join.
  -- So keep only the small values that the columns need, never the output text. The text of all results
  -- (1.3 GiB for 450,000 results) did not fit the memory limit of a small install.
  -- `any` of one tuple takes all 4 values from the same row.
  SELECT session_id, tool_call_id, max(is_error) AS err,
    any((extract(text, '^Exit code (-?[0-9]+)'), extractAll(text, '"exit_code":(-?[0-9]+)'),
         extract(text, 'Wall time ([0-9.]+) seconds'), length(text))) AS result,
    result.1 AS exit_text, result.2 AS exit_codes, result.3 AS wall_text, result.4 AS output_bytes
  FROM idb.parts FINAL WHERE part_type = 'tool_result' AND tool_call_id != '' GROUP BY session_id, tool_call_id
) AS r ON r.session_id = c.session_id AND r.tool_call_id = c.tool_call_id
LEFT JOIN (
  SELECT LogAttributes['tool_use_id'] AS tool_call_id, any(toFloat64OrNull(LogAttributes['duration_ms'])) AS duration_ms
  FROM otel.otel_logs
  WHERE ServiceName = 'claude-code' AND LogAttributes['event.name'] = 'tool_result' AND LogAttributes['tool_use_id'] != ''
  GROUP BY tool_call_id
) AS d ON d.tool_call_id = c.tool_call_id
WHERE command != ''
SETTINGS join_use_nulls = 1;
