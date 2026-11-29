# t3-tools

> TLDR: This spec builds the data that T3 Code tool cards need, and the tool grouping that the cards use.
> A thread that another thread launched becomes a linked child session of the launcher. A new Codex T3 Code call becomes the same parts as a Claude Code call.
> Blast radius: one new rule in `t3_links` (bin/idb), two Codex branches in `stack/sql/mv/parts.sql`, demo data, and comments.
> The view change applies to new lines only. Stored Codex history keeps today's parts, unless the owner runs `./intellagents rebuild` (an owner decision, outside this spec).
> The reader cards follow in a second spec, after `feat/transcript-agent-cards` merges. Rollback: revert the commits, then run `./intellagents update`.
>
> Routing: mini (signal 9: more than 3 files in 3 parts of the repo: collector, SQL views, demo). Ticket: none. Branch: `feat/t3-tools`.

## Goal / Non-goals

Goal:

- A thread that `t3_thread_launch` started is a child of the launching session: in the session tree, the Sessions groups and the session cards. The parent is the session that made the call.
- A T3 Code call in a new Codex line gives the same parts as in a Claude Code transcript: one tool call part named `mcp__t3-code__<tool>` and one tool result part.
- The inventory of T3 Code tools (Appendix B) and their 12 groups with one rendering each (Appendix A).
- Demo history with T3 Code calls, a launched thread and Codex T3 Code calls.

Non-goals:

- Stored history. Lines stored before the update keep today's parts. The owner can run `./intellagents rebuild` on each install to apply the view change to them. This spec does not plan, run or check that step.
- The reader cards. A second spec (`docs/specs/t3-tools-reader/`) builds them after `feat/transcript-agent-cards` merges, with its own advisor gate. "Inputs for the reader spec" lists the facts it must use.
- Code-mode MCP calls of other servers in Codex (for example `typescript`, `codex_apps`).
- Images in Codex `McpToolCall` results (for example an `html_preview` screenshot).
- A new link kind, a new table, a new column or a new backfill command.
- Message link rows in `idb.links`. The reader spec reads the sender of a message from other sources (Decision Log).
- A fix of the parent of existing `delegate_task` links (Decision Log: a found bug, an owner decision).
- Writes to T3 Code's state file. The collector opens it read-only, as today.
- The port to the owner's private copy of this repo. The parent thread does it after this branch merges, in a separate PR of that repo.

## Evidence

T3 Code state (read-only reads of the state file on the development computer, 2026-11-28. The file is live, so counts can grow):

- A thread that `t3_thread_launch` started has the id `mcp:launch:<hash>`, `creationSource: mcp` and `createdBy: agent`. Its lineage has `parentThreadId: null` and `relationshipToParent: null`, also when the call passed `delegatedFrom`. The state file has 8 such threads.
- The first message of each launched thread (message id = thread id) has `senderThreadId` = the launching thread.
- A `t3_thread_send` message has the id `message:mcp:<uuid>:thread-send:<key>` and `senderThreadId` = the sending thread. About 290 such messages exist.
- Table `orchestration_v2_projection_messages` has the index `(thread_id, created_at, message_id)`. A first-message lookup and a "latest message before a time" lookup each read one index range.
- 40 threads have no lineage parent and no subagents row. 8 of them have a sender on the first message, and all 8 have `creationSource: mcp`. All 8 senders have 2 or 3 native sessions.
- Table `orchestration_v2_projection_runs` names the provider session of each run (`provider_thread_id`). In threads with 2 or more native sessions, 771 runs exist. For 337 of them, the run ordinal falls in the ranges of 2 sessions, and `at_run` (`bin/idb:611`) picks a session that differs from the runs table. In a sample of 40 such runs, the run's prompt is in the transcript of the runs-table session 39 times, and in the `at_run` session 0 times.
- The launcher session is the session whose transcript holds the `t3_thread_launch` call. For the 8 launches, the session of the run of the sender's latest message at or before the launch finds it 8 of 8 times.

Collector and views:

- `bin/idb:561` `t3_links` yields links from subagent rows, continuations and lineage parents. A thread with no lineage parent and no subagents row gets no link (`bin/idb:662`).
- `bin/idb:551` `LinkKind.DELEGATED` and `app/src/views/session/tree-model.ts:35-46` `LinkKind.Delegated` name only `delegate_task`.
- `bin/idb:694` `ship_metadata` keys a link record by (source, kind, child, parent). A record ships again only when its digest changes (`bin/idb:706`). `parent_id` is also in the `idb.links` key (`stack/sql/001-schema.sql:103`). So a shipped link with a wrong parent stays, and a fix adds a second row.
- `stack/sql/mv/links.sql:13` sets `root_id` = the child for kinds `delegated` and `continuation`. Its `harness = 'link'` branch passes each field of a T3 Code link record through. A launch link of kind `delegated` needs no change there.
- 5 query files and `links.sql` treat `delegated` as "a top-level session that another session started", for example `queries/session_tree.sql:31` and `queries/sessions_groups.sql:26`.
- `queries/session_tree.sql:29` reads `idb.links` by `child_id` with no kind filter. A message link row would become a parent candidate in the tree walk.
- `queries/session_run_trace.sql:64-65` takes a tool call's start from the call part's time and its end from the result part's time.
- `queries/session_transcript.sql:24-29` and `queries/session_turns.sql:10` order parts by time. The line time of a code-mode item is its completion time, so both new parts sit at the end of the call, and the run trace shows the call with no length.

Codex transcripts (both installs, read-only `clickhouse-client --readonly=1`):

- A direct call is a `response_item` with payload type `function_call`, `namespace: mcp__t3_code_direct` and the bare `name` (`delegate_task`, `t3_thread_wait`). `stack/sql/mv/parts.sql:82-87` stores the bare name and drops the namespace. No other T3 Code namespace occurs.
- The inventory counts 187 direct calls. 1 of them is a copied line (`copied = 1`), which gives no part, so 186 calls get the new name.
- The `function_call_output` of each direct call is `Wall time: N seconds\nOutput:\n` and then a JSON object. The 3 failed calls hold an error object with `_tag`. `parts.sql:91-95` sets `is_error` 0 for every Codex function call output.
- Claude Code T3 Code error results have `is_error` 1. 20 of 29 hold a JSON object with `_tag: OrchestratorMcpFailure`. No successful result has `_tag`.
- A call from code mode (inside an `exec` script) is only an `event_msg` line with payload type `item_completed`, `started_at_ms`, `completed_at_ms`, and an item of type `McpToolCall` with `id`, `server`, `tool`, `arguments` (object), `status`, `duration` and `result` (`content`, `structuredContent`, `isError`). The line's time is the completion time. Codex writes no `item_started` line for it. `parts.sql:72` reads only `response_item` lines, so these calls have no part today.
- A direct call also writes an `McpToolCall` item with server `t3-code-direct`. That item duplicates the `function_call`. For the 3 failed calls, its result holds a text item with `_tag` and `isError` 1.
- The 762 item ids are unique and match no Codex call id.
- 682 of 762 code-mode items on the development computer and 40 of 40 on the Mac have one result text item, equal to `structuredContent`. Most other items hold more text items. 7 `html_preview` items hold 1 text item and 1 image. `parts.sql` joins the text items of a Claude Code MCP result with a newline. The same rule gives the same text for a Codex item. `stack/sql/mv/media.sql:34-39` reads only Codex `response_item` lines, so the image does not reach the media table.
- The text of these results holds 28 PR references in 15 sessions on the development computer and 0 on the Mac. Each of the 28 is already in its session's parts.
- No code reads the bare Codex names `delegate_task` or `t3_thread_wait` (search of `queries`, `app/src`, `app/server`, `explorer`, `stack`).

Install behavior:

- `intellagents:355` `update` runs `git pull` and `up`. `up` runs `migrate` (`intellagents:169`), which applies each view body with `MODIFY QUERY` (`scripts/stack.py:237`). After that, new lines get the new parts. Stored lines change only with `./intellagents rebuild` (`scripts/stack.py:339`).
- `intellagents:252-256` writes the demo history only when the demo home folder (under `.demo`) has no `.claude` folder. `intellagents:247` removes the demo with `down --volumes`. A `COMPOSE_PROJECT_NAME` in the shell overrides `.env.demo` (`compose.yaml:4`).

## Plan

- [x] 1. **Launch links in the collector.** In `t3_links`, after the lineage rule, take each thread with `creationSource: mcp`, no lineage parent, and no subagents row that names it as a child. Read its first message (`ORDER BY created_at, message_id LIMIT 1`). When its `senderThreadId` names another thread, yield a `delegated` link:
  - Child: the first native session of the thread.
  - Parent: the sender thread's latest message with a `run_id`, at or before the first message (`created_at <=`, newest first). The session of that run is the parent: the native session of the run's `provider_thread_id` in `orchestration_v2_projection_runs`. With no runs table or no runs row, use `at_run`. When the runs row names a provider session with no native id, make no link in this sweep: a later sweep can find it, and a shipped wrong parent stays. With no such sender message, use the sender's first native session.
  - spawn_ref: the thread id. ts: the first message `createdAt`.
  - detail: `parent_thread`, `child_thread`, `origin: sender`, `title`, `driver`, `provider`, as the lineage rule writes them. `sender` names the evidence (the sender of the first message), as `lineage` does for the lineage rule.
  - The collector reads only ids from the messages table (`json_extract` of `senderThreadId` in SQL), never message text.
  - With no messages table, there are no launch links. Every other link stays the same.
  - Add the rule to the `t3_links` docstring. Update the comments of `LinkKind.DELEGATED` (bin/idb), `LinkKind.Delegated` (`tree-model.ts`) and `StarterKind.Delegated` (`app/src/data/session-cards.ts`). Comments only.
  - Check: new tests in `tests/test_idb.py` class `T3Links`:
    - the launch link and its fields;
    - a sender with 2 sessions whose run ranges overlap: the parent is the session that the runs table names, not the one `at_run` picks;
    - no runs table: the `at_run` fallback;
    - no second link for a thread that lineage or a subagents row covers;
    - no link for a thread with `creationSource: web`, and none for a first message with no sender;
    - an older state file without the messages table keeps the 6 existing links;
    - the ship count.
- [x] 2. **Codex T3 Code calls as parts.** In `stack/sql/mv/parts.sql`:
  - The `function_call` name branch: namespace `mcp__t3_code_direct` gives the name `mcp__t3-code__<name>`. Other namespaces keep the bare name. The output part does not change: it keeps the Codex wrapper and `is_error` 0.
  - A new branch for a Codex line (copied = 0) of type `event_msg`, payload type `item_completed`, item type `McpToolCall` and item server `t3-code`. It gives a `tool_call` part (role assistant, id = item id, name `mcp__t3-code__<tool>`, input = the arguments JSON) and a `tool_result` part (role tool, same id, text = the text items of `result.content` joined with a newline, error = status `failed` or `result.isError`).
  - An item of server `t3-code-direct` gives no part.
  - Check: a new test `tests/test_codex_t3_parts.py` in the form of `tests/test_hook_parts.py`, run against the test install's ClickHouse. It runs the body over a temporary table. Cases:
    - a `mcp__t3_code_direct` call gets the name `mcp__t3-code__<name>`;
    - a `collaboration` call and a `mcp__codex_apps__*` call keep their bare names;
    - a `t3-code` item gives 2 parts with the item id, the name, the input and the result text;
    - a `t3-code-direct` item, an item of another server and a line with `copied = 1` give no part;
    - status `failed` sets `is_error`, and `isError` sets it too;
    - the content items join as Claude Code results do (`parts.sql:53`): each item gives its `text` (an image gives an empty string), joined with a newline;
    - a result with a PR link gets its `pr_refs` entry.
  - `./intellagents demo` runs `migrate`, which applies the body and its link model checks.
- [x] 3. **Demo data.** A new function in `scripts/demo/make-demo-home.py` adds invented history, after the existing stories, so that the earlier files do not change:
  - A Claude Code session with T3 Code calls from each group that has calls (Appendix A). It launches a thread and sends it a message.
  - The launched Claude Code session. Its first prompt starts with the T3 Code sender prefix. `write_t3` writes its thread (id `mcp:launch:<hash>`, `creationSource: mcp`, no lineage parent), its native session, and the messages and runs of both threads (the first message with `senderThreadId`).
  - A Codex session with an `exec` call whose T3 Code calls are `McpToolCall` items, and one direct `delegate_task` call with the real output wrapper and its duplicate `t3-code-direct` item.
  - Update the comments that list what the script writes: the `<agent>` block, the `T3_TABLES` docstring and the `write_t3` docstring.
  - Check: `env -u COMPOSE_PROJECT_NAME ./intellagents demo --remove`, write `.env.demo` again, then `env -u COMPOSE_PROJECT_NAME ./intellagents demo --no-open`. On the test database: one `delegated` link with `origin` `sender` under the launcher session, Codex parts with `mcp__t3-code__` names, and no part from a `t3-code-direct` item. In the test app at 1440 px (chrome-devtools-agent): the launcher's session page shows the launched session in its tree, and the Sessions list grouped by parent shows both in one group.
- [x] 4. **Final checks.** Run the Validation block. Keep the test install for the reader spec. Remove it with `env -u COMPOSE_PROJECT_NAME ./intellagents demo --remove` before the final report.

## Behavior changes

| #   | Behavior and input                                                                                                                        | Today (file:line) → after                                                                                   | Consumers                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Data in flight                                                                                                                              | Reach                                                                                                                | Proof                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 1   | `idb.links` for a thread with `creationSource: mcp` whose first message has `senderThreadId`, with no lineage parent and no subagents row | No link (`bin/idb:662`) → a `delegated` link from the launcher's native session, `detail.origin` = `sender` | `queries/session_tree.sql`, `session_tree_activity.sql`, `session_previews.sql`, `sessions_groups.sql`, `session_cards.sql`: the tree, the Sessions groups, "started by" and the agent line. The node label is "Delegated session", and the lineage line says "Delegated from" (`tree-model.ts:63`). The rule also matches future threads that `create_threads`, `t3_worktree_handoff` or `t3_thread_transfer` start, when their first message names a sender (none exist today). | The collector derives links from the state file at each sweep, so the next sweep ships links for existing launched threads too. No rebuild. | 8 threads on the development computer. The Mac has 0 `t3_thread_launch` calls, so its reach is probably 0.           | Step 1 tests. Step 3 query and screen check. |
| 2   | `idb.parts.tool_name` of a new Codex `function_call` line with namespace `mcp__t3_code_direct`                                            | Bare name (`parts.sql:82-87`) → `mcp__t3-code__<name>`                                                      | Reader tool cards (today the generic card), the classic explorer (`explorer/public/reader.js:830`), search by tool name, tool counts (the same count, a new name)                                                                                                                                                                                                                                                                                                                 | New lines only. Stored rows keep the bare name (non-goal).                                                                                  | 186 stored calls on 2 installs would change with a rebuild. New calls change after the update.                       | Step 2 test                                  |
| 3   | `idb.parts` for a new Codex `McpToolCall` line of server `t3-code`                                                                        | No part (`parts.sql:72`) → 1 tool call part and 1 tool result part, both at the line time                   | Reader (the generic MCP card until the reader spec), the classic explorer, `session_transcript.sql`, `session_run_trace.sql` and `session_turns.sql` (time order), tool call and tool error counts of Codex sessions (higher), the p95 flags of `sessions_list.sql`, search                                                                                                                                                                                                       | New lines only. Stored lines get no parts (non-goal).                                                                                       | 802 stored items on 2 installs would change with a rebuild. New calls change after the update.                       | Step 2 test                                  |
| 4   | `idb.parts.pr_refs` of the new Codex tool result parts (`parts.sql:26`)                                                                   | No parts → PR references from the result text                                                               | The PR column and PR filters of `sessions_list.sql` and other queries that read `pr_refs`                                                                                                                                                                                                                                                                                                                                                                                         | As row 3                                                                                                                                    | 28 references in 15 sessions on the development computer in stored lines, each already in its session. 0 on the Mac. | Step 2 test                                  |
| 5   | The demo history of `./intellagents demo`                                                                                                 | Today's stories → the same stories, then a T3 Code family (launcher, launched session, Codex session)       | The demo install, screenshots of the demo                                                                                                                                                                                                                                                                                                                                                                                                                                         | None: a new demo home                                                                                                                       | 1 demo install                                                                                                       | Step 3 check                                 |

## DO NOT CHANGE

- `stack/sql/001-schema.sql`: no column, key or engine change of `idb.links` or `idb.parts`.
- `stack/sql/mv/links.sql`: the launch link passes through the existing `harness = 'link'` branch.
- The existing `t3_links` rules and their outputs, including their use of `at_run`. The 4 existing `T3Links` tests pass with no edit.
- The record key and digest logic of `ship_metadata` (`bin/idb:694-706`).
- `t3_metadata` (`bin/idb:521`): titles and session metadata.
- `parts.sql` branches other than the Codex `function_call` name and the new `item_completed` branch. The `ts` of every part stays the line time. The Codex `part_uid` formula (`file_key:offset:index`) applies to the new parts too. The Codex `function_call_output` branch keeps its text and `is_error` 0.
- `stack/sql/mv/media.sql`.
- The tree queries (`queries/session_tree*.sql`, `session_previews.sql`, `sessions_groups.sql`, `session_cards.sql`) and the node labels of `tree-model.ts`.
- Codex names in the `collaboration` namespace (`spawn_agent`, `send_message`, `wait_agent` and others) stay bare.
- The existing demo stories and their files.

## Validation

Each command exists in this checkout (verified 2026-11-28). Run the heavy ones under the shared lock.

```sh
TMPDIR=<scratch folder> python3 -m unittest discover -s tests
IDB_TEST_CLICKHOUSE_URL=<test install ClickHouse HTTP URL, user agent> python3 -m unittest tests.test_codex_t3_parts tests.test_hook_parts
pnpm -C app typecheck
env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE=$PWD/.env.demo flock <lock> pnpm -C app test
flock <lock> pnpm -C app build && (cd explorer && flock <lock> node --test .)
pnpm exec vp fmt --check <each changed file>
```

The explorer suite has two known failures on the development computer (passkey browser tests). Any other failure blocks.

## Evals

No. The change alters no prompt, model call or model output.

## Rollback

Revert the commits, then run `./intellagents update` to apply the old `parts.sql` body. Lines that arrived while the change ran keep their new parts until a `./intellagents rebuild`. The launch link records stay in `idb.raw_lines` and keep their links. They are correct data, so the rollback keeps them.

## Inputs for the reader spec

The second spec must use these facts:

- A Codex direct call's result text starts with `Wall time: N seconds\nOutput:\n`. The card removes it before it reads the JSON.
- A T3 Code result is an error when the part has `is_error` 1 or its JSON has `_tag`. A Codex direct call has `is_error` 0 even when it failed.
- Stored Codex history has the new parts only after the owner runs `./intellagents rebuild`. A card for a stored direct call can see the bare name `delegate_task` or `t3_thread_wait` with harness `codex`.
- A Codex `html_preview` screenshot is not stored as an image. The card shows the text result only.
- Not every received message has the sender prefix. 7 of the 8 launched Claude Code sessions have a prefixed prompt, and 247 of 372 delegated-task sessions have one.
- A thread id maps to 1 or more native sessions (`idb.session_meta`, source `t3-code`). A card that links to a thread needs a rule for the session. The runs table names the session of each run, but the database has no copy of it today.
- Both parts of a Codex code-mode call have the completion time. The item's `duration` is not in a part.
- `detail.origin` of a T3 Code link is `app_owned` or `provider_native` (subagents rows), `lineage` or `sender`.

## Decision Log

- 2026-11-28 — Routing: mini, signal 9. Signal 4 does not match: this spec ends before the wait for `feat/transcript-agent-cards`, and the reader cards get their own spec. Signal 1 does not match: the view change applies to new lines only, and stored history is a non-goal. The owner decides whether to run `./intellagents rebuild`.
- 2026-11-28 — `delegatedFrom` does not fill `lineage.parentThreadId`. The launch link comes from the `senderThreadId` of the thread's first message in the state file.
- 2026-11-28 — The launch link uses kind `delegated` with `detail.origin` = `sender`. A new kind needs a change in `links.sql` and 5 query files. `sender` names the evidence, not the tool, because the same evidence can come from `create_threads`, `t3_worktree_handoff` or `t3_thread_transfer` later.
- 2026-11-28 — The launch link comes from the state file, not from transcripts. A transcript result names a T3 thread id, and `idb.links` needs native session ids. Only the state file maps them when the collector runs.
- 2026-11-28 — No message link rows in `idb.links`. A message row would become a parent candidate in the tree walk.
- 2026-11-28 — The launch parent comes from the runs table, with `at_run` as the fallback. `at_run` picks the wrong session when run ranges overlap, and a shipped wrong parent cannot be removed.
- 2026-11-28 — Found bug, not fixed here: the existing `delegate_task` rule uses `at_run`. 125 of 416 `delegate_task` links (and 28 native subagent links, where the native transcript link wins in the tree) get a different parent than the runs table names. A fix changes shipped links and needs a cleanup of the old rows, so it is an owner decision and a separate change.
- 2026-11-28 — Codex: parts for code-mode items of server `t3-code` only. Items of `t3-code-direct` give no part, because their `function_call` gives one. The direct call's output keeps the Codex wrapper and `is_error` 0. The reader removes the wrapper and reads the error from `_tag`, so the SQL needs no second change. If Codex ever calls server `t3-code` directly, that call would show twice. No such call exists today.
- 2026-11-28 — Both parts of a code-mode item keep the line time. Revision 4 gave the call part its start time, for a minor finding of round 3. The owner's gate rule removed it: no extra machinery for a minor finding. The run trace shows these calls with no length.
- 2026-11-28 — Advisor round 1: REJECT. Major: the parent rule picked the wrong session for 1 of 8 launches; the Step 3 check could not write new demo history; the history plan and routing were not stated; the port rule was not addressed. Minor: no creation check, rollback and ship key, a missing `pr_refs` row, evidence gaps, wrong citations, comment drift, the ignored spec folder, the Step 4 enum form. All fixed in revision 2. The spec folder is ignored by `.gitignore:6`, so the commit adds the file with `git add -f`.
- 2026-11-28 — Advisor round 2: REJECT. Major: `at_run` picks the wrong session when run ranges overlap; the same bug in existing links was not recorded; Codex direct call results carry a wrapper and no error flag; signal 4 matched while the reader steps stayed in this spec. Minor: the prefix claim, the thread-to-session rule, citations, the Mac `pr_refs` evidence, the docstring and the scope of the launch rule, consumers, the Step 2 test cases. All fixed in revision 3: the reader steps moved to a second spec.
- 2026-11-28 — Advisor round 3: REJECT. Major: signal 1 matched, because the Goal needed a rebuild of stored history. Minor: no check of the rebuild route, lost call start times, evidence errors (failed direct items, image items, missing outputs, direct call counts), a self-contradicting fallback sentence, no screen check, demo comment drift, `demo --remove` without `env -u`, the origin label for future threads. Fixed in revision 4: stored history is a non-goal, and each minor finding is fixed.

- 2026-11-28 — Advisor round 4: APPROVE, no P0 or P1 defect. Notes applied: no link when a run maps to no native session, ids only from the messages table, the Claude Code join rule for result items, the "Delegated from" label. Note for the PR: AGENTS.md asks for `./intellagents rebuild` after a view change. Without it, the count of a direct-call tool splits between the bare name and the new name.
- 2026-11-28 — Steps 1 to 3 built. Step 1: 11 `T3Links` tests pass; on the real state file the rule gives 8 launch links, and each parent session holds the `t3_thread_launch` call (8 of 8). Step 2: the view test passes on the test install; on real Codex lines the body gives 762 call parts, 762 result parts, 16 errors and 28 results with PR references. Step 3: the 103 earlier demo files are byte-identical; the test install shows the launched session in the launcher's tree and in its Sessions group. Each step passed a fresh review with no P0 or P1 finding.
- 2026-11-28 — Step 4: Python suite 138 tests OK (2 skipped: the view tests, which pass on the test install); app type check OK; app tests 1769 of 1769 in 101 files; app build OK; explorer 107 of 108 (the 1 failure is a known passkey browser test of the development computer). The test install was removed to free the loaded computer. The reader spec builds a new one after its rebase.
- 2026-11-28 — Owner rule: the advisor and review gates block only on P0 or P1 defects. Minor findings get a cheap fix or a note, and no new round.

## Appendix A — Tool groups and renderings

These are the renderings that the reader spec builds. Rules for every group:

- Tool inputs and results are untrusted data. A card shows them as text, code or formatted JSON text. A card never renders them as HTML.
- A card links to a session only when the T3 thread id maps to a native session. Else it shows the thread title or id as text.
- A URL from a tool result (a PR or issue URL) becomes a link only with the protocols that the reader's Markdown links allow (`safe-markdown.ts:108`).
- Tooltips are HTML. No native `title` attribute and no SVG `<title>`.

| Group                      | Tools                                                                                                                                                                                                                                                                 | Rendering                                                                                                                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Child agents               | `delegate_task`, `t3_thread_launch`, `create_threads`                                                                                                                                                                                                                 | The agent card of `feat/transcript-agent-cards`: title, the task or first message as folded text, provider and model, mode and workspace, status and summary, a link to the child session. `create_threads`: one card for each thread. |
| Thread messages            | `t3_thread_send`, `t3_thread_send_attachments`                                                                                                                                                                                                                        | A message card: "Message to <thread title>", mode, delivery, the message as folded text, a link to the receiving session. The receiving prompt shows "Message from <thread title>" with a link to the sending session.                 |
| Thread and task actions    | `task_status`, `task_cancel`, `t3_thread_read`, `t3_thread_wait`, `t3_thread_interrupt`, `t3_pending_request`, `t3_workflow_stop`, `t3_background_wait`, `t3_thread_update`, `t3_thread_configure`, `t3_thread_organize`, `t3_thread_transfer`, `t3_worktree_handoff` | One row: the action, the target thread or task (linked when it maps), a status chip. The result is folded as formatted JSON text.                                                                                                      |
| Thread lists               | `t3_thread_list`, `t3_thread_search`                                                                                                                                                                                                                                  | The query, then the found threads as a list: title and status, each linked when it maps.                                                                                                                                               |
| Pull requests and CI       | `pull_request_*`, `link_pull_request`, `link_pull_requests`, `unlink_pull_request`, `unlink_pull_requests`, `watch_pull_request`, `unwatch_pull_request`, `list_thread_pull_requests`, `read_pull_request_guide`, `write_pull_request_guides`, `ci_logs`, `ci_rerun`  | The action and a PR chip: `owner/repo#number`, title, state, check state. `ci_logs` shows its log as terminal output.                                                                                                                  |
| Issues                     | `create_issue`, `read_issue`, `comment_on_issue`, `set_issue_state`, `list_issues`, `link_issue`, `unlink_issue`, `list_thread_issues`                                                                                                                                | The action and an issue chip: reference or URL, title, state. A comment is folded text.                                                                                                                                                |
| Message to the user        | `send_to_user`                                                                                                                                                                                                                                                        | A message marked "Sent to the user". The text renders as Markdown with the reader's plugins, which show raw HTML as text.                                                                                                              |
| Rendered pages             | `html_preview`, `html_render`                                                                                                                                                                                                                                         | "Rendered page": title or path, size, console message count, error. The HTML source is folded code and never renders. A screenshot shows when the reader already has it as an image.                                                   |
| Browser and device preview | `preview_*`, `t3_preview_close`, `t3_preview_list`, `device_*`                                                                                                                                                                                                        | One row: the action, the page title and URL as text, the tab. A snapshot's visible text is folded. A script is code, and its value is text.                                                                                            |
| Secrets                    | `request_secret`                                                                                                                                                                                                                                                      | One row: "Asked for a secret", label, reason, delivery, status. The card never shows `value`, `file`, the raw input or the raw result.                                                                                                 |
| Schedules                  | `schedule_task`, `list_scheduled_tasks`, `run_scheduled_task_now`, `delete_scheduled_task`                                                                                                                                                                            | Title, schedule, next run, enabled, the bound thread (linked when it maps). The prompt is folded text.                                                                                                                                 |
| T3 Code setup              | `orchestrator_capabilities`, `t3_environment_*`, `t3_project_*`, `t3_theme_*`, `t3_worktree_list`, `t3_worktree_status`, `t3_attachment_*`, `t3_queue`, `t3_submit_output`                                                                                            | One row: the action and its main name (project title, environment label, worktree branch). The result is folded as formatted JSON text.                                                                                                |

## Appendix B — Inventory

Calls of each T3 Code tool on two installs (the development computer and the owner's Mac), counted 2026-11-28. Sources: Claude Code tool call parts named `mcp__t3-code__<tool>`, Codex `McpToolCall` items of server `t3-code`, and Codex `function_call` items with namespace `mcp__t3_code_direct`. The duplicate `t3-code-direct` items are not counted. The tool list is the list of the T3 Code MCP server: 92 tools.

| Group                      | Tool                        | Claude Code calls | Codex calls |
| -------------------------- | --------------------------- | ----------------: | ----------: |
| Child agents               | `delegate_task`             |               270 |         181 |
| Child agents               | `t3_thread_launch`          |                 7 |           2 |
| Thread messages            | `t3_thread_send`            |                90 |         202 |
| Thread and task actions    | `t3_thread_read`            |                17 |         224 |
| Thread and task actions    | `t3_background_wait`        |               116 |           0 |
| Thread and task actions    | `task_status`               |                 9 |           2 |
| Thread and task actions    | `task_cancel`               |                 3 |           6 |
| Thread and task actions    | `t3_thread_wait`            |                 2 |           6 |
| Thread and task actions    | `t3_pending_request`        |                 2 |           5 |
| Thread lists               | `t3_thread_list`            |                 3 |          15 |
| Thread lists               | `t3_thread_search`          |                 2 |           1 |
| Pull requests and CI       | `pull_request_read`         |                19 |          25 |
| Pull requests and CI       | `link_pull_request`         |                12 |           0 |
| Pull requests and CI       | `pull_request_update`       |                12 |           0 |
| Pull requests and CI       | `pull_request_create`       |                 6 |           0 |
| Pull requests and CI       | `pull_request_merge`        |                 5 |           0 |
| Pull requests and CI       | `unwatch_pull_request`      |                 5 |           0 |
| Pull requests and CI       | `watch_pull_request`        |                 5 |           0 |
| Pull requests and CI       | `link_pull_requests`        |                 2 |           2 |
| Pull requests and CI       | `pull_request_respond`      |                 4 |           0 |
| Pull requests and CI       | `ci_logs`                   |                 0 |           3 |
| Issues                     | `link_issue`                |                 4 |           0 |
| Issues                     | `read_issue`                |                 1 |           0 |
| Message to the user        | `send_to_user`              |                17 |           0 |
| Rendered pages             | `html_preview`              |                 5 |          34 |
| Rendered pages             | `html_render`               |                 2 |          21 |
| Browser and device preview | `preview_snapshot`          |                 2 |          36 |
| Browser and device preview | `preview_open`              |                 3 |          26 |
| Browser and device preview | `preview_evaluate`          |                 4 |          19 |
| Browser and device preview | `preview_status`            |                 2 |          19 |
| Browser and device preview | `preview_act`               |                 3 |          10 |
| Browser and device preview | `preview_navigate`          |                 3 |           8 |
| Browser and device preview | `t3_preview_close`          |                 2 |           9 |
| Browser and device preview | `preview_wait_for`          |                 5 |           0 |
| Browser and device preview | `preview_resize`            |                 1 |           2 |
| Browser and device preview | `device_list`               |                 1 |           0 |
| Browser and device preview | `t3_preview_list`           |                 1 |           0 |
| Secrets                    | `request_secret`            |                 3 |          11 |
| Schedules                  | `list_scheduled_tasks`      |                 2 |          42 |
| Schedules                  | `schedule_task`             |                 1 |          41 |
| Schedules                  | `run_scheduled_task_now`    |                 0 |           1 |
| T3 Code setup              | `orchestrator_capabilities` |                14 |          21 |
| T3 Code setup              | `t3_environment_links`      |                 5 |           8 |
| T3 Code setup              | `t3_environment_read`       |                 6 |           3 |
| T3 Code setup              | `t3_project_list`           |                 3 |           2 |
| T3 Code setup              | `t3_project_create`         |                 1 |           1 |
| T3 Code setup              | `t3_worktree_status`        |                 1 |           1 |
| T3 Code setup              | `t3_project_update`         |                 1 |           0 |
| **All**                    | **48 tools with calls**     |           **684** |     **989** |

Tools with no calls yet:

- Child agents: `create_threads`
- Thread messages: `t3_thread_send_attachments`
- Thread and task actions: `t3_thread_configure`, `t3_thread_interrupt`, `t3_thread_organize`, `t3_thread_transfer`, `t3_thread_update`, `t3_workflow_stop`, `t3_worktree_handoff`
- Pull requests and CI: `ci_rerun`, `list_thread_pull_requests`, `pull_request_list`, `pull_request_review`, `read_pull_request_guide`, `unlink_pull_request`, `unlink_pull_requests`, `write_pull_request_guides`
- Issues: `comment_on_issue`, `create_issue`, `list_issues`, `list_thread_issues`, `set_issue_state`, `unlink_issue`
- Browser and device preview: `device_close`, `device_open`, `device_screenshot`, `preview_dialog`, `preview_recording_start`, `preview_recording_stop`, `preview_set_appearance`
- Schedules: `delete_scheduled_task`
- T3 Code setup: `t3_attachment_discard`, `t3_attachment_prepare_upload`, `t3_environment_link`, `t3_environment_preferences_update`, `t3_environment_unlink`, `t3_project_clone`, `t3_project_delete`, `t3_project_read`, `t3_queue`, `t3_submit_output`, `t3_theme_read`, `t3_theme_set`, `t3_worktree_list`
