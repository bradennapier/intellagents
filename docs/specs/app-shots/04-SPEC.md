# app-shots

> TLDR: Two stacked pull requests.
>
> - **PR 1 (`feat/history-coverage`)** shows each history line type that is dropped today: 30 types, 3,035 lines in install A and 22,700 in install B. It covers mid-turn messages and their images, with a reader display.
>   - A registry decides each line type.
>   - A test fails on a mismatch between the registry and `parts.sql`.
>   - `migrate` warns about recent line types that the registry does not name, and never stops.
>   - The Python test suite fails on such types when a local install is set up, as the app tests connect to one.
>   - A one-time, batched step fills the parts and media of old lines.
> - **PR 2 (`feat/app-shots`)** shows a T3 Code app shot as one card: app name, window title, image, and the element tree with element boxes.
>
> Blast radius: `idb.parts`, `idb.media` and `idb.attachments` rows, the new table `idb.backfills`, prompt and session counts, titles, turns, Workflow run status, the reader, the Media view, the collector.
>
> Rollback: revert, delete the marker row, then `./intellagents rebuild`. Routing: full tier (signal 1).

## Goal / Non-goals

**Goal**

- Each Claude Code and Codex line type in history has a recorded decision: a part shows it, another table reads it, or it is skipped with a reason.
- Each history type that is dropped today shows as a part, also for lines that an install stored before the update.
- A T3 Code app shot shows as an app shot: name, title, image and element tree, in the transcript and in the Media view.

**Non-goals**

- A Codex app shot feature. No sample exists (03-DISCOVERY.md F7). The parser has one adapter per source, so a sample adds one adapter.
- The hook block of `parts.sql`, `async_hook_response` and `stop_hook_summary`. The hook inventory work owns hooks.
- The empty "other" parts of Codex bookkeeping items (`additional_tools`, `configuration_update` and 4 more). They stay as today.
- Changes to the search queries (D4), and to the 8 prompt counts that count every user text part (F6). A filter there is a separate change.
- Task notification cards. The agent cards work owns their design. M4 only keeps a mid-turn notification inside the agent turn.
- The classic reader at `/classic/` (`explorer/public/reader.js`). It shows the new parts with its generic rendering.

## Decisions

- **D1. Each `queued_command` line makes one part set, with no deduplication.**
  - F3 shows no copy that Claude Code writes. The 5 exact repeats are later sends by the user.
  - A string prompt that is empty or only white space makes no part.
  - An array prompt makes one part for each block, also for an empty text block, as the user and assistant block does today. So the part index is always the block index, which `media.sql`, `blockOf` and `line_media` also use.
  - The reader shows the prompt card of an empty text part when its message has images, with the images (M4). So `[empty text, image]` shows its image.
- **D2. A mid-turn message keeps `tool_name` empty and gets `tool_input` = `queued:<origin>`.**
  - `<origin>` is `origin.kind` when the line has it. Else it is `task-notification` when `commandMode` is `task-notification`. Else it is `human`.
  - Role: `user` for `human` and `task-notification`, else `agent`. A new origin kind is not a prompt until someone decides.
  - `parts.sql`, `media.sql` and `bin/idb` (D7) hold the same rule. Tests check each copy with the same cases, including lines with no origin.
  - Every part of the line (text, image, other) carries the marker.
  - Reason: `search_sessions.sql:20` and `compare_activity.sql:38` read `tool_name` of every part.
  - Cost: in-session find counts the words of the marker (`queued`, the origin name), which the card does not show.
- **D3. A history note is a new part type `note`, role `system`, `tool_name` empty, `tool_input` = the line type or subtype (for example `edited_text_file`).**
  - The note card shows the kind as text, so find matches on it are on screen.
  - Reason: a `text` part feeds `pr_refs` (`parts.sql:26`), the `talk` activity (`session_turns.sql:17`, `session_activity.sql:12`) and the text rules of the reader. The `hook` and `event` part types already work this way.
  - The text rules are in M2. A note can have empty text. `isEmptyText` (`transcript-model.ts:411-418`) hides only `text` and `other` parts.
- **D4. The element tree stays in search.**
  - It is the only text of what the captured window showed, because the image has no text layer. Search matches it today (F8).
  - The card renders the tree text inside a closed disclosure, so find can open it.
  - The find count of an app shot prompt can be higher than the matches on screen, because `session_search.sql` also counts the JSON keys and the wrapper lines. The Raw view shows them.
- **D5. Coverage checks, each one function in a new module `scripts/history.py`.**
  - **`check_parts(query)`** runs the `parts.sql` body over one invented line for each registry row. It returns the rows whose result disagrees with the registry. Only `test_parts_follow_the_registry` calls it: both files are in the repo, so a run on each install would show nothing new.
    - It cannot see a `parts.sql` branch for a type that the registry does not name. Review owns that case.
  - **`after_views(query)`** runs `unknown_types` and then the backfill. `migrate` calls it once, after its view loop and its existing checks, and names no schema file before that loop. It never raises: it catches `SystemExit` and `Exception` for each step and prints a note.
  - **`unknown_types(query, days=None, limit_seconds=None)`** returns the `(harness, type, subtype)` groups of `claude-code` and `codex` lines that the registry does not name. A cut line (`truncated = 1`) has the type `(cut)` in the query and in the registry. A valid line with no type gets `(none)`, which the registry does not name.
  - `query` is the SQL function: `migrate` passes `stack.sql`, and the tests pass a fake or an HTTP function.
    - `after_views` calls it with `days=7` (`ts`) and `limit_seconds=10` (`timeout_overflow_mode` `break`), and prints the groups as a warning.
  - **The tests** call the same 2 functions.
    - `test_parts_follow_the_registry` uses a test ClickHouse.
    - `test_install_has_no_unknown_type` uses the local install, which it finds as the app tests do (`INTELLIGENTS_ENV_FILE` or the repo `.env`, reader user, `app/server/global-setup.ts:10-27`). It reads type names and counts only, over all history, with no time limit of its own. The reader profile limits a query to 60 s. A timeout fails the test. It skips, with a message, when no install is set or the install does not answer.
  - `stack.py` adds its own folder to `sys.path` before `import history`, so a load of `stack.py` by file path (`tests/test_stack.py:10-12`) still works.
- **D6. The one-time backfill (`scripts/history.py`).**
  - `migrate` runs it once per install. The row `history-parts-1` in the new table `idb.backfills` records that it finished.
  - It works in batches by host and 32 file buckets, as `rebuild` does (`scripts/stack.py:339-356`).
  - Each batch source keeps only the lines of the 30 new types. The filter comes from one constant in `history.py`, and a test checks that each of its types is a `part` row of the registry.
  - `backfill_queries(raw, parts, media)` returns the list of statements of one batch. The host and the bucket go in as query parameters, never as SQL text (`scripts/stack.py:195-199`). The list drops and creates its temporary table first, so a second run in the same session works.
  - `migrate` sends each batch list in one `--multiquery` call. A temporary table holds the batch lines once. The parts insert and the media insert read that table. Each insert skips keys that exist: its `NOT IN` key set reads the parts (or the media rows) of the batch's sessions, through the primary key, with the `(file_key, offset)` of the batch lines. It reads no `tool_input`.
  - On an error it prints a note and writes no marker (`after_views`). The next `up` tries again.
  - `rebuild` writes the marker after it refills. When the table does not exist yet (a `rebuild` before the first new `migrate`), it prints a note. The rollback deletes the marker.
  - Cost: not measured. The batches make the same reads as `rebuild`: the bucket filter cannot use the sort key, so each batch can read all lines of its host. The step prints its progress for each host. One full type count of install B took 14.8 s.
- **D7. The collector reads human-origin mid-turn prompts only, in `prompt_texts`.**
  - Text from another agent must not name a local file that the collector sends (`bin/idb:808-817`).
  - For old lines, `idb media-backfill` queues the T3 Code files. A queued line holds the original image inline (F7), so the reader needs no attachment row to show it.
- **D8. App shot data: the prompt text only.** The T3 Code store capture (M7) is dropped under the owner's rule against over-engineering (2026-11-29). The prompt text holds the whole capture. The store adds only the icon, the app ID and the capture time, for 3 messages on computer A. The owner can ask for it later: it is one more adapter in `app-shot.ts`.
- **D9. Reader turns.** A note and a mid-turn task notification always sit on the agent side (`sideOf`). A human mid-turn message sits on the user side and starts a turn, because the user spoke.
  - Reason: a fixed side for each item keeps the turn keys of `keepTurnKeys` stable when the reader loads earlier parts (`transcript-model.ts:259-276`). A side that depends on the item before it can join 2 turns or give 2 turns the same key.
  - Cost: a note of a user action (for example `local_command`) shows under an agent turn head. A note before the first prompt makes a short agent turn. A note between 2 user parts splits the user turn.
  - `session_turns.sql` agrees: notes and task notifications are not prompts there.
- **D10. One feature for each PR, and new code in new files.**
  - PR 1 holds history coverage end to end (M1-M4). PR 2 holds app shots (M5-M7).
  - `feat/transcript-agent-cards` and `feat/hook-inventory` change some of the same files (F9). So these shared files get small edits only:
    - `parts.tsx`, `transcript-model.ts`, `widgets.tsx`, `PromptMedia.tsx` and `media-model.ts`;
    - `scripts/demo/make-demo-home.py` (new functions only), `tests/test_stack.py` and `docs/setup.md`;
    - the role line of `media.sql`;
    - `stack.py` (an import, calls in `migrate` and `rebuild`, one maintenance command);
    - `bin/idb`.
  - Each `parts.sql` change is its own block after the hook block.

## Milestones

### M1: The history type registry and its tests (PR 1)

**Scope**

- `stack/history-types.tsv`: one row for each `(harness, line_type, subtype)` of the coverage table, with `handling` (`part`, `other` or `skip`) and `reason`.
- New module `scripts/history.py`:
  - `history_types()`.
  - `fixture_lines()` builds one invented raw line for each registry row. Each line has its type fields, minimal content, a `uuid`, `session_id` and `harness`.
  - `check_parts(query)`.
  - `unknown_types(query, days=None, limit_seconds=None)`.
  - `after_views(query)` (M2 and M3 add its steps).
- `tests/test_history_types.py`:
  - `test_registry_rows_are_complete` (always runs): the columns, the 3 handling values, a reason on each row, and no duplicate key.
  - `test_fixture_lines_match_their_rows` (always runs).
  - `test_parts_follow_the_registry` (runs with `IDB_TEST_CLICKHOUSE_URL`): calls `check_parts` and expects no mismatch.
  - `test_install_has_no_unknown_type` (runs when a local install is set, by D5): calls `unknown_types` over all history and expects none.

**Success criteria**

- On the `parts.sql` of `a41324a`, `test_parts_follow_the_registry` fails and names the 30 new types (red). It passes after M2.
- `test_install_has_no_unknown_type` passes on the test install. The same query (the evidence `types.sql`) finds no unknown group in installs A and B.

**Validation:** `TMPDIR=<scratch folder> python3 -m unittest tests.test_history_types`, without and with `IDB_TEST_CLICKHOUSE_URL`.

### M2: Parts, media and checks for the missing history types (PR 1, depends on M1)

**Scope**

- `stack/sql/mv/parts.sql`: 3 new blocks after the hook block, each with its own comment.
  1. **Mid-turn messages:** a Claude Code `attachment` line with type `queued_command`, by D1 and D2. Block types: `text`, `image`, else `other`.
  2. **Claude Code history notes:** an `attachment` line of the 18 attachment types marked NEW, and a `system` line of the 8 subtypes marked NEW. Each makes one part (D3).
     - Text of an attachment note: the joined `rendered[].content` when it is not empty. Else, by type:
       - `file`: `filename`, a blank line, `content.file.content`.
       - `nested_memory`: `path`, a blank line, `content.content`.
       - `plan_file_reference`: `planFilePath`, a blank line, `planContent`.
       - `edited_text_file`: `filename`, a blank line, `snippet`.
       - `opened_file_in_ide` and `compact_file_reference`: `filename`.
       - Any other type: the raw JSON of the attachment.

       The blank line stays out when the second field is empty. So file, memory and plan contents enter search (row 4).

     - Text of a system note:
       - `api_error`: `error.formatted`.
       - `model_refusal_no_fallback`: `apiRefusalExplanation`.
       - Any other subtype: `content`, which can be empty (`agents_killed`).
     - `is_error` is 1 for `api_error` and `model_refusal_no_fallback`.
  3. **Codex history notes:** a `compacted` line, and an `event_msg` line of type `thread_rolled_back` or `error`, when `copied = 0`. Each makes one part (D3).
     - The text of a `compacted` line is `payload.message` only. It never takes `replacement_history`, which holds the kept conversation.
     - The text of an event is `payload.message`, else the raw `payload` JSON (a small object).
     - `is_error` is 1 for `error`.
- `stack/sql/mv/media.sql`: a block for the image and document blocks of a `queued_command` prompt array, numbered by block index. The shared role expression (`media.sql:13`) gets the D2 role for that line.
- `explorer/lib/media.mjs` `blockOf`: returns `attachment.prompt[partIndex]` for a `queued_command` line.
- `bin/idb`:
  - `prompt_texts` returns the text of a human-origin `queued_command` prompt (D7).
  - `line_media` reads the blocks of every `queued_command` prompt array.
- `scripts/stack.py` `migrate`: calls `history.after_views` (D5).

**Success criteria**

- `test_parts_follow_the_registry` passes.
- DB characterization tests in `tests/test_history_types.py` run invented lines through `parts.sql` and `media.sql` and compare exact output:
  - Queued lines:
    - a string prompt, and a blank string prompt (no part);
    - `[empty text, image]`: 2 parts, and the image is part 1 in `idb.parts` and in `idb.media`;
    - each origin, a line with no origin and each `commandMode`, and an unknown origin. The test checks role and `tool_input` in parts, and role in media.
    - `part_uid` = `<uuid>:<index>`, and a line with no `uuid` (`<file_key>:<offset>:<index>`).
  - Notes: the text, `tool_input` and `is_error` of each text rule above, and a line with no `rendered`.
  - Codex: `compacted` with `replacement_history` (its text holds none of it), `thread_rolled_back`, `error`, and a `copied = 1` line (no part).
- `tests/test_media.py`:
  - `media_refs` finds the `[Attached image …]` line of a human queued prompt and of a prompt with no origin and `commandMode` `prompt`.
  - It ignores the line of a peer, coordinator or task notification prompt.
  - `line_media` finds the image of a queued line, also of a peer prompt (row 22).
- `explorer/tests/media.mjs`: `blockOf` returns the block of a queued line.
- `tests/test_history_types.py` tests `after_views` with a fake `query`:
  - `unknown_types` groups print as a warning.
  - A `SystemExit` or `RuntimeError` from any step prints a note and does not raise.
  - `unknown_types` gets 7 days and 10 seconds there, and its SQL has `timeout_overflow_mode = 'break'`. The test call of `unknown_types` has no time limit.
- `tests/test_stack.py`: `migrate` calls `history.after_views` after its view loop (source check, as the hook inventory test does).
- `tests/test_hook_parts.py` passes unchanged.

**Validation:** `TMPDIR=<scratch folder> python3 -m unittest discover -s tests` with `IDB_TEST_CLICKHOUSE_URL`, and `node --test .` in `explorer/` under the shared lock.

### M3: The upgrade and the demo data (PR 1, depends on M2)

**Scope**

- `stack/sql/001-schema.sql`: `idb.backfills` (`name String`, `done_at DateTime64(3)`), `ReplacingMergeTree(done_at) ORDER BY name`, created with `IF NOT EXISTS`.
- `scripts/history.py`:
  - `backfill_queries(raw, parts, media)` (D6). A test can point it at temporary tables.
  - `backfill(run_sql, force=False)`, by D6.
- `scripts/stack.py`:
  - `after_views` calls `backfill` as its last step.
  - `rebuild` writes the marker after it refills.
  - A `backfill-history` command calls `backfill` with `force`.
- `intellagents`: the `backfill-history` maintenance command.
- `docs/setup.md`: an upgrade note, the rollback step, and `python3 bin/idb media-backfill` for the T3 Code files of old mid-turn messages.
- `scripts/demo/make-demo-home.py`: a new function `add_mid_turn_history(world)`. After the seeded records, it appends these records to one invented session, and it draws nothing from `world.rng`:
  - a mid-turn message from the user, with an invented image;
  - a mid-turn task notification;
  - an `edited_text_file` note;
  - a `local_command` line;
  - a mid-turn message from a peer agent.

**Success criteria**

- `tests/test_history_types.py` (fake `query`):
  - The backfill type constant holds only `part` rows of the registry.
  - With the marker, no insert runs.
  - Without it, one batch call runs for each host and bucket, then the marker insert.
  - When a batch raises `SystemExit` or `RuntimeError`, a note prints and no marker is written.
  - The host and the bucket are parameters, not SQL text.
- `tests/test_stack.py` (fake `sql`): `rebuild` writes the marker after it refills, and prints a note when the marker table is missing.
- DB test: the batch statements run twice over temporary raw, parts and media tables, in one HTTP session, one statement per request. The temporary raw table uses a `ReplacingMergeTree` engine, so `FINAL` works. The first run adds the parts and media rows. The second run adds no row (counts without `FINAL`).
- Upgrade check with old lines (05-EXEC.md):
  1. On the base demo install, an invented session file holds one line of each of the 30 new types. A second invented file holds only a `local_command` line. Neither makes a part.
  2. `./intellagents demo --no-open` from the branch fills the parts and media of those lines once. The second file becomes a session row with 0 prompts.
  3. A forced backfill on the test install adds no row. The counts without `FINAL` stay the same. (`./intellagents backfill-history` uses the main `.env`, so the check calls `backfill` with the test install's settings.)
- Fresh check: `./intellagents demo --remove`, then `./intellagents demo --no-open`. Each demo history line has its part, and `idb.backfills` has the marker.

**Validation:** the Python tests with `IDB_TEST_CLICKHOUSE_URL`, and counts from the test install's `clickhouse-client`.

### M4: The reader display of history parts (PR 1, depends on M2)

**Scope**

- `transcript-model.ts`:
  - `PartType.Note`.
  - `sideOf` follows D9.
- `widgets.tsx`: `useLoadForFind` moves here from `parts.tsx`, unchanged, so `NotePart` can use it with no import cycle.
- `parts.tsx` (small edits):
  - `PartView` sends a `note` part to `NotePart`.
  - The prompt card of a `queued:human` part gets the chip "Sent while the agent worked": a plain badge, whose text says all, with no tip and no `title` attribute.
  - An empty user text part follows a pure rule in `history-kinds.ts`, `emptyPromptView(row, group)`:
    - When the part anchors the images of its message, it renders the prompt card with the images, and the chip for a mid-turn message.
    - When the images of its message show at another part, the `TurnList` filter skips the row (`parts.tsx:2425`), so no empty item stays.
    - Else it renders as today, and the `queued:` marker does not count as input, so the card says that the event has no visible text.
  - The image card of a message with no prompt card has no chip (known gap: no sample of a mid-turn message with only an image exists).
  - The generic text card shows no "Input" section for a `queued:` marker.
- New file `app/src/views/session/reader/history-kinds.ts`:
  - The queued origins as an `as const` object (as `PartType` is), and `queuedOriginOf(row)`.
  - `noteLabelOf(kind)`: one label for each note kind, for example "Edited file", "Local command" or "Context compacted". A kind that it does not know gets a readable fallback.
- New file `app/src/views/session/reader/NotePart.tsx`: a closed card.
  - It shows the label, the kind as small text, a one-line preview and the text. The preview has the class `injected-preview`, which find skips (`find.ts:16`), so a match counts once.
  - An error note uses the error tint.
  - It loads a cut text with `fullTextLoader` and `useLoadForFind`.

**Success criteria**

- `history-kinds.test.ts`: each origin, each label, and an unknown kind.
- `reader-logic.test.ts`: `sideOf` puts notes and a queued task notification on the agent side, and a human queued message on the user side. A `keepTurnKeys` case with a leading note and an earlier page keeps each key on one turn.
- `history-kinds.test.ts`: each case of `emptyPromptView`.
- In the demo at 1440 px and 375 px:
  - The human mid-turn message shows with its image and the chip, and starts a turn.
  - The mid-turn task notification shows inside the agent turn.
  - The peer message of the demo shows as an agent message card.
  - The notes show as closed cards, and the keyboard opens them.
  - No card shows a `queued:` marker as "Input".
  - No native `title` tooltip shows.
  - Lighthouse shows no new failed audit.

**Validation:** `pnpm -C app typecheck`, the app tests under the shared lock with the demo env file, and the browser check.

### M5: The app shot model (PR 2, depends on PR 1)

**Scope**

- New file `app/src/views/session/reader/media/app-shot.ts`, with no DOM:
  - `AppShotSource` (an `as const` object): `T3Text`. Each source has one adapter function that returns `AppShot` values (`APP_SHOT_ADAPTERS`). The Codex source is an open item.
  - `parseT3AppShots(text)`: each captured-window block (F7), its JSON, and the `[Attached image …]` line before it (the attachment ID).
  - A cut block (cut at 4,000 characters): `appName` and `windowTitle` come from a JSON string scan of the head, and `complete` is `false`.
  - Tree rules:
    - Each string is plain text.
    - Bounds count only when they are 4 finite numbers inside the image size.
    - Limits: 64 levels and 5,000 elements.
  - `appShotLabel(shot)`: "App name, Window title", with fallbacks.
- `media-model.ts` `parsePromptMedia` (small edit): the body leaves out each app shot block.

**Success criteria:** `app-shot.test.ts` with invented blocks:

- a whole block;
- a block with no tree;
- a cut block;
- 2 blocks in one prompt;
- broken JSON;
- bounds outside the image;
- strings that hold HTML (they stay text);
- a block with no `[Attached …]` line;
- a tree past the limits (it keeps the first 5,000 elements and the first 64 levels, and marks the tree as cut).

`media-model.test.ts`: the `parsePromptMedia` body leaves out the block (row 14).

**Validation:** `pnpm -C app typecheck` and `pnpm -C app test`.

### M6: The app shot card, labels and demo (PR 2, depends on M5)

**Scope**

- New files `media/AppShotCard.tsx` and `media/app-shot.css`:
  - A header: app name, window title, image size.
  - The image.
  - The element tree in a closed disclosure, as an ARIA tree with one tab stop and arrow keys. A cut tree ends with a note that says so.
  - When the reader points at or focuses an element with bounds, the card draws its box on the image, in percent of the image size.
  - All captured strings render as React text.
- Image: the stored original (`t3MediaUrl(attachmentId)`) when the media index lists the attachment as stored, else the image part of the message.
- A cut block: the card shows the head values and a button that loads the full text (`fullTextLoader`), then the tree.
- An app shot with no image: the card shows the header and the tree, and a note that the image is not stored.
- `PromptMedia.tsx` `PromptAttachments` (small edit):
  - It shows one card for each app shot.
  - The gallery leaves out the images that the cards show.
- `groupMessageMedia`: it anchors the images of a message to its prompt when the prompt holds an app shot, also when the image part comes first.
- Labels: the image of an app shot gets the name from `appShotLabel`, in the prompt gallery and in the Media view.
- `scripts/demo/make-demo-home.py`: a new function `add_app_shots(world)`. It runs after `add_mid_turn_history` and draws nothing from `world.rng`. It turns the terminal screenshots of 2 prompts of the collector hook session into invented app shots:
  - the first prompt, with a short element tree;
  - the mid-turn message of M3, with a tree longer than 4,000 characters, so the demo shows the cut path (the load button).
  - The attached lines name a file of the invented home, which the collector does not read. So the demo shows the transcript copy, and a unit test covers the stored original (`storedAttachment`).

**Success criteria**

- `media-model.test.ts`: the names of app shot images, and the anchor rule.
- In the demo at 1440 px and 375 px:
  - the card;
  - the box on pointer and on focus;
  - arrow keys move in the tree;
  - the Raw view shows the block;
  - the Media view label;
  - the cut block loads its tree, and find opens it;
  - Lighthouse shows no new failed audit.

**Validation:** `pnpm -C app typecheck`, `pnpm -C app test`, the explorer tests, and the browser check.

### M7: The T3 Code store capture (dropped on 2026-11-29, see D8)

Not built. The text below records the plan for a later change.

**Scope**

- `bin/idb`:
  - `t3_captures(ids)` reads `statev2.sqlite` read-only for the given attachment IDs. It returns the D8 fields, and an empty map on any error.
  - `queue_line_media` and `queue_media_history` call it when they queue T3 Code attachments. For each capture, they also queue a record with source `t3-capture`, key = attachment ID, and the capture JSON inline.
  - `ship_media` stores the JSON as a blob (`application/json`) and writes the `idb.attachments` row.
- `media-model.ts` `mediaIndexOf`: rows with source `t3-capture` go to `captures` (attachment ID to blob URL), not to `attachments`. The gallery and the Media view do not list them.
- `AppShotCard` loads the capture when `captures` holds its attachment ID, and uses it (D8).
- `scripts/demo/make-demo-home.py` (`write_t3`): the T3 Code store of the demo gets the capture of the demo app shot.

**Success criteria**

- `tests/test_media.py` builds an invented state database and checks the capture record and its fields. It also checks that a broken database only skips the capture.
- `media-model.test.ts` checks the `captures` map.
- In the demo, the card shows the icon from the store.

**Validation:** the Python tests, `pnpm -C app test`, and the browser check.

## Pre-implementation verification

| Claim                                                                    | Probe                                                                                                                                                                             |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No part comes from the 30 new types today                                | `parts.sql:29-107` has no branch for them. 03-DISCOVERY.md has the counts. Upgrade baseline in the test install: 41 invented lines, 4 message parts, 0 other parts, 0 media rows. |
| A `note` part type is not hidden and reaches a renderer                  | `transcript-model.ts:411-418` hides only `text` and `other`. `parts.tsx:2242-2256` sends other types to `TextPart` until M4 adds a case. No exhaustive map of `PartType` exists.  |
| `idb.media` rows of one image collapse under `FINAL`                     | `stack/sql/099-media.sql:28` key `(session_id, host, file_key, offset, part_index, item_index)`                                                                                   |
| `idb.parts` rows of one part collapse under `FINAL`                      | `stack/sql/001-schema.sql:67` key `(session_id, host, file_key, offset, part_index)`                                                                                              |
| The field names of the text rules exist                                  | Key skeletons in the private evidence folder: `mac-skel.txt`, `codex-ev-skel.txt`, `codex-compacted-skel.txt`                                                                     |
| The test install `agent` user can run `parts.sql` over a temporary table | Probe in this session: `CREATE TEMPORARY TABLE … AS idb.raw_lines` and `idb_project_of` work for `agent`. `reader` and `ingest` cannot.                                           |
| The demo generator can add records without a change to other records     | `add_collector_hook_failure` (`make-demo-home.py:719`)                                                                                                                            |

## Behavior changes

| #   | Behavior and input                                                                | Today (file:line) → after                                                                                                                                                                                                                                                                      | Consumers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Data in flight                                                                                                                                                          | Reach                                                                                                                                                                                                                                                                                                                                                                                                                                | Proof                                                                                                                                                  |
| --- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Parts of a `queued_command` line                                                  | No part (`parts.sql:29-107`) → `text`, `image` and `other` parts, role by D2, `tool_input` `queued:<origin>`                                                                                                                                                                                   | Reader (rows 12, 13, 19, 20), the classic reader, the run trace and the Anatomy rail (`RunSections.tsx`, `run-sections-model.ts`, through `session_turns.sql`), `search`, `session_search`, `command_search.sql:30`, Ask tools that read `idb.parts`, `pr_refs` and `ticket_mentions` of the message text, `talk` activity (`session_activity.sql:12`, `session_turns.sql:17`). Idle time: a user part can end a gap and move it to `idle_ms`, and an agent part counts as work (`session_turns.sql:38`, `:110-115`). | Old lines: M3 backfill. New lines: the view.                                                                                                                            | A 1,016, B 7,255 lines                                                                                                                                                                                                                                                                                                                                                                                                               | M2: queued characterization tests                                                                                                                      |
| 2   | Prompt counts, turns and titles of sessions with mid-turn messages                | Not counted → see the list below                                                                                                                                                                                                                                                               | Session lists, home and daily totals, tickets, compare, Workflow runs, session tree, search, timeline, run trace and Anatomy sections, session cards, Projects page session counts (`app/server/projects.ts:62-67`)                                                                                                                                                                                                                                                                                                   | As row 1                                                                                                                                                                | User role: A 998, B 6,809. Useful human text: A 213, B 3,966.                                                                                                                                                                                                                                                                                                                                                                        | M2: queued tests (role and text). The count and title rules do not change, so there is no test of our own for them.                                    |
| 3   | Status and result of a Workflow run whose task notification arrived mid-turn      | Looks unfinished (`session_tree.sql:148-150`, `session_previews.sql:74-78`) → status and result from the notification                                                                                                                                                                          | Session tree, previews                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | As row 1                                                                                                                                                                | B 2,583 queued task notifications (all kinds)                                                                                                                                                                                                                                                                                                                                                                                        | M2: a queued task notification part has role `user`, part type `text`, and text that starts with `<task-notification>`. The query rules do not change. |
| 4   | Parts of 26 Claude Code and 3 Codex history types                                 | No part → one `note` part (D3). File, memory and plan contents enter search.                                                                                                                                                                                                                   | Reader, the classic reader, Ask tools that read `idb.parts`, `search` (all kinds), `session_search`, `command_search`, `parts`, `first_ts` and `last_ts` of `idb.sessions` (`090-views.sql:38`; a note before the first message moves the start earlier), session counts per range (`home_usage.sql`, `overview_totals.sql:15-16`, `compare_activity.sql`), `session_anatomy`, `session_cards`, idle time in `session_turns.sql:38` (`from_outside`)                                                                  | M3 backfill                                                                                                                                                             | A 2,019, B 15,445 lines                                                                                                                                                                                                                                                                                                                                                                                                              | M2: note characterization tests                                                                                                                        |
| 5   | A session with notes and no message part                                          | No row → a session row with 0 prompts                                                                                                                                                                                                                                                          | Session lists, session counts, Projects page counts                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | M3                                                                                                                                                                      | B 36 files, at most 5 new rows. A: 0.                                                                                                                                                                                                                                                                                                                                                                                                | M3: upgrade check (the second invented file)                                                                                                           |
| 6   | `idb.media` rows of queued images                                                 | None (`media.sql`) → one row per image block                                                                                                                                                                                                                                                   | Media view, part media route, Ask media                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | M3 backfill                                                                                                                                                             | A 17, B 333 lines with images. All have human or no origin with `commandMode` `prompt`, so role `user`.                                                                                                                                                                                                                                                                                                                              | M2: media characterization test                                                                                                                        |
| 7   | Part media route for a queued image                                               | 404 (`media.mjs:134`) → serves the block                                                                                                                                                                                                                                                       | Reader image, Media view                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | none: it reads raw lines                                                                                                                                                | as row 6                                                                                                                                                                                                                                                                                                                                                                                                                             | M2: `explorer/tests/media.mjs`                                                                                                                         |
| 8   | Attachment records of a human queued prompt                                       | Not queued (`bin/idb:764`) → its T3 Code files and its `[Image: source: …]` image files are queued like those of a prompt line (`bin/idb:808-817`)                                                                                                                                             | `idb.attachments`, `/api/media/t3/<id>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Old lines: `idb media-backfill`                                                                                                                                         | Not measured. The attachment folder of each machine decides.                                                                                                                                                                                                                                                                                                                                                                         | M2: `tests/test_media.py`                                                                                                                              |
| 9   | `migrate`                                                                         | Applies the schema and the views, runs its checks, and repairs `pr_refs` (`scripts/stack.py:226-336`) → also `after_views` after the view loop: `unknown_types` (warning, at most 10 s), the one-time backfill, and the new table `idb.backfills`. It never stops `migrate`.                   | Output and time of `./intellagents up` and `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | The collector writes during `migrate`. A double from that race collapses under `FINAL`. With `feat/hook-inventory`, the same first `up` also runs its `fill_hook_runs`. | Once per install. Cost not measured (D6).                                                                                                                                                                                                                                                                                                                                                                                            | M2 and M3: `after_views` tests, DB test, upgrade check                                                                                                 |
| 10  | `rebuild`                                                                         | Refills the view tables → also writes the marker                                                                                                                                                                                                                                               | Later `migrate` runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | none                                                                                                                                                                    | on request                                                                                                                                                                                                                                                                                                                                                                                                                           | M3: `tests/test_stack.py`                                                                                                                              |
| 23  | Maintenance command `backfill-history`                                            | None → runs the backfill again, forced                                                                                                                                                                                                                                                         | People who run it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | none                                                                                                                                                                    | on request                                                                                                                                                                                                                                                                                                                                                                                                                           | M3: `after_views` and backfill tests                                                                                                                   |
| 24  | `./intellagents update`                                                           | Runs `up` in the same process, with the modules from before the pull (`intellagents:355-358`) → starts the pulled `intellagents up` with the same flags                                                                                                                                        | Each update, and every later `migrate` step of other work                                                                                                                                                                                                                                                                                                                                                                                                                                                             | none                                                                                                                                                                    | each update                                                                                                                                                                                                                                                                                                                                                                                                                          | M3: `tests/test_stack.py` `UpdateTest`                                                                                                                 |
| 11  | Python test suite with a local install                                            | No history check → `test_install_has_no_unknown_type` reads the type groups of the install and fails on an unknown type                                                                                                                                                                        | Developers, the owner's check flow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | none                                                                                                                                                                    | each test run                                                                                                                                                                                                                                                                                                                                                                                                                        | M1: the test itself                                                                                                                                    |
| 12  | Reader display of a note part                                                     | Nothing (no part) → a closed card with a label, the kind and the text                                                                                                                                                                                                                          | Reader, find                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | none                                                                                                                                                                    | as row 4                                                                                                                                                                                                                                                                                                                                                                                                                             | M4: `history-kinds.test.ts`, browser check                                                                                                             |
| 13  | Reader display of a human mid-turn message                                        | Nothing (no part) → a prompt card with the chip "Sent while the agent worked". It starts a turn, so the turn head of the agent work splits in 2, each with its own token totals (`parts.tsx:2262`).                                                                                            | Reader, timeline rail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | none                                                                                                                                                                    | Human: A 216, B 4,226. Of these, the lines that start with `Here is a note offered by a side agent` (A 2, B 204) also get the chip and start a reader turn, but not a timeline turn (`idb_useful_prompt`). The lines that start with `<` (A 1, B 56) start a reader turn too. They show as injected cards with no chip, except a line that starts with T3 Code markup, which is a prompt card with the chip (`parts.tsx:1948-1950`). | M4: `reader-logic.test.ts`, browser check. The label text has no test (copy text, CLAUDE.md test rule).                                                |
| 19  | Reader turn of a note or a mid-turn task notification                             | Nothing (no part) → it sits on the agent side (D9): inside the agent turn, or a short agent turn of its own between user parts or before the first prompt. A task notification shows as an injected card (and through the task notice card of `feat/transcript-agent-cards` after that merge). | Reader                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | none                                                                                                                                                                    | Notes: as row 4. Task notifications: A 782, B 2,583.                                                                                                                                                                                                                                                                                                                                                                                 | M4: `reader-logic.test.ts`, browser check                                                                                                              |
| 20  | Reader display of a coordinator or peer mid-turn message                          | Nothing (no part) → an agent message card (`parts.tsx:1954`, `AgentMessagePart`) on the agent side                                                                                                                                                                                             | Reader                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | none                                                                                                                                                                    | A 30, B 385                                                                                                                                                                                                                                                                                                                                                                                                                          | M2: role test. M4: browser check with the demo peer message.                                                                                           |
| 21  | An empty prompt text part                                                         | When it anchors images: hidden images (`media-model.ts:375-394`, `parts.tsx:1974`, `:2013-2045`) → a prompt card with the images, and the chip for a mid-turn message. When its images show at another part: an empty card → nothing.                                                          | Reader (user lines today, queued lines after M2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | none                                                                                                                                                                    | Not measured                                                                                                                                                                                                                                                                                                                                                                                                                         | M4: `history-kinds.test.ts` `emptyPromptView` cases                                                                                                    |
| 22  | Images of a cut mid-turn line (longer than 4 MiB)                                 | Not stored (`bin/idb:822` reads `message.content` only) → stored as cut-line blobs with `idb.attachments` rows, for any origin                                                                                                                                                                 | Media view attachment list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Old lines: `idb media-backfill`                                                                                                                                         | 0 in installs A and B                                                                                                                                                                                                                                                                                                                                                                                                                | M2: `tests/test_media.py` `line_media` test                                                                                                            |
| 14  | Formatted prompt text with an app shot                                            | The JSON and the wrapper lines show as text (`media-model.ts:286-290`) → left out. Raw keeps them.                                                                                                                                                                                             | Prompt cards, injected cards                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | none                                                                                                                                                                    | A 2 samples                                                                                                                                                                                                                                                                                                                                                                                                                          | M5: `app-shot.test.ts`, `media-model.test.ts`                                                                                                          |
| 15  | App shot display                                                                  | The image in its own card, named by a paste number → one card with name, title, image, tree and boxes                                                                                                                                                                                          | Reader                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | none                                                                                                                                                                    | as row 14                                                                                                                                                                                                                                                                                                                                                                                                                            | M6: `media-model.test.ts` anchor test, browser check                                                                                                   |
| 16  | Image name of an app shot                                                         | `[Image: source: …]` file name or "Image k" (`media-model.ts:430`) → "App name, Window title"                                                                                                                                                                                                  | Prompt gallery, Media view, download name                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | none                                                                                                                                                                    | as row 14                                                                                                                                                                                                                                                                                                                                                                                                                            | M6: `media-model.test.ts`                                                                                                                              |
| 17  | (Dropped with M7) `idb.attachments` rows with source `t3-capture` and their blobs | None → one row and one JSON blob for each capture in the T3 Code store                                                                                                                                                                                                                         | Card, media index query                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Old lines: `idb media-backfill`                                                                                                                                         | A 3 messages                                                                                                                                                                                                                                                                                                                                                                                                                         | M7: `tests/test_media.py`                                                                                                                              |
| 18  | (Dropped with M7) Media index of the reader                                       | Every attachment row is a gallery item (`media-model.ts:638-652`) → `t3-capture` rows go to `captures`                                                                                                                                                                                         | Media view, gallery                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | An app at an older version shows such a row as a file item. The rollback deletes the rows.                                                                              | as row 17                                                                                                                                                                                                                                                                                                                                                                                                                            | M7: `media-model.test.ts`                                                                                                                              |
| 25  | `queries/session_search.sql` column `late`                                        | Counts the matches past the first 4,000 characters → also counts every match of a cut text with an app shot block at a line start                                                                                                                                                              | Find in a cut app shot prompt: the reader loads the full text, so the card gets its tree and find opens it. The classic reader loads the full text of the same parts.                                                                                                                                                                                                                                                                                                                                                 | none                                                                                                                                                                    | each find                                                                                                                                                                                                                                                                                                                                                                                                                            | M6: `tests/test_app_shots.py` `SessionSearchLate`                                                                                                      |
| 26  | Image anchor of a message with an app shot                                        | The first image part when the image parts come first (`groupMessageMedia`) → the prompt card. A message with no block at a line start keeps the old rule.                                                                                                                                      | Messages with an app shot                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | none                                                                                                                                                                    | each read                                                                                                                                                                                                                                                                                                                                                                                                                            | M6: `media-model.test.ts` 'anchors the images to a prompt with an app shot'                                                                            |

What changes for row 2:

- User role queued text counts in the 8 unfiltered counts (`090-views.sql:45` and 7 more, F6).
- Human queued text also counts in the 11 counts that use `idb_useful_prompt`.
- It starts a turn (`session_turns.sql:12-15, 34-36`).
- It shows in the session card prompt list (`session_cards.sql:157`).
- It can become the title when it is the first useful prompt (`sessions_list.sql:74`, `session_titles.sql:15`, `explain_slice.sql:72`, `session_cards.sql:185`, `top_sessions.sql:47`, `sessions_groups.sql:134`, `sessions_by_tag.sql:63`).

## DO NOT CHANGE

- The existing blocks of `parts.sql` (user and assistant, poll, hook, Codex), its frame (`arrayEnumerate`, `parts.sql:107`), and the `part_uid` rule (`parts.sql:23`). Links by `part_uid` and the hook inventory depend on them.
- The filter for the hook of this collector (`collector_hook`, `parts.sql:14`). It hides that hook on purpose.
- The 4,000 character cut in `session_transcript.sql` and `late` in `session_search.sql`. The 2 limits must stay equal.
- `queries/search.sql` and `queries/session_search.sql` (D4).
- `idb_useful_prompt` (`stack/sql/097-projects.sql:51`), which 11 query files use, and the 8 prompt counts without it (Non-goals).
- The `[Attached …]` pattern in `bin/idb:751` and `media-model.ts:247`. T3 Code writes it, and both copies must match.
- The `source = 't3'` filter of the T3 Code media route (`explorer/lib/media.mjs:375`). It keeps the M7 capture rows, which share the `source_key`, out of the image route.
- The order of the schema files that `migrate` applies before its view loop, and the `MVS` tuple. The hook inventory work asserts both. This work adds no file there and no view.
- `.gitignore` and `docs/specs/README.md`. Another branch changes them.

## Validation

These commands were verified in this session (package.json scripts, the repo docs, or a probe):

```sh
TMPDIR=<scratch folder> INTELLIGENTS_ENV_FILE=$PWD/.env.demo python3 -m unittest discover -s tests
pnpm -C app typecheck
env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE=$PWD/.env.demo flock <shared lock> pnpm -C app test
flock <shared lock> pnpm -C app build
(cd explorer && flock <shared lock> node --test .)
pnpm exec vp fmt --check <each changed file>
```

- The DB tests need `IDB_TEST_CLICKHOUSE_URL=http://127.0.0.1:<IDB_DB_PORT>/?user=agent&password=<IDB_AGENT_PASSWORD>` of a test install.
- `test_install_has_no_unknown_type` uses `INTELLIGENTS_ENV_FILE` or the repo `.env`.
- Two passkey browser tests fail on the development computer for a known reason. Any other failure counts.

## Evals

No. The change adds rows and display. No AI prompt and no model output is the premise. Ask reads more parts through its existing tools.

## Rollback

1. Revert the pull requests, then run `./intellagents up`.
2. Delete the marker: `./intellagents sql "DELETE FROM idb.backfills WHERE name = 'history-parts-1'"`. Without this step, a later return of the change skips the backfill.
3. Run `./intellagents rebuild`. It removes the parts and media rows of the new blocks.
