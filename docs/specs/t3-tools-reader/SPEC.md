# t3-tools-reader

> TLDR: Each T3 Code tool call in the transcript gets the card of its group (`docs/specs/t3-tools/SPEC.md`, Appendix A), in Claude Code and Codex transcripts.
> A `delegate_task` or `t3_thread_launch` call shows the agent card of the session it started. A received T3 Code message names its sender and links to it.
> It also fixes the parent of `delegate_task` links (owner decision of 2026-11-28).
> Blast radius: `bin/idb` `t3_links`, one output column of `queries/session_tree.sql`, the reader (`parts.tsx`, a new `reader/t3-tools.ts`, the reader context). Rollback: revert the commits, then run `./intellagents update` and `./intellagents rebuild`.
>
> Routing: mini (signal 9: collector, query and app). Ticket: none. Branch: `feat/t3-tools`. Gate rule: the advisor and reviews block only on P0 or P1 defects.

## Goal / Non-goals

Goal:

- A T3 Code call (`mcp__t3-code__<tool>`) shows the rendering of its group. Every other tool keeps its card.
- A child agent call whose thread maps to a node of the session tree shows that node with the agent card parts: harness mark, model, stats, reply, "Read here" and the transcript link.
- A message call (`t3_thread_send`) names the receiving thread and links to its node when it maps.
- A prompt that starts with the T3 Code sender prefix shows "Message from <thread>", with a link when the sender maps, and the text without the prefix. The Raw view keeps the prefix.
- The parent of a `delegate_task` link is the session that ran the call: the runs table names it, as for launch links.

Non-goals:

- Links to threads outside the session tree. Such a card shows the thread title from the result, or the thread id, as text.
- New saved queries or server routes.
- A change to the agent cards of native subagents and Workflow runs (`feat/transcript-agent-cards`).
- Codex result images of `html_preview` (spec t3-tools non-goal).
- Stored Codex direct calls with the bare names `delegate_task` and `t3_thread_wait`: they keep `GenericCard` until the owner's `rebuild` gives them the new name.

## Evidence

- `app/src/views/session/reader/parts.tsx:1463-1495` `ToolCard` picks the card by tool name. Every T3 Code call gets `GenericCard` (`parts.tsx:1026`): the input as JSON and the result as text.
- `AgentCard` (`parts.tsx:1342`) finds its node with `context.children.get(row.tool_call_id)`. `spawnMap` (`tree-model.ts:217`) keys nodes by call id. A T3 Code link has no call id (`queries/session_tree.sql:188` drops `spawn_ref` for `t3-code`), so a T3 Code call finds no node today.
- `SubagentPreview` (`parts.tsx:1305`) and `SubagentInline` (`parts.tsx:1179`) take any `TreeNode`.
- `queries/session_tree.sql:137-150` (`node_stats`) joins small per-session tables. `idb.session_meta` (`stack/sql/094-session-meta.sql:2`) holds the T3 Code `thread_id` of each native session (source `t3-code`).
- `TextPart` (`parts.tsx:2243-2279`) sets the head label and the Formatted text of a prompt in one place. The Raw view shows the recorded text.
- The reader's Markdown plugins show raw HTML as text (`app/src/shell/markdown/safe-markdown.ts:90-108`).
- The prefix: `[T3 Code: the agent in T3 thread "<thread id>" sent this message, not the user.]`, then a blank line. Spec t3-tools counts 474 prompts with it on 2 installs.
- A Codex direct call's result starts with `Wall time: N seconds\nOutput:\n`. A T3 Code error result is a JSON object with `_tag` (spec t3-tools, "Inputs for the reader spec").
- `bin/idb` `t3_links` takes the parent of a subagents row from `at_run`. On the development computer, 125 of 416 `delegate_task` rows and 28 native subagent rows get a different session than the runs table names (spec t3-tools evidence).
- `bin/idb:732` keys a shipped link by (source, kind, child, parent), and `ship_metadata` derives the raw line offset from that key (`bin/idb:746`). `idb.raw_lines` keeps the newest line of one offset (`ReplacingMergeTree(ingested_at)`), and `rebuild` derives `idb.links` again from `idb.raw_lines FINAL` (`scripts/stack.py:405-422`).

## Plan

- [x] 1. **Parent of subagents rows.** In `t3_links`, a subagents row takes its parent from `run_session` (the runs table). With no runs table, no runs row, or a run whose session has no native id, it takes the `at_run` parent, as today. The record carries `key_parent`: the `at_run` parent. `ship_metadata` keys the record with `key_parent` and does not ship that field. So a corrected parent keeps the offset of the stored line and replaces it. The owner's `rebuild` then removes the old `idb.links` row. This holds while the `at_run` result of a run stays the same. A line that an older `at_run` value keyed keeps its offset, and then carries the runs-table parent too. Check: tests in `T3Links`: a `delegate_task` row with overlapping run ranges gets the runs-table parent; a ship before and after the fix uses one offset, and the second ship sends the new parent; the existing tests pass with no edit. On the real state file: only the rows whose `at_run` parent differs change.
- [x] 2. **Thread of each tree node.** `queries/session_tree.sql`: a `t3_thread` output column from `idb.session_meta` (source `t3-code`), outside the walk block. The join reads one row per session (`argMax(thread_id, updated_at)`, `GROUP BY session_id`), so unmerged rows of `idb.session_meta` do not repeat a node. `treeNodeSchema` gets `t3_thread`. The reader context gets `threads`: thread id → the earliest node of that thread. Check: explorer tests, an app unit test of the map.
- [x] 3. **T3 Code model.** New `app/src/views/session/reader/t3-tools.ts`: `T3Group` (an `as const` object, one value per group of Appendix A), `t3Tool(name)` (the tool and its group), `t3Json(text)` (removes the Codex wrapper, parses one JSON object), `t3Failed(json)` (`_tag`), the thread ids of a call, `parseSender(text)`, and a one-line summary for each tool with calls (the action and its main name). Check: unit tests with invented data.
- [x] 4. **Cards.** In `parts.tsx`, `ToolCard` renders `T3Card` for server `t3-code`, by group:
  - Child agents: with a mapped node and not inside a subagent read in place (`context.nested`, as `AgentCard` does), the agent card form (mark, model, `SubagentPreview`, `SubagentInline`). Without one, the title, the task or message as text, and the status.
  - Thread messages: "Message to <thread>", mode and delivery chips, the message as Markdown with the reader plugins (as the receiver reads it), a link when it maps.
  - Secrets: label, reason, delivery and status only. No input and no result view.
  - Message to the user: the message as Markdown with the reader plugins.
  - Rendered pages: the title or path, the HTML source as folded code (never rendered), the result and its images.
  - Every other group: the summary in the head, a status chip, and the input and result folds of `GenericCard`.
  - A `_tag` result or the error flag marks the card as failed. No card uses a native `title` attribute.
- [x] 5. **Received messages.** `TextPart`: a prompt with the sender prefix gets the label "Message from <thread>", a link when the sender maps, and the Formatted text without the prefix. Check: browser check.
- [x] 6. **Checks.** The Validation block. A new test install. The demo launcher and launched session and the Codex session at 1440 px and 375 px (chrome-devtools-agent), and a Lighthouse audit. `./intellagents demo --remove` at the end.

## Behavior changes

| #   | Behavior and input                                                                    | Today → after                                                                                                                     | Consumers                                        | Data in flight                                                                                                                                                          | Reach                                                                                                                                                                                       | Proof                     |
| --- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 1   | Parent of a T3 Code subagents link whose `at_run` session differs from the runs table | `at_run` (`bin/idb` subagents loop) → the runs-table session                                                                      | The tree, the Sessions groups, the session cards | The next sweep sends the corrected record with the old offset. Until the owner's `rebuild`, `idb.links` holds both rows, and the tree walk picks the smaller parent id. | 125 `delegate_task` and 28 native link records on the development computer. Some records share a key, so 140 stored lines change. Not measured on the Mac (its state file is not a source). | Step 1 tests              |
| 1b  | The same `rebuild` applies spec t3-tools to stored Codex lines                        | Bare direct-call names, no code-mode parts → `mcp__t3-code__` names, new parts, higher Codex tool and error counts, new `pr_refs` | As in spec t3-tools rows 2-4                     | The owner runs `rebuild` once                                                                                                                                           | 186 calls and 802 items on 2 installs                                                                                                                                                       | Spec t3-tools step 2 test |
| 2   | `session_tree.sql` output                                                             | No thread column → `t3_thread`                                                                                                    | The reader only                                  | None: query time                                                                                                                                                        | Every tree                                                                                                                                                                                  | Step 2 checks             |
| 3   | Card of a T3 Code call                                                                | `GenericCard` → the card of its group                                                                                             | Transcript reader, find                          | None: render time                                                                                                                                                       | 48 tools with calls                                                                                                                                                                         | Step 4 browser check      |
| 4   | A prompt with the sender prefix                                                       | "Prompt" with the prefix in the text → "Message from <thread>", no prefix in Formatted                                            | Transcript reader, find                          | None: render time                                                                                                                                                       | 474 prompts on 2 installs                                                                                                                                                                   | Step 5 browser check      |

## DO NOT CHANGE

- The walk blocks of `session_tree.sql`, `session_previews.sql` and `session_tree_activity.sql` (`explorer/tests/queries.mjs` pins them).
- The launch rule of spec t3-tools and its tests.
- `AgentCard`, `WorkflowCard`, `SubagentPreview` and `SubagentInline` output for native subagents and Workflow runs.
- `GenericCard` for every tool that is not a T3 Code tool.
- `stack/sql/`: no schema or view change.
- The record key and the digest of every record other than a subagents link (`ship_metadata`).

## Validation

As in spec t3-tools, plus `lighthouse_audit` on the session page after the UI change.

## Evals

No. No prompt, model call or model output changes.

## Rollback

Revert the commits. Run `./intellagents update`, let one collector sweep finish, then run `./intellagents rebuild`. A reverted collector sends the `at_run` parent again with the same offset, so the rebuild restores today's links.

## Decision Log

- 2026-11-28 — Routing: mini, signal 9. One PR, the branch of spec t3-tools.
- 2026-11-28 — Owner decision: fix the `delegate_task` parent in this branch, because the fix is small and the owner's `rebuild` removes the old rows. The `key_parent` field keeps the offset of the stored line, so no delete is needed.
- 2026-11-28 — Routing signal 1: step 1 corrects shipped links and needs a `rebuild`. The owner decided to fix the parent in this branch, so this data change is accepted in the mini tier. A revert reverses it.
- 2026-11-28 — Rebuild order: the owner runs `./intellagents update`, lets one sweep of the new collector finish, then runs `./intellagents rebuild`. A rebuild before that sweep keeps the old row, and a second rebuild repairs it. After the rebuild, no T3 Code child has more than one parent.
- 2026-11-28 — Advisor: APPROVE, no P0 or P1 defect. Notes applied: rebuild order, the `at_run` fallback, one `session_meta` row per session, `context.nested`, citations, row 1b and DO NOT CHANGE.
- 2026-11-28 — Steps 1 to 5 built. Step 1: on the real state file the old and new `t3_links` give the same 826 keys. Only the 153 records with a different `at_run` parent change, and for all 125 corrected `delegate_task` parents the new parent's transcript holds the call result with the child thread id. Browser check of the test install at 1440 px and 375 px: the launch card shows the launched session's stats, reply and links. Thread actions name the thread by title. The secret card shows label, delivery and status only. The Codex session shows the same cards, and its failed call and its direct call (wrapper removed) render as cards. The received prompt reads "Message from SHOP-214: saved carts" and links back. No horizontal scroll at 375 px. Lighthouse: accessibility 100 (desktop) and 96 (mobile), best practices 100, agentic browsing 100. The failed audits flag older elements only (part time links, the session head PR chip, the blocked crawl). Each step passed a fresh review with no P0 or P1 finding.
- 2026-11-28 — Step 6: Python suite 149 tests OK (2 skipped: the view tests, which pass on the test install); app type check OK; app tests 1796 of 1796 in 103 files; app build OK; explorer 108 of 108. The test install was removed.
- 2026-11-28 — Thread to node: from the session tree (a new `t3_thread` column), not a new saved query. A thread outside the tree shows as text.
- 2026-11-28 — The T3 Code cards live in `parts.tsx`, because they reuse its local components (`ToolShell`, `ToolOutput`, `SubagentPreview`, `SubagentInline`). The pure logic lives in `reader/t3-tools.ts`.
