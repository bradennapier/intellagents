# Measurements on the owner's install (read-only)

Each query ran with `clickhouse-client --readonly=1 --max_memory_usage=2147483648` on the owner's install (older code, so new SQL was inlined). Ids and text of that data are not copied here: `<main>` is the owner's main session of the screenshots, `<run56>` its 56-agent run.

## M1. The main session's spawn calls (2026-11-28)

SQL shape: number the parts of `<main>` as `session_transcript.sql` does (`row_number() OVER (ORDER BY ts, file_key, offset, part_index)`, `LIMIT 1 BY part_uid`), keep `part_type = 'tool_call' AND tool_name IN ('Workflow','Agent','Task')`, and look each call id up in `idb.links.spawn_ref` (parent `<main>`) and `idb.agents.spawn_tool_call_id` (parent `<main>`).

- Parts of `<main>`: 11,957 (60 pages of 200).
- Workflow calls: 20, on pages 2 to 16. All 20 map to a run (19 runs, 1 run resumed once).
- The first 3 Workflow calls: parts 204, 224 and 286, all on page 2.
- Agent calls: 55. 5 map to a node. 50 map to no node.

## M2. The tree of `<main>` with the branch `queries/session_tree.sql` (unchanged code)

- 0.454 s, 116,771,815 bytes peak memory.
- 79 subagents: 5 under the main session with a spawn call id, 50 under the main session with no spawn call id, 24 under another subagent. 19 workflow runs, each with a spawn call id.

## M3. Why the 50 have no spawn call id

- `idb.agents` rows of the 50: `parent_session_id` = `<main>`, `spawn_tool_call_id` = '', `agent_type` = a name, session id of the form `a<name>-<16 hex>`.
- The raw line of the Agent call result (`idb.raw_lines` by host, file_key, offset): `toolUseResult.status` = `teammate_spawned`, with `agentId`, `agent_id`, `name`, `team_name`. The result text starts with "Spawned successfully." and has a line `agent_id: <id>`.
- A classic async agent result starts with "Async agent launched successfully." and has a line `agentId: <id>`. Its meta file has `toolUseId`, so it maps already.

## M4. Size of the gap in the whole database

- Tool results of Agent and Task calls in the parent sessions of unmapped agents, grouped by their first 40 characters: 990 start with "Spawned successfully.", 374 with "Async agent launched successfully.". 0.469 s, 52,974,656 bytes.

## M5. Cost of the candidate lookup (one parent)

`extract(text, '(?m)^agent_id: (\\S+)')`, `any(tool_call_id)` from `idb.parts` where `session_id = <main>`, `part_type = 'tool_result'`, `startsWith(text, 'Spawned successfully')`: 0.139 s, 18,146,168 bytes.

## M6. Cost of the queries that the cards reuse (unchanged code)

- `session_previews.sql` (tree mode): `<main>` 1.247 s, 121,084,660 bytes. The 2 other largest trees: 0.408 s and 0.447 s, about 121 MB each.
- `workflow_runs.sql`: `<run56>` 0.181 s, 20,625,010 bytes. The largest run in the database (321 agents): 0.130 s, 29,437,174 bytes.

## M7. Task notification shapes in `<main>` (39 notices)

Tag sets seen (text not copied):

- Workflow done: task-id, tool-use-id, output-file, status, summary, result, diagnostics, usage (usage holds `<agent_count>`, `<agents_done>`, `<agents_error>`, `<agents_skipped>`, `<agents_empty_result>`, `<subagent_tokens>`, `<tool_uses>`, `<duration_ms>`). About 10,000 characters, so the transcript row (cut at 4,000) holds only part of it.
- Workflow stopped: task-id, tool-use-id, status, summary, note.
- Background command: task-id, tool-use-id, output-file, status, summary.
- Stopped shells: several task-id tags (one is an internal marker that starts with `__orphan_summary`), status, summary, note. No tool-use-id.
- Agent done: task-id (the agent id), tool-use-id, output-file, status, summary, note, result, usage.
- Status values seen: completed, stopped.

## M8. The changed `session_tree.sql` (link-based lookup, Plan step 2), old against new

| Tree                           | Subagents | Mapped before | Mapped after | Other columns changed | Before (s, bytes)  | After (s, bytes)   |
| ------------------------------ | --------- | ------------- | ------------ | --------------------- | ------------------ | ------------------ |
| `<main>`                       | 79        | 29            | 79           | 0                     | 0.410, 116,771,631 | 0.444, 129,806,115 |
| tree B                         | 4         | 0             | 4            | 0                     | 0.358, 111,290,024 | 0.436, 124,329,267 |
| tree C                         | 213       | 68            | 213          | 0                     | 0.475, 126,106,571 | 0.546, 130,015,761 |
| tree D                         | 10        | 9             | 10           | 0                     | 0.355, 117,059,287 | 0.413, 129,805,323 |
| tree E                         | 9         | 2             | 9            | 0                     | 0.362, 116,778,937 | 0.426, 131,016,636 |
| a small tree (50 to 200 parts) | 0         | 0             | 0            | 0                     | 0.426, 117,150,656 | 0.480, 130,193,620 |

- No spawn call id that the old query gave changed. No call id maps to two nodes.
- Rejected forms, same results: two more references to the `tree` CTE (0.66 to 0.86 s, about 225 MB, because each one evaluates `walked` again); a filter of the results by Agent and Task call ids (0.84 to 1.42 s, about 278 MB).
- Tree B and tree D hold the older spawn result shape (`agent_id: <name>@<team>`, no session id). The name rule maps them.

## M9. The revised lookup after Advisor round 1 (exact name compare, name rule only for the older `name@team` shape)

| Tree     | Subagents | Mapped before | Mapped after | Changed ids | Other columns changed | Duplicate call ids | Before (s, bytes)  | After (s, bytes)   |
| -------- | --------- | ------------- | ------------ | ----------- | --------------------- | ------------------ | ------------------ | ------------------ |
| `<main>` | 79        | 29            | 79           | 0           | 0                     | 0                  | 0.755, 116,778,351 | 0.559, 132,042,574 |
| tree B   | 4         | 0             | 4            | 0           | 0                     | 0                  | 0.468, 111,284,984 | 0.462, 124,342,627 |
| tree C   | 213       | 68            | 213          | 0           | 0                     | 0                  | 0.542, 118,825,795 | 0.649, 130,028,705 |
| tree D   | 10        | 9             | 10           | 0           | 0                     | 0                  | 0.472, 116,767,191 | 0.435, 129,820,379 |
| tree E   | 9         | 2             | 9            | 0           | 0                     | 0                  | 0.425, 116,779,097 | 0.460, 129,833,517 |

The full outputs of M2, M8 and M9 were deleted from the scratch folder after the comparison. Only these counts remain.

## M10. The one-to-one lookup after Advisor round 2 (each call goes to one agent at most)

The SQL is the planned `queries/session_tree.sql` of Plan step 2. Trees A to C hold the 3 parent sessions with the most parts among the parents of unmapped Claude subagents (41,379, 25,635 and 17,960 parts).

| Tree               | Subagents | Mapped before | Mapped after | Changed ids | Other columns changed | Duplicate call ids | Before (s, bytes)  | After (s, bytes)   |
| ------------------ | --------- | ------------- | ------------ | ----------- | --------------------- | ------------------ | ------------------ | ------------------ |
| A (= tree C of M8) | 213       | 68            | 213          | 0           | 0                     | 0                  | 0.836, 116,762,325 | 0.601, 129,870,665 |
| B2                 | 167       | 41            | 166          | 0           | 0                     | 0                  | 0.479, 116,765,841 | 0.485, 129,600,173 |
| C2                 | 149       | 72            | 147          | 0           | 0                     | 0                  | 0.556, 126,957,736 | 0.572, 140,035,298 |
| `<main>`           | 79        | 29            | 79           | 0           | 0                     | 0                  | 0.428, 116,548,295 | 0.462, 131,883,638 |
| tree B             | 4         | 0             | 4            | 0           | 0                     | 0                  | 0.386, 111,067,064 | 0.403, 124,185,259 |
| tree D             | 10        | 9             | 10           | 0           | 0                     | 0                  | 0.420, 116,547,199 | 0.410, 129,659,011 |
| tree E             | 9         | 2             | 9            | 0           | 0                     | 0                  | 0.421, 116,561,601 | 0.398, 129,673,461 |

Peak memory after the change: 124 to 140 MB. The outputs were deleted after the comparison.

## M11. The 3 subagents that stay unmapped in M10

- M10 totals: 631 subagents in the 7 trees, 628 mapped after the change, 3 unmapped (1 in B2, 2 in C2).
- All 3 are `subagent` links from `claude-code` with no `spawn_ref`. No tool result of their parent names their id. One has the named form `a<name>-<16 hex>`, and no spawn result of its parent holds its name. The other 2 do not have the named form.
- So no spawn result names these 3. They are outside the goal of Plan step 2.

## M12. Phase sizes of the 19 runs of `<main>` (journal `started` records, agents per phase in start order)

- Largest run (56 agents): phases of 1, 3, 51 and 1 agents. The 12-row budget opens the phases of 1, 3 and 1 (5 rows) and keeps the 51-agent phase closed.
- The other 18 runs have 1 to 9 agents, in phases of 1 to 4 agents. The budget opens every phase of each of them.
- So the preview shows agent rows for all 19 runs.
