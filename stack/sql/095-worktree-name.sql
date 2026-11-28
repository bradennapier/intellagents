-- Keep the Codex folder ID. For Claude and T3, use a matching branch or the first name segments.
CREATE OR REPLACE FUNCTION idb_worktree_name AS (cwd, git_branch) ->
  if(match(cwd, '/\\.codex/worktrees/[^/]+'), extract(cwd, '/\\.codex/worktrees/([^/]+)'),
    arrayMap(segments -> multiIf(
      match(cwd, '/\\.claude/worktrees/') AND match(segments[1], '^agent-[0-9a-f]{6,}$'), '',
      git_branch != '' AND arraySlice(segments, 1, length(splitByChar('/', git_branch))) = splitByChar('/', git_branch), git_branch,
      length(segments) > 1 AND segments[2] != '' AND has(
        ['feat', 'feature', 'fix', 'bugfix', 'hotfix', 'chore', 'docs', 'doc', 'refactor', 'test', 'tests',
         'perf', 'ci', 'build', 'release', 'style', 'revert', 'wip', 'exp', 'spike', 'codex', 'claude', 't3'], segments[1]),
        concat(segments[1], '/', segments[2]),
      segments[1]),
      [splitByChar('/', extract(cwd, '/(?:\\.claude/worktrees/|\\.t3/worktrees/[^/]+/)(.+)'))])[1]);
